/**
 * Unused prepaid credit refund — returns unspent PAID PRINCIPAL back to the
 * original wallet that paid on-chain.
 *
 * ACCOUNTING INVARIANTS:
 *   1. Recipient lock: money can ONLY ever go back to `meta.payer` (the verified
 *      0x… wallet that originally paid on-chain), never to a caller-supplied
 *      destination address.
 *   2. Bonus conservation: promotional prepay bonus (+10% → +50%) is non-cash.
 *      Refundable principal is `min(spendableCents, max(0, paidCents - spentCents))`
 *      where `spentCents = max(0, mintedCents - spendableCents)`.
 *      Example: paid $20 (2000¢), minted $24 (2400¢).
 *        - Spent $0  → refundable $20.00 (400¢ bonus cancelled).
 *        - Spent $6  → refundable $14.00 ($20 − $6).
 *        - Spent $21 → refundable $0.00 (buyer already consumed >$20 of calls).
 *   3. Atomic Lua burn: reading live balance + sub-cent mills remainder,
 *      computing refundable principal, deleting `credit:<handle>` (which also
 *      immediately stops all Fleet child tokens under it), and adjusting the
 *      liability ledger run in ONE Redis EVAL on the primary — concurrent calls
 *      can never double-refund or spend-and-refund the same cent.
 *   4. Two payout execution modes:
 *      - Automatic on-chain ERC-20 transfer when `REFUND_WALLET_PRIVATE_KEY` is
 *        configured and funded (separate capped float wallet — never `payTo`).
 *      - Durable `queued` record (`credit:refund:<id>` + `credits:refunds:pending`)
 *        when no hot key is kept on the server.
 */

import "server-only";
import { randomBytes } from "node:crypto";
import { createPublicClient, createWalletClient, erc20Abi, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base, mainnet } from "viem/chains";
import { baseTransport } from "./base-transport";
import { USDC_BASE } from "./config";
import { creditHandle, isCreditTokenShape } from "./credits";
import { ETH_USDC, ETH_USDT, formatMicroUsdc } from "./eth-credits";
import { ethTransport } from "./eth-transport";
import { kvConfigured, kvEval, kvGet, kvLPush, kvLRange, kvSMembers, kvSet, kvSetChecked } from "./kv";
import { explorerTx } from "./settlement-log";

const BALANCE_TTL = 60 * 60 * 24 * 180;
const REFUND_RECORD_TTL = 60 * 60 * 24 * 180;

export const MIN_REFUND_CENTS_BASE = 10; // $0.10 on Base (~$0.001 gas)
export const MIN_REFUND_CENTS_ETH = 100; // $1.00 on Ethereum L1

export interface CreditPurchaseMeta {
  paidCents: number;
  mintedCents: number;
  payer: string;
  network: string;
  asset: "USDC" | "USDT";
  tx?: string;
  verified: boolean;
  updatedAt: string;
}

export interface CreditRefundRecord {
  refundId: string;
  status: "queued" | "sent";
  recipient: string;
  originNetwork: string;
  payoutNetwork: "eip155:8453" | "eip155:1";
  asset: "USDC" | "USDT";
  paidCents: number;
  mintedCents: number;
  spentCreditCents: number;
  burnedCreditCents: number;
  refundedCents: number;
  refundedUsd: number;
  txHash: string | null;
  explorerUrl: string | null;
  createdAt: string;
  sentAt: string | null;
}

export class CreditRefundError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "CreditRefundError";
  }
}

export const metaKeyByHandle = (handle: string) => `credit:${handle}:meta`;
export const refundKey = (refundId: string) => `credit:refund:${refundId}`;
export const PENDING_REFUNDS_KEY = "credits:refunds:pending";

/** Message signed by the paying wallet when requesting a refund without presenting the token. */
export function creditRefundMessage(address: string, issuedAt: string): string {
  return [
    "x402 Bazaar — refund unused credit to paying wallet",
    `Wallet: ${address.toLowerCase()}`,
    `Issued: ${issuedAt}`,
  ].join("\n");
}

