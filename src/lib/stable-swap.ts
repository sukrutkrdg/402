/**
 * stable-swap — a guarded stablecoin-to-stablecoin (or FX) swap on Base or Solana.
 *
 * Moving between stables looks riskless and is where agents lose quietly: a leg that has
 * slipped its peg, a thin pool that quotes 1 USDC for 0.97 USDT, or a USDC→EURC route priced
 * far from the euro rate. This runs, in order:
 *   1. peg on both legs (stablecoin-peg: deepest pool on that chain; EURC against the euro):
 *      a depegged or unreadable leg is a STOP;
 *   2. safe-swap / sol-safe-swap: verdict on what is bought, the caller's policy, the route,
 *      and the transaction guard (known router, exact amount, payout to the taker);
 *   3. the spread: the route's WORST fill (its minimum output) against the fair rate
 *      (1:1 for same-currency, the ECB rate for EUR↔USD), capped by maxSpreadBps.
 * GO = the guarded, ready-to-sign transaction; STOP = the failed rule. We never hold funds.
 * Not financial advice.
 */

import "server-only";
import { STABLES, stablecoinPeg, type PegChain, type PegRow } from "./stablecoin-peg";
import { safeSwap } from "./safe-swap";
import { solSafeSwap } from "./sol-safe-swap";

interface Check { rule: string; ok: boolean; detail: string }

/** Pure: the worst fill's spread against the fair rate, in bps (positive = you get less). Exported for tests. */
export function spreadBps(sellAmount: number, buyMin: number, sellPegUsd: number, buyPegUsd: number): number {
  const fair = (sellAmount * sellPegUsd) / buyPegUsd; // what the sale is worth in the bought coin
  return Math.round((1 - buyMin / fair) * 10_000);
}

/** Pure: the default cap — tighter for same-currency, looser across currencies (FX spread). */
export function defaultMaxSpreadBps(sellPeg: "USD" | "EUR", buyPeg: "USD" | "EUR"): number {
  return sellPeg === buyPeg ? 100 : 200;
}

function pegCheck(row: PegRow | undefined, sym: string): Check {
  if (!row || row.status === "unknown") return { rule: `${sym} peg readable`, ok: false, detail: "price unreadable right now: peg unknown" };
  return {
    rule: `${sym} holds its peg`,
    ok: row.status !== "depeg",
    detail: `$${row.priceUsd} on ${row.chain}, ${row.deviationBps} bps from its ${row.peg} peg (${row.status})`,
  };
}

export async function stableSwap(params: Record<string, string>) {
  const chain = ((params.chain || "base").trim().toLowerCase()) as PegChain;
  if (chain !== "base" && chain !== "solana") throw new Error("chain is base or solana — not charged");
  const onChain = STABLES.filter((s) => s.chain === chain);
  const find = (q: string) => onChain.find((s) => s.symbol.toLowerCase() === q.trim().toLowerCase() || s.address.toLowerCase() === q.trim().toLowerCase());
  const sell = find(params.sell || "");
  const buy = find(params.buy || "");
  const covered = onChain.map((s) => s.symbol).join(", ");
  if (!sell || !buy) throw new Error(`sell and buy must both be stablecoins on ${chain}: ${covered} — not charged. For other tokens use ${chain === "base" ? "safe-swap" : "sol-safe-swap"}.`);
  if (sell.address === buy.address) throw new Error("sell and buy are the same coin — not charged");
  const amount = (params.amount || "").trim();
  if (!/^\d*\.?\d+$/.test(amount) || Number(amount) <= 0) throw new Error("amount must be a positive number of the coin you sell — not charged");
  const maxSpreadBps = params.maxSpreadBps ? Number(params.maxSpreadBps) : defaultMaxSpreadBps(sell.peg, buy.peg);
  if (!Number.isInteger(maxSpreadBps) || maxSpreadBps < 1 || maxSpreadBps > 1000) throw new Error("maxSpreadBps is in bps: 1–1000 — not charged");

  const head = { chain, sell: { symbol: sell.symbol, address: sell.address }, buy: { symbol: buy.symbol, address: buy.address }, amount, taker: params.taker, maxSpreadBps };
  const stop = (reason: string, checks: Check[], extra: Record<string, unknown> = {}) => ({ decision: "STOP" as const, reason, ...head, checks, ...extra, transaction: null, checkedAt: new Date().toISOString() });

  // 1. Peg on both legs.
  const peg = await stablecoinPeg({ chain });
  const rowOf = (s: typeof sell) => peg.rows.find((r) => r.address === s.address);
  const sRow = rowOf(sell);
  const bRow = rowOf(buy);
  const checks: Check[] = [pegCheck(sRow, sell.symbol), pegCheck(bRow, buy.symbol)];
  const unread = checks.some((c) => !c.ok && c.rule.endsWith("readable"));
  if (checks.some((c) => !c.ok)) {
    return stop(checks.filter((c) => !c.ok).map((c) => `${c.rule}: ${c.detail}`).join("; "), checks, unread ? { charged: false, receipt: { refundable: true } } : {});
  }

  // 2. The guarded swap (verdict, policy, route, transaction guard).
  const inner = { ...params, sell: sell.address, buy: buy.address, amount, slippage: params.slippage || "30" };
  const r = (chain === "base" ? await safeSwap(inner) : await solSafeSwap(inner)) as Record<string, unknown> & { decision: string; checks?: Check[]; quote?: Record<string, unknown> };
  checks.push(...(r.checks ?? []));
  if (r.decision !== "GO") return { ...r, ...head, checks, stableChecks: checks.slice(0, 2) };

  // 3. The spread on the worst fill.
  const q = r.quote ?? {};
  const buyMin =
    chain === "base"
      ? // The minimum only: no minimum means the worst fill is unknown, so the check fails (STOP).
        Number((q.buy as { minAmount?: string } | undefined)?.minAmount)
      : Number((q as { minBuyAmount?: string }).minBuyAmount ?? (q as { buyAmount?: string }).buyAmount);
  const sellPeg = sRow!.pegUsd!;
  const buyPeg = bRow!.pegUsd!;
  const spread = Number.isFinite(buyMin) && buyMin > 0 ? spreadBps(Number(amount), buyMin, sellPeg, buyPeg) : null;
  const spreadCheck: Check = {
    rule: `worst fill within ${(maxSpreadBps / 100).toFixed(2)}% of the fair rate`,
    ok: spread !== null && spread <= maxSpreadBps,
    detail:
      spread === null
        ? "the route returned no minimum output"
        : `minimum ${buyMin} ${buy.symbol} for ${amount} ${sell.symbol}: ${spread >= 0 ? "" : "+"}${(Math.abs(spread) / 100).toFixed(2)}% ${spread >= 0 ? "under" : "over"} the fair rate${sell.peg !== buy.peg ? ` (ECB ${sell.peg}/${buy.peg} ${(sellPeg / buyPeg).toFixed(4)})` : " (1:1)"}`,
  };
  checks.push(spreadCheck);
  if (!spreadCheck.ok) return stop(`${spreadCheck.rule}: ${spreadCheck.detail}`, checks, { quote: q });

  return {
    ...r,
    ...head,
    checks,
    fairRate: +(sellPeg / buyPeg).toFixed(6),
    worstSpreadBps: spread,
    note: "Peg on both legs, the safe-swap verdict + transaction guard, and the worst fill against the fair rate (1:1, or the ECB rate for EUR↔USD). We never hold funds. Not financial advice.",
  };
}
