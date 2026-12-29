/**
 * Credit packs whose x402 settlement was reported as failed, but may have happened.
 *
 * The facilitator broadcasts the transfer. If its reply is lost, the payment
 * library reports a failure, and the route deletes the balance it minted: the
 * buyer's USDC is gone and there is nothing to spend. So every failed purchase is
 * written down here, and a cron asks the chain what really happened:
 *
 *   - the transfer is on chain  → the credit is granted to the paying wallet,
 *     which picks it up at /api/credits/recover;
 *   - the authorization expired unused → nothing was paid, the record is dropped;
 *   - neither yet → ask again next time.
 *
 * Only EIP-3009 USDC on Base can be decided this way. Anything else (Permit2,
 * Solana, EURC) raises an owner alert, so a person checks it.
 */

import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { createPublicClient, decodeEventLog, getAddress, parseAbi, parseAbiItem, type Hex } from "viem";
import { base } from "viem/chains";
import { alertOwner, clearAlert } from "./alert-owner";
import { baseTransport } from "./base-transport";
import { getConfig, NETWORK, USDC_BASE } from "./config";
import { bookCreditSale, CREDIT_TIERS, creditHandle, parseTier } from "./credits";
import { kvEval, kvGetResult } from "./kv";
import { paymentReplayId, rawPaymentHeader } from "./payer";
import { recordSettlement } from "./settlement-log";

const OPEN_SET = "credits:unconfirmed";
const recordKey = (id: string) => `credit:unconfirmed:${id}`;
const doneKey = (id: string) => `credit:unconfirmed:done:${id}`;
const KEEP_SEC = 60 * 60 * 24 * 30;
const BALANCE_TTL = 60 * 60 * 24 * 180;
/** Past the authorization's expiry by this much, an unused nonce can no longer land. */
const EXPIRY_MARGIN_SEC = 120;
const LOG_CHUNK = 2_000n;
const MAX_LOG_READS = 60;
/** Base makes 5 blocks a second (Denim). */
const BLOCKS_PER_SEC = 5;

export interface UnconfirmedPurchase {
  id: string;
  tier: string;
  /** Null when the payment is not EIP-3009 USDC on Base: only a person can check it. */
  auth: { from: string; nonce: Hex; validBefore: number } | null;
  network: string;
  payer: string;
  at: number; // unix seconds
}

const abi = parseAbi(["function authorizationState(address authorizer, bytes32 nonce) view returns (bool)"]);
const AUTH_USED = parseAbiItem("event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)");
const TRANSFER = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");

/** Read what is needed to look this payment up later. Null when the header is unreadable. Pure. */
export function purchaseFromHeaders(headers: { get(name: string): string | null }, tier: string, payer: string, now = Date.now()): UnconfirmedPurchase | null {
  const replayId = paymentReplayId(headers);
  if (!replayId) return null;
  let auth: UnconfirmedPurchase["auth"] = null;
  let network = "";
  try {
    const d = JSON.parse(Buffer.from(rawPaymentHeader(headers).trim(), "base64").toString("utf8"));
    network = String(d.accepted?.network ?? d.network ?? "");
    const a = d.payload?.authorization;
    const asset = String(d.accepted?.asset ?? USDC_BASE).toLowerCase();
    if (!d.payload?.permit2Authorization && network === NETWORK && asset === USDC_BASE.toLowerCase() && /^0x[0-9a-f]{40}$/i.test(a?.from) && /^0x[0-9a-f]{64}$/i.test(a?.nonce) && Number(a?.validBefore) > 0) {
      auth = { from: String(a.from).toLowerCase(), nonce: String(a.nonce).toLowerCase() as Hex, validBefore: Number(a.validBefore) };
    }
  } catch {
    /* kept without auth: a person checks it */
  }
  return { id: createHash("sha256").update(replayId).digest("hex").slice(0, 24), tier, auth, network, payer: payer.toLowerCase(), at: Math.floor(now / 1000) };
}

