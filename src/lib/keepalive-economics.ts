/**
 * What the keepalive actually costs, and what outsiders actually pay.
 *
 * The keepalive settles a payment against endpoints nobody has bought lately so
 * they stay inside the Bazaar's rolling window.
 *
 * THAT USDC IS NOT A COST
 * -----------------------
 * It was described as one here, and on the panel, and that was wrong. Checked on
 * chain against a real settlement (the $1 credit pack, tx 0xddfb88cd…): the
 * transaction contains exactly ONE USDC Transfer log, buyer → seller, for the
 * full amount. The facilitator takes no cut, and the gas was paid by
 * 0x772003a2… — the facilitator's own submitter, not us.
 *
 * Both wallets are ours. So the money goes in a circle and the net cash movement
 * is zero. Counting it as spend made the conveyor look like a drain and framed a
 * question ("is being findable worth $0.18/day?") whose premise did not hold.
 *
 * What the keepalive DOES cost is the upstream each call consumes: Anthropic
 * tokens on the 11 AI services, Exa/Tavily quota on the 5 search-backed ones.
 * The other 145 read chain data and free APIs. At one refresh per service per
 * three weeks that is well under one AI call a day.
 *
 * So the number that matters is external revenue on its own, and this reports it
 * without the false denominator.
 *
 * WHAT THE WINDOW IS FOR
 * ----------------------
 * External revenue was about $0.45 over the fourteen days to 2026-09-16, across
 * 16 wallets, with 13 of 161 services bought at all. Read alone that invites
 * "there is no demand" — and the fortnight cannot support it, because until
 * 2026-09-14 the catalogue published unusable examples for 107 of 159 required
 * parameters, eleven services were absent from discovery while reading as fresh,
 * and the CDN refused library clients outright. An agent that found us often
 * could not construct a call that worked.
 *
 * So that figure measures a broken funnel, not a market. This keeps the count
 * from a stated start date so the next reading is taken with the funnel whole,
 * and refuses to draw a conclusion before two weeks of it exist.
 *
 * COUNTED, NOT DERIVED
 * --------------------
 * External revenue used to be inferred: settled-in-the-revenue-window minus
 * circulated-all-time. Those are different periods, so the subtraction produced
 * noise — on 2026-09-22 it read $0 external over 5.1 days, three days after a
 * wallet had paid $0.70 in one afternoon.
 *
 * Both sides are now counted where they happen and share one start date. The
 * x402 paid path knows who signed, so a settlement that is not ours is a fact
 * rather than a residue, and a payer we cannot read is left out entirely —
 * an unknown payer might be our own buyer, and inventing demand is the one
 * direction this ledger exists to avoid.
 */

import "server-only";
import { OKX_SELLER_WALLET } from "./okx-wallet";
import { createHash } from "node:crypto";
import { kvGet, kvSet, kvIncrBy, kvConfigured, kvHIncrBy, kvHGetAll, kvSAdd, kvSMembers } from "./kv";
import { kvMode } from "./kv-budget";
import { recordPaidCall } from "./live-events";

const KEY = {
  /** Cents the keepalive has settled against our own endpoints. */
  spent: "keepalive:spent:cents",
  /** How many such settlements. */
  calls: "keepalive:calls",
  /** When counting began — the baseline date, so a ratio has a window. */
  since: "keepalive:since",
  /**
   * Cents settled by somebody who is not us, counted at settle time.
   *
   * This used to be derived: external = (settled in the revenue window) minus
   * (circulated, all time). Those are different periods — an ~11-hour block
   * scan against a counter running since the baseline — so the subtraction was
   * meaningless. On 2026-09-22 it read $0 external over 5.1 days, three days
   * after a wallet had paid $0.70 in one afternoon.
   *
   * Counting it where it happens makes both sides cumulative and both sides
   * start at the same moment.
   */
  /** Up to 2026-09-26, in whole cents (a $0.002 sale was booked as 1¢). Read, no longer written. */
  external: "external:revenue:cents",
  /** From then on, in mills: a $0.002 sale is 2. */
  externalMills: "external:revenue:mills",
  externalCalls: "external:calls",
  /** Per-service external paid calls (hash serviceId → count), for the public leaderboard. */
  externalByService: "external:calls:svc",
  /** When per-service counting began — later than `since`. */
  externalByServiceSince: "external:calls:svc:since",
  /** Per-chain external paid calls (hash "base"|"solana" → count) — which rail agents pay on. */
  externalByChain: "external:calls:chain",
  /** Per-chain external revenue in mills (hash "base"|"solana" → mills). */
  externalChainMills: "external:mills:chain",
  /** Distinct external payers, as truncated sha256 hashes — never addresses. */
  externalPayers: "external:payers",
} as const;

