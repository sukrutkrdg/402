/**
 * Pays credit refunds on-chain, and keeps trying until each one is CONFIRMED.
 *
 * By the time we get here the buyer's credit is already burned, so two things
 * must never happen: a refund that is forgotten, and a refund that is paid twice.
 *
 *   Not forgotten: the burn script (credit-refund.ts) writes the record and adds
 *   its id to PENDING_REFUNDS_SET in the same atomic step. Only a confirmed
 *   receipt removes it. A cron (/api/cron/refunds) retries what is left and
 *   alerts the owner when one is still unpaid after an hour.
 *
 *   Not paid twice: the transfer is signed and SAVED before it is broadcast. A
 *   retry looks for that transaction first and sends the same signed bytes
 *   again; a fee bump reuses the same nonce, so at most one of them can land. A
 *   new nonce is used only when the old attempt reverted, or when another
 *   transaction has held its nonce for NONCE_SETTLE_MS and ours has no receipt.
 */

import "server-only";
import { createPublicClient, encodeFunctionData, erc20Abi, keccak256, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base, mainnet } from "viem/chains";
import { alertOwner, clearAlert } from "./alert-owner";
import { baseTransport } from "./base-transport";
import { USDC_BASE } from "./config";
import { ETH_USDC, ETH_USDT, formatMicroUsdc } from "./eth-credits";
import { ethTransport } from "./eth-transport";
import { kvDel, kvEval, kvGetResult, kvLRange, kvSAdd, kvSRem, kvSetChecked, kvSetNxResult } from "./kv";
import { explorerTx } from "./settlement-log";

export const REFUND_RECORD_TTL = 60 * 60 * 24 * 180;
/** Ids of refunds not yet confirmed on-chain. */
export const PENDING_REFUNDS_SET = "credits:refunds:unpaid";
/** The list used before 2026-12-29; the sweep moves its ids into the set. */
export const LEGACY_PENDING_LIST = "credits:refunds:pending";
export const refundKey = (refundId: string) => `credit:refund:${refundId}`;

/** Records written with this version carry their attempt, so they are safe to retry. */
export const REFUND_RECORD_VERSION = 2;
const LOCK_SEC = 180; // > maxDuration of every caller
const NONCE_SETTLE_MS = 10 * 60_000;
const FEE_BUMP_AFTER_MS = 20 * 60_000;
const ALERT_AFTER_MS = 60 * 60_000;
const MAX_REVERTS = 3;

export interface RefundAttempt {
  nonce: number;
  raw: Hex;
  /** Every hash signed for this nonce, newest last. Only one can land. */
  hashes: Hex[];
  signedAt: string;
  maxFeePerGas: string;
  maxPriorityFeePerGas: string;
  nonceTakenAt?: string;
}

export interface CreditRefundRecord {
  refundId: string;
  /** queued: not broadcast yet. submitted: broadcast, not confirmed. sent: confirmed on-chain. */
  status: "queued" | "submitted" | "sent";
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
  // Internal (publicRefund strips these).
  v?: number;
  attempt?: RefundAttempt | null;
  reverts?: number;
  lastError?: string | null;
}

/** What a caller may see: no signed bytes, no internal errors. */
export function publicRefund(rec: CreditRefundRecord) {
  const { v: _v, attempt: _a, reverts: _r, lastError: _e, ...pub } = rec;
  return pub;
}

type ReadRefund = { ok: true; rec: CreditRefundRecord | null } | { ok: false };

export async function readRefund(refundId: string): Promise<ReadRefund> {
  const r = await kvGetResult(refundKey(refundId));
  if (!r.ok) return { ok: false };
  if (!r.value) return { ok: true, rec: null };
  try {
    const rec = JSON.parse(r.value) as CreditRefundRecord;
    return { ok: true, rec: { ...rec, refundedUsd: +(rec.refundedCents / 100).toFixed(2) } };
  } catch {
    return { ok: false };
  }
}

const save = async (rec: CreditRefundRecord) =>
  (await kvSetChecked(refundKey(rec.refundId), JSON.stringify(rec), REFUND_RECORD_TTL)).ok;

