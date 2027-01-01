/**
 * Payments over MPP (Machine Payments Protocol), in USDC.e on Tempo.
 *
 * MPP clients read a `WWW-Authenticate: Payment` challenge, sign a Tempo transfer
 * and send it back in `Authorization: Payment`; they cannot pay our x402 routes.
 *
 * Everything here serves /api/mpp/* only. The library's own route wrapper takes
 * the payment BEFORE the handler, which would charge for errors and refusals. So
 * the two steps are called separately: `checkMppPayment` proves the signed
 * transfer would go through and moves nothing, the route runs the service, and
 * only then does `settleMppPayment` send the transfer and wait for the chain.
 */

import "server-only";
import { Credential, Errors, Receipt } from "mppx";
import { Mppx, Store } from "mppx/server";
import { charge as tempoCharge } from "mppx/tempo/server";
import { BaseError, ExecutionRevertedError, HttpRequestError, RpcRequestError, TimeoutError } from "viem";
import { Transaction } from "viem/tempo";
import { getConfig, getSiteUrl } from "./config";
import { kvConfigured, kvDel, kvEval, kvGetResult, kvSetChecked } from "./kv";
import { priceMills } from "./price";

/** Tempo mainnet, or its test network for a local try-out (never on the live site). */
const testnet = () => process.env.MPP_TESTNET === "1" && process.env.VERCEL_ENV !== "production";
export const mppNetwork = () => (testnet() ? "eip155:42431" : "eip155:4217");

/** USDC.e on Tempo, what the MPP services we looked at charge in; pathUSD on the test network. Both have 6 decimals. */
export const mppCurrency = () => (testnet() ? "0x20c0000000000000000000000000000000000000" : "0x20C000000000000000000000b9537d11c60E8b50") as `0x${string}`;

/** A second address of this site, where /openapi.json lists the MPP routes (see next.config.mjs). */
export const MPP_HOST = "mpp.402.com.tr";

/** The site a request came to. MPP registries want the realm to be the host they called. */
export function mppRealm(req: Request): string {
  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").toLowerCase();
  return host === MPP_HOST ? MPP_HOST : new URL(getSiteUrl()).host;
}

/** Sold elsewhere only: a credit pack mints a balance and is tied to the x402 settlement. */
const NOT_SOLD_HERE: ReadonlySet<string> = new Set(["buy-credits"]);
export const soldOverMpp = (serviceId: string) => !NOT_SOLD_HERE.has(serviceId);

/** The signing key for our challenges, or null while it is missing or too short (the route then answers 503). */
export function mppSecret(env: Record<string, string | undefined> = process.env): string | null {
  const key = env.MPP_SECRET_KEY?.trim();
  return key && Buffer.byteLength(key) >= 32 ? key : null;
}

/** A service price ("$0.03") as the decimal amount MPP takes ("0.03"). */
export function mppAmount(price: string): string {
  const mills = priceMills(price);
  if (!Number.isInteger(mills) || mills <= 0) throw new Error(`Cannot price "${price}" on Tempo`);
  return (mills / 1000).toFixed(3);
}

// ---- the library's replay store, on our KV ----

const KEY = "mpp:";
/** Nothing the library stores matters after its challenge (5 minutes) and a margin. */
const DEFAULT_TTL = 24 * 3600;
const seconds = (ms: number) => Math.max(1, Math.ceil(ms / 1000));

const CLAIM = "if redis.call('SET', KEYS[1], ARGV[1], 'NX', 'EX', ARGV[2]) then return 1 end return 0";
const SWAP = `
if (redis.call('GET', KEYS[1]) or '') ~= ARGV[1] then return 0 end
if ARGV[2] == '' then redis.call('DEL', KEYS[1]) else redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3]) end
return 1`;

