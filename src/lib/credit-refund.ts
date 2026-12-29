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
 *      immediately stops all Fleet child tokens under it), adjusting the
 *      liability ledger and writing the refund record run in ONE Redis EVAL on
 *      the primary — concurrent calls
 *      can never double-refund or spend-and-refund the same cent.
 *   4. Payout: refund-payout.ts sends the transfer from the refund wallet
 *      (REFUND_WALLET_PRIVATE_KEY, a small separate float — never `payTo`) and
 *      retries until it is confirmed. Without a key the refund stays queued and
 *      the owner is alerted.
 */

import "server-only";
import { randomBytes } from "node:crypto";
import { creditHandle, isCreditTokenShape } from "./credits";
import { kvConfigured, kvEval, kvGet, kvSMembers, kvSet } from "./kv";
import {
  PENDING_REFUNDS_SET,
  REFUND_RECORD_TTL,
  REFUND_RECORD_VERSION,
  processRefund,
  readRefund,
  refundKey,
  type CreditRefundRecord,
} from "./refund-payout";

const BALANCE_TTL = 60 * 60 * 24 * 180;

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
 *       [4] credit:owner:<payer>, [5] credits:paid:cents, [6] credits:minted:cents,
 *       [7] credit:refund:<id>, [8] unpaid refund ids
 * ARGV: [1] paidCents, [2] mintedCents, [3] minRefundCents, [4] refund record JSON
 *       without its closing brace (the amounts are only known here), [5] record TTL,
 *       [6] refund id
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
local amounts = string.format(',"refundedCents":%d,"burnedCreditCents":%d,"spentCreditCents":%d}', refundable, spendable, spent)
redis.call('SET', KEYS[7], ARGV[4] .. amounts, 'EX', ARGV[5])
redis.call('SADD', KEYS[8], ARGV[6])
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

export async function burnHandleForRefund(
  handle: string,
  requestedNetwork?: string | null,
  /** How long to wait for the transfer to confirm; null leaves the payout to the cron. */
  confirmMs: number | null = 15_000,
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
  const refundId = `crf_${randomBytes(12).toString("hex")}`;
  const draft = {
    refundId,
    status: "queued",
    recipient: meta.payer,
    originNetwork: meta.network,
    payoutNetwork: target.payoutNetwork,
    asset: target.asset,
    paidCents: meta.paidCents,
    mintedCents: meta.mintedCents,
    txHash: null,
    explorerUrl: null,
    createdAt: new Date().toISOString(),
    sentAt: null,
    v: REFUND_RECORD_VERSION,
  };
  const res = await kvEval<number[]>(
    BURN_FOR_REFUND_LUA,
    [
      `credit:${handle}`,
      `credit:${handle}:mills`,
      metaKeyByHandle(handle),
      `credit:owner:${meta.payer}`,
      "credits:paid:cents",
      "credits:minted:cents",
      refundKey(refundId),
      PENDING_REFUNDS_SET,
    ],
    [meta.paidCents, meta.mintedCents, target.minRefundCents, JSON.stringify(draft).slice(0, -1), REFUND_RECORD_TTL, refundId],
  );
  // No answer is not "nothing happened": the script may have run and only the
  // reply was lost. The record it writes tells the two apart.
  const [code, spendable, second] = Array.isArray(res) ? res.map(Number) : [NaN, 0, 0];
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

  const stored = await readRefund(refundId);
  if (!stored.ok || !stored.rec) {
    throw new CreditRefundError(
      Array.isArray(res)
        ? `Your refund ${refundId} is recorded and will be paid to ${meta.payer}, but its status could not be read just now. Check GET /api/credits/refund?refundId=${refundId}.`
        : `Refund storage did not answer. Check GET /api/credits/refund?refundId=${refundId} in a minute: if it is unknown, your balance was not touched and you can retry.`,
      503,
    );
  }
  if (confirmMs === null) return stored.rec;
  return (await processRefund(refundId, confirmMs).catch(() => null)) ?? stored.rec;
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
  const started = Date.now();
  let lastErr: CreditRefundError | null = null;
  for (const h of handles) {
    try {
      results.push(await burnHandleForRefund(h, requestedNetwork, Date.now() - started < 25_000 ? 4000 : null));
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
  const r = await readRefund(refundId);
  if (!r.ok) throw new CreditRefundError("Could not read that refund right now: retry shortly.", 503);
  return r.rec;
}