const HOLD_LUA = `
if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
redis.call('SET', KEYS[2], ARGV[1], 'EX', ARGV[2])
redis.call('SADD', KEYS[3], ARGV[3])
return 1
`;
/** Write the purchase down before its balance is deleted. False when it could not be stored. */
export async function holdUnconfirmed(p: UnconfirmedPurchase): Promise<boolean> {
  for (let i = 0; i < 2; i++) {
    const r = await kvEval<number>(HOLD_LUA, [doneKey(p.id), recordKey(p.id), OPEN_SET], [JSON.stringify(p), KEEP_SEC, p.id]);
    if (r !== null) return true;
  }
  console.error(`[unconfirmed-purchase] could not store ${p.id} (payer ${p.payer}, tier ${p.tier})`);
  return false;
}

const CLOSE_LUA = `
redis.call('SET', KEYS[1], '1', 'EX', ARGV[1])
redis.call('SREM', KEYS[3], ARGV[2])
redis.call('DEL', KEYS[2])
return 1
`;
/** This payment is dealt with (it settled normally, or nothing was paid): never grant credit for it. */
export async function closePurchase(id: string): Promise<boolean> {
  for (let i = 0; i < 2; i++) {
    if ((await kvEval<number>(CLOSE_LUA, [doneKey(id), recordKey(id), OPEN_SET], [KEEP_SEC, id])) !== null) return true;
  }
  return false;
}

/** Grant once: the marker, the balance, the wallet link and the purchase record are one step. */
const GRANT_LUA = `
if not redis.call('SET', KEYS[1], '1', 'NX', 'EX', ARGV[1]) then
  redis.call('SREM', KEYS[3], ARGV[2])
  return 0
end
redis.call('SET', KEYS[4], ARGV[3], 'EX', ARGV[4])
redis.call('SET', KEYS[5], ARGV[5], 'EX', ARGV[4])
redis.call('SADD', KEYS[6], KEYS[4])
redis.call('EXPIRE', KEYS[6], ARGV[4])
redis.call('SREM', KEYS[3], ARGV[2])
redis.call('DEL', KEYS[2])
return 1
`;

type Chain = Pick<ReturnType<typeof client>, "readContract" | "getBlock" | "getLogs" | "getTransactionReceipt">;
const client = () => createPublicClient({ chain: base, transport: baseTransport(8000) });

/** What the chain says about this payment. Throws when it cannot be read. */
async function lookUp(c: Chain, p: UnconfirmedPurchase & { auth: NonNullable<UnconfirmedPurchase["auth"]> }, payTo: string, priceMicro: bigint): Promise<{ state: "paid"; tx: Hex } | { state: "not-paid" } | { state: "open" } | { state: "unclear" }> {
  const from = getAddress(p.auth.from);
  // Block first: if the nonce is unused after a block past the expiry, it can never be used.
  const head = await c.getBlock();
  const used = await c.readContract({ address: USDC_BASE, abi, functionName: "authorizationState", args: [from, p.auth.nonce] });
  if (!used) return { state: Number(head.timestamp) > p.auth.validBefore + EXPIRY_MARGIN_SEC ? "not-paid" : "open" };

  // Used or cancelled: only the transaction says which. It lies between the request and the expiry.
  const back = BigInt(Math.max(0, Number(head.timestamp) - p.at + 60) * BLOCKS_PER_SEC);
  const ahead = BigInt(Math.max(0, Number(head.timestamp) - p.auth.validBefore - 60) * BLOCKS_PER_SEC);
  const first = head.number > back ? head.number - back : 0n;
  const last = head.number - ahead > first ? head.number - ahead : head.number;
  let reads = 0;
  for (let lo = first; lo <= last && reads < MAX_LOG_READS; lo += LOG_CHUNK, reads++) {
    const hi = lo + LOG_CHUNK - 1n < last ? lo + LOG_CHUNK - 1n : last;
    const logs = await c.getLogs({ address: USDC_BASE, event: AUTH_USED, args: { authorizer: from, nonce: p.auth.nonce }, fromBlock: lo, toBlock: hi });
    if (!logs.length) continue;
    const tx = logs[0].transactionHash;
    const receipt = await c.getTransactionReceipt({ hash: tx });
    const paid = receipt.logs.some((l) => {
      if (l.address.toLowerCase() !== USDC_BASE.toLowerCase()) return false;
      try {
        const { args } = decodeEventLog({ abi: [TRANSFER], data: l.data, topics: l.topics });
        return args.from.toLowerCase() === p.auth.from && args.to.toLowerCase() === payTo.toLowerCase() && args.value >= priceMicro;
      } catch {
        return false;
      }
    });
    return paid && receipt.status === "success" ? { state: "paid", tx } : { state: "not-paid" };
  }
  // Spent, but no use of it found: probably cancelled by the buyer. Not something to guess about money.
  return { state: "unclear" };
}