async function read(key: string): Promise<string | null> {
  const r = await kvGetResult(key);
  if (!r.ok) throw new Error("KV did not answer");
  return r.value;
}
async function script(lua: string, key: string, args: (string | number)[]): Promise<number> {
  const r = await kvEval<number>(lua, [key], args);
  if (r === null) throw new Error("KV did not answer");
  return Number(r);
}
async function update<R>(key: string, fn: (current: unknown) => Store.Change<unknown, R>): Promise<R> {
  for (let i = 0; i < 5; i++) {
    const raw = await read(key);
    const change = fn(raw === null ? null : JSON.parse(raw));
    if (change.op === "noop") return change.result;
    const next = change.op === "set" ? JSON.stringify(change.value) : "";
    if ((await script(SWAP, key, [raw ?? "", next, DEFAULT_TTL])) === 1) return change.result;
  }
  throw new Error("KV update kept losing to other writers");
}

/** Throws when KV does not answer: the payment is then not taken, rather than taken without a record. */
export const kvStore: Store.AtomicStore = Store.from(
  {
    async get(key: string) {
      const raw = await read(key);
      return raw === null ? null : JSON.parse(raw);
    },
    async put(key: string, value: unknown, options?: Store.PutOptions) {
      const r = await kvSetChecked(key, JSON.stringify(value), options?.ttlMs ? seconds(options.ttlMs) : DEFAULT_TTL);
      if (!r.ok) throw new Error("KV did not answer");
    },
    async delete(key: string) {
      await kvDel(key);
    },
    update,
    async tryClaim(key: string, expires: number, owner?: string) {
      const left = expires - Date.now();
      if (!(left > 0)) return false;
      const marker = JSON.stringify({ expires, ...(owner === undefined ? {} : { owner }), type: "mppx:replay" });
      return (await script(CLAIM, key, [marker, seconds(Math.min(left, 30 * DEFAULT_TTL * 1000))])) === 1;
    },
    async releaseClaim(key: string, owner: string) {
      await update(key, (v) => ({ op: (v as { owner?: string } | null)?.owner === owner ? "delete" : "noop", result: undefined }));
    },
  } as unknown as Store.AtomicStore,
  { keyPrefix: KEY },
);

// ---- the payment server ----

let memory: Store.AtomicStore | undefined;

function createServer(secretKey: string, recipient: `0x${string}`, realm: string) {
  return Mppx.create({
    methods: [
      tempoCharge({
        currency: mppCurrency(),
        recipient,
        testnet: testnet(),
        store: kvConfigured() ? kvStore : (memory ??= Store.memory()),
        // "push" clients send the money first and show us the hash: an error could then not be free.
        supportedModes: ["pull"],
      }),
    ],
    realm,
    secretKey,
  });
}

const servers = new Map<string, ReturnType<typeof createServer>>();
function serverFor({ secretKey, realm }: Pick<Sale, "secretKey" | "realm">) {
  const payTo = getConfig().payTo as `0x${string}`;
  const id = `${payTo}:${secretKey}:${mppNetwork()}:${realm}`;
  let server = servers.get(id);
  if (!server) servers.set(id, (server = createServer(secretKey, payTo, realm)));
  return server;
}

interface Sale {
  secretKey: string;
  /** From `mppRealm`. A challenge can only be paid at the address that gave it. */
  realm: string;
  serviceId: string;
  /** The price of this call, "$0.03". */
  price: string;
  /** Shown by wallets next to the amount. */
  title: string;
}

const scopeOf = (sale: Sale) => `mpp/${sale.serviceId}`;

/** The 402: a fresh challenge in the headers, a problem document in the body. */
export async function mppChallenge(req: Request, sale: Sale): Promise<Response> {
  const charge = serverFor(sale).tempo.charge({
    amount: mppAmount(sale.price),
    description: sale.title,
    scope: scopeOf(sale),
  });
  // Without the client's credential: this must never take a payment.
  const result = await charge(new Request(req.url, { method: req.method }));
  if (result.status !== 402) throw new Error("MPP challenge was not a 402");
  return result.challenge;
}