/**
 * Wallets that are ours besides the server buyer: the owner's test wallet (it
 * bought the whole catalog once on 2026-10-11), the OKX.AI seller wallet that
 * tests the X Layer rail, plus any listed in
 * OWN_PAYER_ADDRESSES (comma-separated). Their purchases are not demand.
 */
const OWN_PAYERS = new Set(
  ["0xfe21a68f21d556a3c4274a44c2fb5410c50cda1c", OKX_SELLER_WALLET, ...(process.env.OWN_PAYER_ADDRESSES ?? "").split(",")]
    .map((a) => a.trim().toLowerCase())
    .filter(Boolean),
);
export const isOwnPayer = (addr: string) => OWN_PAYERS.has(addr.toLowerCase());
/** The same list, published in the agent card so outside counters can exclude it. */
export const ownPayerWallets = () => [...OWN_PAYERS];

/**
 * The demand counters cost about ten commands per outside payment, so they stay
 * on when KV_ANALYTICS=off stops the per-request analytics. They pause only when
 * the shared KV budget runs low (kv-budget.ts).
 */
const demandCountersOn = () => kvConfigured() && kvMode() === "normal";

const payerHash = (addr: string) => createHash("sha256").update(addr.toLowerCase()).digest("hex").slice(0, 16);

/**
 * Public, demand-only view for the leaderboard: what outside payers bought.
 * Counts only — no revenue, no addresses. Our own buyer never enters these keys
 * (the x402 path filters it before calling recordExternalRevenue).
 */
export async function externalLeaderboard(): Promise<{
  /** False when the counters could not be read: the zeros then mean "unknown". */
  counting: boolean;
  since: string | null;
  externalCalls: number;
  distinctPayers: number;
  services: { id: string; calls: number }[];
}> {
  if (!demandCountersOn()) return { counting: false, since: null, externalCalls: 0, distinctPayers: 0, services: [] };
  const [perServiceSince, bySvc, payers] = await Promise.all([
    kvGet(KEY.externalByServiceSince),
    kvHGetAll(KEY.externalByService),
    kvSMembers(KEY.externalPayers),
  ]);
  const services = Object.entries(bySvc)
    .map(([id, calls]) => ({ id, calls: Number(calls) || 0 }))
    .filter((s) => s.calls > 0)
    .sort((a, b) => b.calls - a.calls);
  // Totals come from the per-service counters only. The older all-time
  // `external:calls` may include the owner's test wallet (excluded only from
  // 2026-10-14), so it is not shown publicly.
  return { counting: true, since: perServiceSince, externalCalls: services.reduce((n, x) => n + x.calls, 0), distinctPayers: payers.length, services };
}

/**
 * Tally one external settlement onto the per-chain counters (base | solana | near).
 * The x402 path calls this with the payload network; the NEAR Intents credit mint
 * calls it with "near" so that rail shows alongside Base/Solana on the dashboard.
 * Only the chain counters move here — never the revenue/call totals — so a caller
 * that books revenue elsewhere (NEAR_LEDGER) is not double-counted.
 */
export async function recordChainSettlement(chain: string, mills: number): Promise<void> {
  if (!demandCountersOn() || !Number.isFinite(mills) || mills <= 0) return;
  try {
    await Promise.all([
      kvHIncrBy(KEY.externalByChain, chain, 1),
      kvHIncrBy(KEY.externalChainMills, chain, Math.round(mills)),
    ]);
  } catch {
    /* books are the counters elsewhere; this is only the chain split */
  }
}

/**
 * External paid calls split by settlement rail (Base / Solana / NEAR), so the
 * dashboard can show which chain agents actually pay on.
 */
export async function externalByChain(): Promise<{ chain: string; calls: number; usd: number }[]> {
  if (!demandCountersOn()) return [];
  const [calls, mills] = await Promise.all([kvHGetAll(KEY.externalByChain), kvHGetAll(KEY.externalChainMills)]);
  return Object.entries(calls)
    .map(([chain, c]) => ({ chain, calls: Number(c) || 0, usd: (Number(mills[chain]) || 0) / 1000 }))
    .filter((x) => x.calls > 0)
    .sort((a, b) => b.calls - a.calls);
}

/**
 * Record one settlement by somebody else.
 *
 * Called from the x402 paid path, which knows the payer address, so "not us" is
 * decided from who actually signed rather than inferred from a total.
 */
export async function recordExternalRevenue(mills: number, serviceId?: string, payer?: string, network?: "base" | "solana" | "xlayer"): Promise<void> {
  if (!kvConfigured() || !Number.isFinite(mills) || mills <= 0) return;
  try {
    if (!(await kvGet(KEY.since))) await kvSet(KEY.since, new Date().toISOString());
    await Promise.all([kvIncrBy(KEY.externalMills, Math.round(mills)), kvIncrBy(KEY.externalCalls, 1)]);
    if (!demandCountersOn()) return;
    if (serviceId) {
      if (!(await kvGet(KEY.externalByServiceSince))) await kvSet(KEY.externalByServiceSince, new Date().toISOString());
      await kvHIncrBy(KEY.externalByService, serviceId, 1);
    }
    // Which rail the payment settled on. A Solana payer can't be read (base58,
    // not EVM), so network comes from the payment payload; default "base".
    await recordChainSettlement(network ?? "base", mills);
    if (payer) await kvSAdd(KEY.externalPayers, payerHash(payer));
  } catch {
    /* the settlement is the point; this is only the books */
  }
  // The live feed's copy: service id + price + time (+ chain) only — the payer never goes in.
  if (serviceId) await recordPaidCall(serviceId, mills, Date.now(), network);
}