/** Settle every open record against the chain. One unreadable record never stops the others. */
export async function reconcilePurchases(budgetMs = 45_000): Promise<{ ok: boolean; open: number; granted: string[]; dropped: number; manual: string[] }> {
  const out = { ok: true, open: 0, granted: [] as string[], dropped: 0, manual: [] as string[] };
  const ids = await kvEval<string[]>("return redis.call('SMEMBERS', KEYS[1])", [OPEN_SET], []);
  if (ids === null) return { ...out, ok: false };
  const stopAt = Date.now() + budgetMs;
  const payTo = getConfig().payTo ?? "";
  const c = client();
  for (const id of ids) {
    if (Date.now() > stopAt) {
      out.open++;
      continue;
    }
    const read = await kvGetResult(recordKey(id));
    if (!read.ok) {
      out.ok = false;
      continue;
    }
    let p: UnconfirmedPurchase | null = null;
    try {
      p = read.value ? (JSON.parse(read.value) as UnconfirmedPurchase) : null;
    } catch {
      p = null;
    }
    const pack = p && CREDIT_TIERS[parseTier(p.tier) ?? ""];
    if (!p || !pack || !p.auth || !payTo) {
      out.manual.push(p ? `${id} (${p.network || "unknown network"}, payer ${p.payer || "unknown"}, tier ${p.tier || "default"})` : id);
      continue;
    }
    try {
      const priceMicro = BigInt(Math.round(pack.usd * 1e6));
      const r = await lookUp(c, { ...p, auth: p.auth }, payTo, priceMicro);
      if (r.state === "open") {
        out.open++;
        continue;
      }
      if (r.state === "unclear") {
        out.manual.push(`${id} (nonce spent, payment not found, payer ${p.payer})`);
        continue;
      }
      // A tx already in the settlement log was delivered the normal way.
      const known = r.state === "paid" ? await kvGetResult(`settlement:tx:${r.tx.toLowerCase()}`) : null;
      if (known && !known.ok) throw new Error("settlement log unreadable");
      if (r.state === "not-paid" || known?.value) {
        if (await closePurchase(id)) out.dropped++;
        continue;
      }
      const key = `credit:${creditHandle(`ck_${randomBytes(18).toString("hex")}`)}`;
      const paidCents = Math.round(pack.usd * 100);
      const meta = JSON.stringify({ paidCents, mintedCents: pack.credits, payer: p.auth.from, network: NETWORK, asset: "USDC", tx: r.tx, verified: true, updatedAt: new Date().toISOString() });
      const granted = await kvEval<number>(
        GRANT_LUA,
        [doneKey(id), recordKey(id), OPEN_SET, key, `${key}:meta`, `credit:owner:${p.auth.from}`],
        [KEEP_SEC, id, pack.credits, BALANCE_TTL, meta],
      );
      if (granted === null) throw new Error("storage did not confirm the grant"); // the marker makes the next run safe
      if (Number(granted) !== 1) continue;
      out.granted.push(id);
      await bookCreditSale(p.tier);
      await recordSettlement({ at: new Date().toISOString(), service: "buy-credits", serviceName: "Credit pack (settlement confirmed later)", price: `$${pack.usd.toFixed(2)}`, payer: p.auth.from, tx: r.tx, network: NETWORK, rail: "x402" });
    } catch (e) {
      out.ok = false;
      out.open++;
      console.error(`[unconfirmed-purchase] ${id}: ${(e as Error).message.slice(0, 200)}`);
    }
  }
  if (out.manual.length) {
    await alertOwner("credit-unconfirmed", `Credit purchases whose payment failed to confirm and must be checked by hand: ${out.manual.join("; ").slice(0, 900)}`);
  } else if (out.ok) {
    await clearAlert("credit-unconfirmed", "No unconfirmed credit purchases are waiting.");
  }
  return out;
}