/** True when the caller sent an MPP payment (or something meant to be one). */
export const hasMppPayment = (req: Request) => /(^|,)\s*Payment\s/i.test(req.headers.get("authorization") ?? "");

export interface CheckedPayment {
  credential: Credential.Credential;
  /** One challenge pays one call. */
  challengeId: string;
  payer: string;
  /** Unix ms after which the signed transfer can no longer be sent. */
  validUntil: number;
}

/** What is wrong with a payment, in words a client may read. Anything else is our failure, not theirs. */
export function paymentProblem(error: unknown): { type: string; title: string; detail: string } | null {
  if (!(error instanceof Errors.PaymentError) || error instanceof Errors.InternalPaymentError) return null;
  return { type: error.type, title: error.title, detail: error.message.replace(/https?:\/\/\S+/g, "<upstream>").slice(0, 300) };
}

/**
 * For a transfer that may have been sent although sending it failed (the node or
 * KV stopped answering): the problem document MPP defines for that. It carries no
 * new challenge, so a client sends the same payment again instead of paying twice.
 * Null when the library is certain the payment did not go through.
 */
export function unknownOutcome(error: unknown, payment: CheckedPayment): object | null {
  if (paymentProblem(error)) return null;
  return new Errors.PaymentOutcomeUnknownError({
    challenge: payment.credential.challenge,
    credential: Credential.serialize(payment.credential),
    transactionHash: Errors.find(error, Errors.BroadcastOutcomeUnknownError)?.transactionHash,
  }).toProblemDetails(payment.challengeId);
}

const routeOf = (sale: Sale) => ({ request: { amount: mppAmount(sale.price) }, scope: scopeOf(sale) });

/** The chain answered that the transfer would fail (an empty wallet, an expired signature). A node we could not reach is not that. */
function refusedByChain(error: unknown): Errors.PaymentError | null {
  if (!(error instanceof BaseError) || error.walk((e) => e instanceof HttpRequestError || e instanceof TimeoutError)) return null;
  const answer = error.walk((e) => e instanceof ExecutionRevertedError || e instanceof RpcRequestError);
  if (!answer) return null;
  console.warn(`[mpp refused] ${error.shortMessage}`);
  const why = /InsufficientBalance/.test(error.message) ? "the wallet does not hold enough USDC.e" : "the chain would reject this transfer; sign a new one";
  return new Errors.VerificationFailedError({ reason: why });
}

function readCredential(req: Request): Credential.Credential {
  try {
    return Credential.fromRequest(req);
  } catch {
    throw new Errors.MalformedCredentialError();
  }
}

/** Check the signed transfer against this sale by simulating it. Moves nothing; throws when it would not pay. */
export async function checkMppPayment(req: Request, sale: Sale): Promise<CheckedPayment> {
  const credential = readCredential(req);
  const checked = await serverFor(sale).validateCredential(credential, routeOf(sale)).catch((error) => {
    throw refusedByChain(error) ?? error;
  });
  const details = checked.details as { mode?: string; serializedTransaction?: Transaction.TransactionSerializedTempo };
  if (details.mode !== "pull" || !details.serializedTransaction) {
    throw new Errors.VerificationFailedError({ reason: "send the signed transaction, not a transaction hash" });
  }
  const tx = Transaction.deserialize(details.serializedTransaction) as { validBefore?: number };
  const expires = credential.challenge.expires ? Date.parse(credential.challenge.expires) : Infinity;
  return {
    credential,
    challengeId: credential.challenge.id,
    payer: String(checked.payer ?? "").toLowerCase(),
    validUntil: Math.min(expires, tx.validBefore ? tx.validBefore * 1000 : Infinity),
  };
}

/** Send the transfer and wait until it is on chain. Throws when it did not go through. */
export async function settleMppPayment(payment: CheckedPayment, sale: Sale): Promise<{ tx: string; header: string }> {
  const receipt = await serverFor(sale).broadcastCredential(payment.credential, routeOf(sale));
  return { tx: receipt.reference, header: Receipt.serialize(receipt) };
}