function refundAccount() {
  const pk = (process.env.REFUND_WALLET_PRIVATE_KEY || "").trim();
  return /^0x[0-9a-fA-F]{64}$/.test(pk) ? privateKeyToAccount(pk as Hex) : null;
}

function clientFor(network: CreditRefundRecord["payoutNetwork"]) {
  return network === "eip155:1"
    ? createPublicClient({ chain: mainnet, transport: ethTransport(10_000) })
    : createPublicClient({ chain: base, transport: baseTransport(10_000) });
}

/** The receipt's status, or null when the chain has none. Throws when it could not be read. */
async function receiptStatus(pub: ReturnType<typeof clientFor>, hash: Hex): Promise<"success" | "reverted" | null> {
  try {
    return (await pub.getTransactionReceipt({ hash })).status;
  } catch (err) {
    if ((err as Error).name === "TransactionReceiptNotFoundError") return null;
    throw err;
  }
}

async function markSent(rec: CreditRefundRecord, hash: string): Promise<CreditRefundRecord> {
  const done: CreditRefundRecord = {
    ...rec,
    status: "sent",
    txHash: hash,
    explorerUrl: explorerTx(rec.payoutNetwork, hash),
    sentAt: new Date().toISOString(),
    v: REFUND_RECORD_VERSION,
    attempt: null,
    lastError: null,
  };
  // Stays pending if this write fails: the next sweep finds the receipt again.
  if (!(await save(done))) return { ...rec, status: "submitted", txHash: hash, explorerUrl: done.explorerUrl };
  await kvSRem(PENDING_REFUNDS_SET, rec.refundId).catch(() => {});
  return done;
}

/** Settle the outcome of the hashes already signed: paid, reverted, or still unknown. */
async function settledOutcome(pub: ReturnType<typeof clientFor>, hashes: Hex[]): Promise<{ status: "success" | "reverted"; hash: Hex } | null> {
  for (const hash of [...hashes].reverse()) {
    const status = await receiptStatus(pub, hash);
    if (status) return { status, hash };
  }
  return null;
}

async function waitForOutcome(pub: ReturnType<typeof clientFor>, hashes: Hex[], ms: number) {
  const until = Date.now() + ms;
  for (;;) {
    const o = await settledOutcome(pub, hashes).catch(() => null);
    if (o || Date.now() >= until) return o;
    await new Promise((r) => setTimeout(r, Math.min(1000, Math.max(1, until - Date.now()))));
  }
}

/**
 * Move one refund forward as far as it can go now. Safe to call at any time and
 * from several places at once: one holder per payout network, and the record is
 * read again under that lock.
 */
export async function processRefund(refundId: string, confirmMs = 0): Promise<CreditRefundRecord | null> {
  const first = await readRefund(refundId);
  if (!first.ok || !first.rec) return null;
  if (first.rec.status === "sent" && first.rec.v === REFUND_RECORD_VERSION) {
    await kvSRem(PENDING_REFUNDS_SET, refundId).catch(() => {});
    return first.rec;
  }
  const lockKey = `credits:refund:lock:${first.rec.payoutNetwork}`;
  if ((await kvSetNxResult(lockKey, LOCK_SEC)) !== "acquired") return first.rec;
  try {
    const again = await readRefund(refundId);
    if (!again.ok || !again.rec) return first.rec;
    return await advance(again.rec, confirmMs);
  } finally {
    await kvDel(lockKey).catch(() => {});
  }
}