/**
 * Record one keepalive settlement.
 *
 * Called only after a successful paid response, so a failed call — which settles
 * nothing — never enters the books. Failure is swallowed: this is accounting,
 * and it must not be able to break the run it is describing.
 */
export async function recordKeepaliveSpend(cents: number): Promise<void> {
  if (!kvConfigured() || !Number.isFinite(cents) || cents <= 0) return;
  try {
    // Set once, never overwritten: the window has to start somewhere fixed, or
    // every reading is against a different denominator.
    if (!(await kvGet(KEY.since))) await kvSet(KEY.since, new Date().toISOString());
    await Promise.all([kvIncrBy(KEY.spent, Math.round(cents)), kvIncrBy(KEY.calls, 1)]);
  } catch {
    /* the settlement is the point; this is only the books */
  }
}

export interface KeepaliveEconomics {
  /** ISO date counting started. null before the first settlement is recorded. */
  since: string | null;
  days: number;
  /** USDC the keepalive moved between our own wallets. Circulated, not spent. */
  circulatedUsd: number;
  settlements: number;
  circulatedUsdPerDay: number;
  /** Settled revenue less our own keepalive — what outsiders actually paid. */
  externalUsd: number;
  /** Settlements by somebody who is not us, over the same window. */
  externalCalls: number;
  externalUsdPerDay: number;
  /**
   * External revenue against circulated USDC — a scale reference, NOT a return
   * on spend. The circulated amount costs us nothing (see the header), so a
   * ratio below 1 is not a loss; it only says how small outside demand is next
   * to the traffic we generate keeping listings alive.
   */
  externalVsCirculated: number | null;
  verdict: string;
}

/**
 * Read the ledger. Both sides are counted at settle time and share a start
 * date, so no caller has to supply a figure and no two periods can be mixed.
 */
export async function keepaliveEconomics(): Promise<KeepaliveEconomics | null> {
  if (!demandCountersOn()) return null;
  const [since, spentRaw, callsRaw, extRaw, extCallsRaw, extMillsRaw] = await Promise.all([
    kvGet(KEY.since),
    kvGet(KEY.spent),
    kvGet(KEY.calls),
    kvGet(KEY.external),
    kvGet(KEY.externalCalls),
    kvGet(KEY.externalMills),
  ]);
  const spentCents = Number(spentRaw ?? 0) || 0;
  const settlements = Number(callsRaw ?? 0) || 0;
  const circulatedUsd = +(spentCents / 100).toFixed(2);

  const startedAt = since ? new Date(since) : null;
  // At least one, so a first-day reading is a daily rate rather than a division
  // by zero dressed up as infinity.
  const days = startedAt ? Math.max(1, (Date.now() - startedAt.getTime()) / 86_400_000) : 0;

  // Counted, not derived. Our own settlements never enter this number in the
  // first place, so there is nothing to subtract and no window to mismatch.
  const externalUsd = +((Number(extRaw ?? 0) || 0) / 100 + (Number(extMillsRaw ?? 0) || 0) / 1000).toFixed(3);
  const externalCalls = Number(extCallsRaw ?? 0) || 0;
  const perDay = (n: number) => (days > 0 ? +(n / days).toFixed(3) : 0);
  const externalVsCirculated = circulatedUsd > 0 ? +(externalUsd / circulatedUsd).toFixed(2) : null;

  return {
    since: since ?? null,
    days: +days.toFixed(1),
    circulatedUsd,
    settlements,
    circulatedUsdPerDay: perDay(circulatedUsd),
    externalUsd,
    externalCalls,
    externalUsdPerDay: perDay(externalUsd),
    externalVsCirculated,
    verdict:
      days < 14
        ? `Too early to read: ${days.toFixed(0)} day(s) of data. The catalogue only began publishing runnable examples on 2026-09-14, so anything shorter than a couple of weeks is measuring the fix, not the market.`
        : `Outside demand is $${externalUsd.toFixed(2)} over ${days.toFixed(0)} days. The keepalive USDC alongside it is circular — our own wallets, no facilitator cut, gas paid by the facilitator — so it is not a cost to weigh this against. The real cost of staying indexed is the upstream each refresh consumes: Anthropic on 11 services, Exa/Tavily on 5, nothing on the other 145.`,
  };
}