/** Pure principal math: promotional bonus is never cash-refundable. */
export function computeRefundQuote(a: {
  spendableCents: number;
  paidCents: number;
  mintedCents: number;
}): {
  spendableCents: number;
  paidCents: number;
  mintedCents: number;
  spentCreditCents: number;
  refundableCents: number;
  bonusCancelledCents: number;
} {
  const spendableCents = Math.max(0, Math.floor(a.spendableCents));
  const paidCents = Math.max(0, Math.floor(a.paidCents));
  const mintedCents = Math.max(paidCents, Math.floor(a.mintedCents));
  const spentCreditCents = Math.max(0, mintedCents - spendableCents);
  const refundableCents = Math.min(spendableCents, Math.max(0, paidCents - spentCreditCents));
  const bonusCancelledCents = Math.max(0, spendableCents - refundableCents);
  return {
    spendableCents,
    paidCents,
    mintedCents,
    spentCreditCents,
    refundableCents,
    bonusCancelledCents,
  };
}

/** Record verified purchase metadata against a newly minted credit token. */
export async function recordCreditPurchaseMeta(
  token: string,
  meta: Omit<CreditPurchaseMeta, "updatedAt">,
): Promise<void> {
  if (!kvConfigured() || !isCreditTokenShape(token)) return;
  if (!/^0x[0-9a-fA-F]{40}$/.test(meta.payer)) return;
  const handle = creditHandle(token);
  const payload: CreditPurchaseMeta = {
    ...meta,
    payer: meta.payer.toLowerCase(),
    paidCents: Math.max(0, Math.round(meta.paidCents)),
    mintedCents: Math.max(0, Math.round(meta.mintedCents)),
    updatedAt: new Date().toISOString(),
  };
  await kvSet(metaKeyByHandle(handle), JSON.stringify(payload), BALANCE_TTL);
}

export function parsePurchaseMeta(raw: string | null | undefined): CreditPurchaseMeta | null {
  if (!raw || typeof raw !== "string" || !raw.startsWith("{")) return null;
  try {
    const p = JSON.parse(raw) as Partial<CreditPurchaseMeta>;
    if (
      p.verified !== true ||
      typeof p.payer !== "string" ||
      !/^0x[0-9a-f]{40}$/.test(p.payer) ||
      typeof p.paidCents !== "number" ||
      typeof p.mintedCents !== "number" ||
      typeof p.network !== "string"
    ) {
      return null;
    }
    return {
      paidCents: Math.max(0, Math.floor(p.paidCents)),
      mintedCents: Math.max(0, Math.floor(p.mintedCents)),
      payer: p.payer,
      network: p.network,
      asset: p.asset === "USDT" ? "USDT" : "USDC",
      tx: p.tx,
      verified: true,
      updatedAt: p.updatedAt || "",
    };
  } catch {
    return null;
  }
}

export function resolvePayoutTarget(
  meta: CreditPurchaseMeta,
  requestedNetwork?: string | null,
): { payoutNetwork: "eip155:8453" | "eip155:1"; asset: "USDC" | "USDT"; minRefundCents: number } {
  const req = (requestedNetwork || "").trim();
  if (meta.network === "eip155:1") {
    if (req === "eip155:8453") {
      return { payoutNetwork: "eip155:8453", asset: "USDC", minRefundCents: MIN_REFUND_CENTS_BASE };
    }
    if (req && req !== "eip155:1") {
      throw new CreditRefundError("payoutNetwork for an Ethereum purchase must be eip155:1 (default) or eip155:8453 (Base USDC to the same 0x wallet).", 400);
    }
    return { payoutNetwork: "eip155:1", asset: meta.asset, minRefundCents: MIN_REFUND_CENTS_ETH };
  }
  if (meta.network === "eip155:8453") {
    if (req && req !== "eip155:8453") {
      throw new CreditRefundError("Purchases settled on Base (eip155:8453) are refunded on Base (eip155:8453).", 400);
    }
    return { payoutNetwork: "eip155:8453", asset: "USDC", minRefundCents: MIN_REFUND_CENTS_BASE };
  }
  throw new CreditRefundError(`Automatic EVM wallet refunds require a Base (eip155:8453) or Ethereum (eip155:1) purchase; this balance came from ${meta.network}. Contact contact@402.com.tr.`, 400);
}