async function advance(rec: CreditRefundRecord, confirmMs: number): Promise<CreditRefundRecord> {
  const fail = async (msg: string): Promise<CreditRefundRecord> => {
    console.error(`[credit-refund] ${rec.refundId}: ${msg}`);
    const next = { ...rec, lastError: msg.slice(0, 200) };
    await save(next).catch(() => false);
    return next;
  };

  const pub = clientFor(rec.payoutNetwork);

  // Written before attempts were recorded. "sent" there meant broadcast, so check
  // it; "queued" may hide a broadcast that errored, so a person must look first.
  if (rec.v !== REFUND_RECORD_VERSION) {
    if (rec.status === "sent" && rec.txHash) {
      const status = await receiptStatus(pub, rec.txHash as Hex).catch(() => null);
      if (status === "success") return markSent(rec, rec.txHash);
    }
    return rec;
  }
  if (rec.status === "sent") return rec;

  const account = refundAccount();
  if (!account) return rec;

  const isEth = rec.payoutNetwork === "eip155:1";
  const token = (isEth ? (rec.asset === "USDT" ? ETH_USDT : ETH_USDC) : USDC_BASE) as Address;
  const micro = BigInt(rec.refundedCents) * 10_000n;
  const data = encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [rec.recipient as Address, micro] });

  try {
    let reuse: RefundAttempt | null = null;

    if (rec.attempt) {
      const a = rec.attempt;
      const outcome = await settledOutcome(pub, a.hashes);
      if (outcome?.status === "success") return markSent(rec, outcome.hash);
      if (outcome?.status === "reverted") {
        rec = { ...rec, status: "queued", txHash: null, explorerUrl: null, attempt: null, reverts: (rec.reverts ?? 0) + 1 };
        return fail(`transfer ${outcome.hash} reverted`);
      }
      const used = await pub.getTransactionCount({ address: account.address, blockTag: "latest" });
      if (used > a.nonce) {
        // Another transaction holds our nonce. A lagging node can also look like
        // this, so wait before treating the attempt as dead.
        if (!a.nonceTakenAt) {
          rec = { ...rec, attempt: { ...a, nonceTakenAt: new Date().toISOString() } };
          return fail(`nonce ${a.nonce} was used by another transaction; waiting to confirm`);
        }
        if (Date.now() - Date.parse(a.nonceTakenAt) < NONCE_SETTLE_MS) return rec;
        rec = { ...rec, status: "queued", txHash: null, explorerUrl: null, attempt: null };
      } else if (Date.now() - Date.parse(a.signedAt) < FEE_BUMP_AFTER_MS) {
        await pub.sendRawTransaction({ serializedTransaction: a.raw }).catch(() => {}); // usually "already known"
        return await confirm(rec, a.hashes, confirmMs);
      } else {
        reuse = a; // still unmined: sign again with a higher fee, same nonce
      }
    }

    if ((rec.reverts ?? 0) >= MAX_REVERTS) return rec; // a person must look (the sweep alerts)

    const held = await pub.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [account.address] });
    if (held < micro) return fail(`refund wallet holds ${formatMicroUsdc(held)} ${rec.asset}, needs ${formatMicroUsdc(micro)}`);

    const [gas, fees, nonce] = await Promise.all([
      pub.estimateGas({ account: account.address, to: token, data }),
      pub.estimateFeesPerGas(),
      reuse ? reuse.nonce : pub.getTransactionCount({ address: account.address, blockTag: "pending" }),
    ]);
    // Nodes accept a replacement only when both fees rise by at least 10%.
    const bump = (now: bigint, old?: string) => {
      const min = old ? (BigInt(old) * 125n) / 100n + 1n : 0n;
      return now > min ? now : min;
    };
    const maxPriorityFeePerGas = bump(fees.maxPriorityFeePerGas, reuse?.maxPriorityFeePerGas);
    const wantMax = bump(fees.maxFeePerGas, reuse?.maxFeePerGas);
    const maxFeePerGas = wantMax > maxPriorityFeePerGas ? wantMax : maxPriorityFeePerGas;
    const raw = await account.signTransaction({
      type: "eip1559",
      chainId: isEth ? mainnet.id : base.id,
      nonce,
      to: token,
      data,
      value: 0n,
      gas: (gas * 12n) / 10n,
      maxFeePerGas,
      maxPriorityFeePerGas,
    });
    const hash = keccak256(raw);
    const attempt: RefundAttempt = {
      nonce,
      raw,
      hashes: [...(reuse?.hashes ?? []), hash],
      signedAt: new Date().toISOString(),
      maxFeePerGas: maxFeePerGas.toString(),
      maxPriorityFeePerGas: maxPriorityFeePerGas.toString(),
    };
    const next: CreditRefundRecord = { ...rec, status: "submitted", txHash: hash, explorerUrl: explorerTx(rec.payoutNetwork, hash), attempt, lastError: null };
    // Never broadcast a transfer we have not recorded: a retry could not see it.
    if (!(await save(next))) return fail("could not save the signed transfer; nothing was broadcast");
    rec = next;
    try {
      await pub.sendRawTransaction({ serializedTransaction: raw });
    } catch (err) {
      return await fail(`broadcast error, will retry the same transaction: ${(err as Error).message}`);
    }
    return await confirm(rec, attempt.hashes, confirmMs);
  } catch (err) {
    return fail((err as Error).message);
  }

  async function confirm(r: CreditRefundRecord, hashes: Hex[], ms: number): Promise<CreditRefundRecord> {
    const outcome = await waitForOutcome(pub, hashes, ms);
    // A revert is handled by the next run, which reads the same receipt.
    return outcome?.status === "success" ? markSent(r, outcome.hash) : r;
  }
}

/** Ids still unpaid, or null when storage could not be read. */
async function unpaidIds(): Promise<string[] | null> {
  const legacy = await kvLRange(LEGACY_PENDING_LIST, 0, -1);
  for (const id of legacy) await kvSAdd(PENDING_REFUNDS_SET, id);
  const ids = await kvEval<string[]>("return redis.call('SMEMBERS', KEYS[1])", [PENDING_REFUNDS_SET], []);
  if (!Array.isArray(ids)) return null;
  if (legacy.length && legacy.every((id) => ids.includes(id))) await kvDel(LEGACY_PENDING_LIST);
  return ids;
}

export async function listPendingRefunds(limit = 50): Promise<CreditRefundRecord[]> {
  const ids = (await unpaidIds()) ?? [];
  const recs = await Promise.all(ids.slice(0, limit).map(readRefund));
  return recs.flatMap((r) => (r.ok && r.rec && r.rec.status !== "sent" ? [r.rec] : []));
}

/** Retry every unpaid refund and tell the owner about the ones that stay unpaid. */
export async function sweepRefunds(budgetMs = 60_000): Promise<{ ok: boolean; pending: number; paid: number; stuck: string[] }> {
  const started = Date.now();
  const ids = await unpaidIds();
  if (!ids) return { ok: false, pending: 0, paid: 0, stuck: [] };
  let paid = 0;
  let unread = 0;
  const stuck: CreditRefundRecord[] = [];
  const missing: string[] = [];
  for (const id of ids) {
    const before = await readRefund(id);
    if (!before.ok) {
      unread++;
      continue;
    }
    if (!before.rec) {
      missing.push(id);
      continue;
    }
    const rec = Date.now() - started < budgetMs ? ((await processRefund(id, 5000)) ?? before.rec) : before.rec;
    if (rec.status === "sent" && rec.v === REFUND_RECORD_VERSION) paid++;
    else if (rec.v !== REFUND_RECORD_VERSION || (rec.reverts ?? 0) >= MAX_REVERTS || Date.now() - Date.parse(rec.createdAt) > ALERT_AFTER_MS) stuck.push(rec);
  }
  if (stuck.length || missing.length) {
    const lines = stuck
      .slice(0, 10)
      .map((r) => `${r.refundId}: $${r.refundedUsd.toFixed(2)} ${r.asset} on ${r.payoutNetwork} to ${r.recipient} — ${r.v !== REFUND_RECORD_VERSION ? "old record, check the chain by hand before paying" : r.lastError || (refundAccount() ? r.status : "REFUND_WALLET_PRIVATE_KEY not set")}`);
    await alertOwner(
      "credit-refund",
      `${stuck.length + missing.length} credit refund(s) unpaid; the buyers' credit is already burned.\n${[...lines, ...missing.slice(0, 5).map((id) => `${id}: record missing`)].join("\n")}`,
    );
  } else if (!unread) {
    await clearAlert("credit-refund", "All credit refunds are paid and confirmed.");
  }
  return { ok: unread === 0, pending: ids.length - paid, paid, stuck: [...stuck.map((r) => r.refundId), ...missing] };
}