async function assertNotChildToken(handle: string): Promise<void> {
  const parent = await kvEval<string | null>("return redis.call('HGET', KEYS[1], 'parent')", [`fleet:child:${handle}`], []);
  if (typeof parent === "string" && parent) {
    throw new CreditRefundError(
      "This is a fleet child token. Pausing or deleting a child (/api/credits/fleet) leaves 100% of unused credit on the parent balance; to refund back to the paying wallet, authenticate with the parent token or sign with the paying wallet.",
      403,
    );
  }
}

/**
 * KEYS: [1] credit:<handle>, [2] credit:<handle>:mills, [3] credit:<handle>:meta,
 *       [4] credit:owner:<payer>, [5] credits:paid:cents, [6] credits:minted:cents
 * ARGV: [1] paidCents, [2] mintedCents, [3] minRefundCents
 * -> [refundableCents | -1 below_min | -2 empty, spendableCents, spentCreditCents]
 */
export const BURN_FOR_REFUND_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return {-2, 0, 0} end
local bal = tonumber(raw) or 0
local frac = tonumber(redis.call('GET', KEYS[2]) or '0') or 0
local spendable = bal - math.ceil(frac / 10)
if spendable <= 0 then return {-2, 0, 0} end
local paid = tonumber(ARGV[1]) or 0
local minted = math.max(paid, tonumber(ARGV[2]) or 0)
local minRefund = tonumber(ARGV[3]) or 10
local spent = math.max(0, minted - spendable)
local refundable = math.min(spendable, math.max(0, paid - spent))
if refundable < minRefund then return {-1, spendable, refundable} end
redis.call('DEL', KEYS[1], KEYS[2], KEYS[3])
redis.call('SREM', KEYS[4], KEYS[1])
redis.call('DECRBY', KEYS[5], refundable)
redis.call('DECRBY', KEYS[6], spendable)
return {refundable, spendable, spent}
`;

const READ_LIVE_BALANCE_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return {-1, 0} end
local bal = tonumber(raw) or 0
local frac = tonumber(redis.call('GET', KEYS[2]) or '0') or 0
return {bal - math.ceil(frac / 10), frac}
`;

/** Non-destructive quote of what a parent credit token would refund right now. */
export async function quoteTokenRefund(token: string, requestedNetwork?: string | null) {
  if (!kvConfigured()) throw new CreditRefundError("Credits are unavailable (no durable store).", 503);
  const t = (token || "").trim();
  if (!isCreditTokenShape(t)) throw new CreditRefundError("Send your parent credit token in the `x-credit-token` header.", 401);
  const handle = creditHandle(t);
  await assertNotChildToken(handle);

  const [live, metaRaw] = await Promise.all([
    kvEval<number[]>(READ_LIVE_BALANCE_LUA, [`credit:${handle}`, `credit:${handle}:mills`], []),
    kvGet(metaKeyByHandle(handle)),
  ]);
  if (!Array.isArray(live)) throw new CreditRefundError("Could not read credit balance right now: retry shortly.", 503);
  const spendableCents = Math.max(0, Number(live[0]) || 0);
  if (spendableCents <= 0) throw new CreditRefundError("Unknown, expired, or empty credit token.", 404);

  const meta = parsePurchaseMeta(metaRaw);
  if (!meta) {
    throw new CreditRefundError(
      "This token has no on-chain payer metadata attached (minted before automatic refund tracking, or non-EVM purchase). Contact contact@402.com.tr with your payment txHash.",
      400,
    );
  }

  const target = resolvePayoutTarget(meta, requestedNetwork);
  const q = computeRefundQuote({ spendableCents, paidCents: meta.paidCents, mintedCents: meta.mintedCents });
  return {
    eligible: q.refundableCents >= target.minRefundCents,
    recipient: meta.payer,
    originNetwork: meta.network,
    payoutNetwork: target.payoutNetwork,
    asset: target.asset,
    paidUsd: +(q.paidCents / 100).toFixed(2),
    mintedCreditUsd: +(q.mintedCents / 100).toFixed(2),
    spentCreditUsd: +(q.spentCreditCents / 100).toFixed(2),
    spendableCreditUsd: +(q.spendableCents / 100).toFixed(2),
    refundableUsd: +(q.refundableCents / 100).toFixed(2),
    bonusNonCashUsd: +(q.bonusCancelledCents / 100).toFixed(2),
    minRefundUsd: +(target.minRefundCents / 100).toFixed(2),
    note:
      meta.network === "eip155:1" && target.payoutNetwork === "eip155:1" && q.refundableCents > 0 && q.refundableCents < MIN_REFUND_CENTS_ETH
        ? "Balance is below the $1.00 Ethereum L1 minimum (L1 gas), but can be refunded down to $0.10 on Base to the exact same 0x wallet by passing payoutNetwork='eip155:8453'."
        : "Refunds return unspent paid principal exclusively to the wallet that paid; promotional prepay bonus is non-cash. Executing POST /api/credits/refund permanently invalidates this token and any Fleet child tokens under it.",
  };
}

async function trySendOnchainRefund(rec: CreditRefundRecord): Promise<string | null> {
  const pk = (process.env.REFUND_WALLET_PRIVATE_KEY || "").trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(pk)) return null;
  try {
    const account = privateKeyToAccount(pk as `0x${string}`);
    const isEth = rec.payoutNetwork === "eip155:1";
    const chain = isEth ? mainnet : base;
    const transport = isEth ? ethTransport(10_000) : baseTransport(10_000);
    const tokenAddr = (isEth ? (rec.asset === "USDT" ? ETH_USDT : ETH_USDC) : USDC_BASE) as Address;
    const micro = BigInt(rec.refundedCents) * 10_000n;

    const pub = createPublicClient({ chain, transport });
    const held = await pub.readContract({
      address: tokenAddr,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [account.address],
    });
    if (held < micro) {
      console.warn(`[credit-refund] ${rec.refundId}: float wallet holds ${formatMicroUsdc(held)} < ${formatMicroUsdc(micro)} ${rec.asset}; queued`);
      return null;
    }

    const wallet = createWalletClient({ account, chain, transport });
    const hash = await wallet.writeContract({
      address: tokenAddr,
      abi: erc20Abi,
      functionName: "transfer",
      args: [rec.recipient as Address, micro],
    });
    return hash;
  } catch (err) {
    console.error(`[credit-refund] ${rec.refundId}: auto-payout failed, keeping queued: ${(err as Error).message}`);
    return null;
  }
}

export async function burnHandleForRefund(
  handle: string,
  requestedNetwork?: string | null,
): Promise<CreditRefundRecord> {
  await assertNotChildToken(handle);
  const metaRaw = await kvGet(metaKeyByHandle(handle));
  const meta = parsePurchaseMeta(metaRaw);
  if (!meta) {
    const balRaw = await kvGet(`credit:${handle}`);
    if (!balRaw || (parseInt(balRaw, 10) || 0) <= 0) {
      throw new CreditRefundError("Credit balance is empty or already refunded.", 404);
    }
    throw new CreditRefundError(
      "This credit balance has no verified on-chain EVM payer record attached. Contact contact@402.com.tr with your payment txHash.",
      400,
    );
  }
  const target = resolvePayoutTarget(meta, requestedNetwork);
  const res = await kvEval<number[]>(
    BURN_FOR_REFUND_LUA,
    [
      `credit:${handle}`,
      `credit:${handle}:mills`,
      metaKeyByHandle(handle),
      `credit:owner:${meta.payer}`,
      "credits:paid:cents",
      "credits:minted:cents",
    ],
    [meta.paidCents, meta.mintedCents, target.minRefundCents],
  );
  if (!Array.isArray(res)) {
    throw new CreditRefundError("Refund unavailable (storage error) — balance was NOT touched, retry shortly.", 503);
  }
  const [code, spendable, second] = res.map(Number);
  if (code === -2) {
    throw new CreditRefundError("Credit balance is empty or already refunded.", 404);
  }
  if (code === -1) {
    const extraHint =
      meta.network === "eip155:1" && target.payoutNetwork === "eip155:1" && second >= MIN_REFUND_CENTS_BASE
        ? ` Pass {"payoutNetwork":"eip155:8453"} to receive $${(second / 100).toFixed(2)} USDC on Base at the same wallet ${meta.payer}.`
        : "";
    throw new CreditRefundError(
      `Refundable paid principal is $${(second / 100).toFixed(2)} (remaining credit $${(spendable / 100).toFixed(2)}; promotional bonus is non-cash), below the $${(target.minRefundCents / 100).toFixed(2)} minimum on ${target.payoutNetwork}. Your credit token was NOT burned and remains spendable.${extraHint}`,
      400,
    );
  }

  const refundId = `crf_${randomBytes(12).toString("hex")}`;
  const createdAt = new Date().toISOString();
  const rec: CreditRefundRecord = {
    refundId,
    status: "queued",
    recipient: meta.payer,
    originNetwork: meta.network,
    payoutNetwork: target.payoutNetwork,
    asset: target.asset,
    paidCents: meta.paidCents,
    mintedCents: meta.mintedCents,
    spentCreditCents: second,
    burnedCreditCents: spendable,
    refundedCents: code,
    refundedUsd: +(code / 100).toFixed(2),
    txHash: null,
    explorerUrl: null,
    createdAt,
    sentAt: null,
  };

  // Persist the refund record BEFORE attempting any network transfer so a crash never loses it.
  const saved = await kvSetChecked(refundKey(refundId), JSON.stringify(rec), REFUND_RECORD_TTL);
  if (!saved.ok) {
    console.error(`[credit-refund] CRITICAL ${refundId}: burned ${code}c for ${meta.payer} (${target.payoutNetwork}) but record write failed: ${saved.detail}`);
  }
  await kvLPush(PENDING_REFUNDS_KEY, refundId, 500).catch(() => {});

  const txHash = await trySendOnchainRefund(rec);
  if (txHash) {
    rec.status = "sent";
    rec.txHash = txHash;
    rec.explorerUrl = explorerTx(rec.payoutNetwork, txHash);
    rec.sentAt = new Date().toISOString();
    await kvSet(refundKey(refundId), JSON.stringify(rec), REFUND_RECORD_TTL).catch(() => {});
  }

  return rec;
}

/** Refund by presenting the parent x-credit-token directly (no signature required; recipient is locked to meta.payer). */
export async function refundByToken(token: string, requestedNetwork?: string | null): Promise<CreditRefundRecord> {
  if (!kvConfigured()) throw new CreditRefundError("Credits are unavailable (no durable store).", 503);
  const t = (token || "").trim();
  if (!isCreditTokenShape(t)) throw new CreditRefundError("Send a valid parent `x-credit-token` header.", 401);
  return burnHandleForRefund(creditHandle(t), requestedNetwork);
}

/** Refund all eligible balances indexed to a verified paying wallet (after caller verified wallet signature). */
export async function refundByOwnerWallet(owner: string, requestedNetwork?: string | null): Promise<CreditRefundRecord[]> {
  if (!kvConfigured()) throw new CreditRefundError("Credits are unavailable (no durable store).", 503);
  const addr = owner.toLowerCase();
  const keys = await kvSMembers(`credit:owner:${addr}`);
  const handles = keys
    .map((k) => (k.startsWith("credit:") ? k.slice("credit:".length) : ""))
    .filter((h) => /^[0-9a-f]{24}$/.test(h));
  if (!handles.length) {
    throw new CreditRefundError("No refundable credit balance found for this wallet.", 404);
  }
  const results: CreditRefundRecord[] = [];
  let lastErr: CreditRefundError | null = null;
  for (const h of handles) {
    try {
      results.push(await burnHandleForRefund(h, requestedNetwork));
    } catch (e) {
      if (e instanceof CreditRefundError) lastErr = e;
      else throw e;
    }
  }
  if (!results.length) {
    throw lastErr ?? new CreditRefundError("No eligible unspent paid principal to refund for this wallet.", 400);
  }
  return results;
}

export async function getRefundStatus(refundId: string): Promise<CreditRefundRecord | null> {
  if (!kvConfigured() || !/^crf_[0-9a-f]{24}$/.test(refundId)) return null;
  const raw = await kvGet(refundKey(refundId));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as CreditRefundRecord;
  } catch {
    return null;
  }
}

export async function listPendingRefunds(limit = 50): Promise<CreditRefundRecord[]> {
  if (!kvConfigured()) return [];
  const ids = await kvLRange(PENDING_REFUNDS_KEY, 0, Math.min(limit, 200) - 1);
  const uniq = [...new Set(ids)];
  const records = await Promise.all(uniq.map((id) => getRefundStatus(id)));
  return records.filter((r): r is CreditRefundRecord => Boolean(r && r.status === "queued"));
}
