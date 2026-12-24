/**
 * stock-quote-check — is the price this route offers for a tokenized stock sane?
 *
 * Coinbase's tokenized stocks (NVDAc, AAPLc…) trade on thin Base pools next to
 * deep ones. An aggregator picks a route by its own rules, and for an illiquid
 * stock it can quote a price far from the real one: on 2026-12-16, LiFi quoted
 * AEOc, AMCc, AURc and AXONc absurdly far above their reference. An agent that
 * signs such a quote overpays at once.
 *
 * This takes a buy (USDC → stock), gets the route's quote (LiFi, or a quote the
 * agent already holds via `quoteOut`), turns it into an effective price per
 * share and compares it with the reference (Chainlink, else Coinbase's NAV).
 * OK / CAUTION / STOP, with the deviation in bps. Read-only: it never returns a
 * transaction. The stock's own checks (transfer policy, wallet eligibility)
 * are pre-trade-gate's job; run both before buying. Not financial advice.
 */

import "server-only";
import { getAddress } from "viem";
import { stockFairValue } from "./stock-fair-value";
import { realStockPrice } from "./stock-quote";

const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const QUOTE_FROM = "0x000000000000000000000000000000000000dEaD"; // quotes only; never sent

export type QuoteDecision = "OK" | "CAUTION" | "STOP";

/** Tokenized stocks whose underlying has no public listing (pre-IPO): priced by Coinbase's NAV only. */
export const NOT_LISTED = new Set(["ANT"]);

/** Pure: the decision for a deviation from the reference. A frozen reference (US
 *  market shut) legitimately drifts, so it gets wider bands. */
export function quoteDecision(devBps: number, referenceFrozen: boolean): { decision: QuoteDecision; okBps: number; stopBps: number } {
  const okBps = referenceFrozen ? 200 : 100;
  const stopBps = referenceFrozen ? 500 : 300;
  // Paying LESS than the reference is no overpayment, but a large gap still means
  // the reference or the route is wrong, so it is not OK either.
  const d = Math.abs(devBps);
  const decision: QuoteDecision = d <= okBps ? "OK" : d <= stopBps ? "CAUTION" : "STOP";
  return { decision, okBps, stopBps };
}

/**
 * Pure: is the reference price live, or frozen by a corporate action? Base's B20 guide: while a
 * split or dividend is processed, mint/redeem pause and the Chainlink NAV feed freezes at its last
 * value while transfers continue, and integrators must "never settle against a frozen feed". The
 * market-hours freeze (nights, weekends) is expected and handled by the wider band; this one is not.
 * STOP when: the issuer reports paused features, the reference is older than its 24 h heartbeat
 * during an open session, or a corporate action is announced and the reference has not moved
 * for over 6 h of an open session (the freeze that precedes it).
 */
export const CORPORATE_ACTION_STALE_HOURS = 6;
export function corporateActionCheck(fair: {
  session?: string;
  referenceFrozen?: boolean;
  referenceStale?: boolean;
  reference?: { ageHours?: number } | null;
  pausedFeatures?: readonly string[];
  pendingCorporateAction?: { description?: string } | null;
}): { rule: string; ok: boolean; detail: string } {
  const paused = fair.pausedFeatures ?? [];
  const age = fair.reference?.ageHours ?? null;
  const open = !fair.referenceFrozen;
  const pending = fair.pendingCorporateAction ?? null;
  const problems: string[] = [];
  if (paused.length) problems.push(`issuer has paused ${paused.join(", ")} (corporate-action window: the reference feed is frozen)`);
  if (fair.referenceStale) problems.push(`reference is ${age} h old during an open session (24 h heartbeat missed)`);
  if (pending && open && age !== null && age > CORPORATE_ACTION_STALE_HOURS) {
    problems.push(`${pending.description ?? "a corporate action"} is announced and the reference has not moved for ${age} h of an open session`);
  }
  return {
    rule: "reference not frozen by a corporate action",
    ok: problems.length === 0,
    detail: problems.length ? `${problems.join("; ")}. Base's B20 guide: never settle against a frozen feed. Retry after it resumes.` : pending ? `live (${pending.description ?? "a corporate action"} announced, reference still moving)` : "live",
  };
}

interface LifiQuote {
  tool?: string;
  message?: string;
  action?: { toToken?: { decimals?: number; symbol?: string } };
  estimate?: { toAmount?: string; toAmountMin?: string; feeCosts?: { amountUSD?: string }[]; gasCosts?: { amountUSD?: string }[] };
}

async function lifiQuote(token: string, amountUsd: number): Promise<{ tool: string; out: number; minOut: number; feesUsd: number }> {
  const from = BigInt(Math.round(amountUsd * 1e6)).toString();
  const url =
    `https://li.quest/v1/quote?fromChain=8453&toChain=8453&fromToken=${USDC_BASE}&toToken=${token}` +
    `&fromAmount=${from}&fromAddress=${QUOTE_FROM}&slippage=0.005`;
  let res: Response;
  try {
    res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new Error("Route quote (LiFi) unreachable — not charged, retry shortly");
  }
  const j = (await res.json().catch(() => ({}))) as LifiQuote;
  if (!res.ok || !j.estimate?.toAmount) {
    throw new Error(`No route quote for this stock at this size (LiFi: ${j.message ?? res.status}) — not charged`);
  }
  const dec = j.action?.toToken?.decimals ?? 18;
  const scale = 10 ** dec;
  const fees = [...(j.estimate.feeCosts ?? []), ...(j.estimate.gasCosts ?? [])].reduce((s, f) => s + (Number(f.amountUSD) || 0), 0);
  return {
    tool: j.tool ?? "lifi",
    out: Number(j.estimate.toAmount) / scale,
    minOut: Number(j.estimate.toAmountMin ?? j.estimate.toAmount) / scale,
    feesUsd: Math.round(fees * 100) / 100,
  };
}

/** The stock's reference price: Chainlink, else Coinbase NAV, else the listed share's last price times the multiplier. */
export async function stockReference(symbol: string) {
  // Reference and market state first: it also proves the address is a Coinbase stock.
  const fair = await stockFairValue({ symbol });
  // No Chainlink feed or NAV (common for thinly traded stocks): fall back to the
  // listed share's last price times the token's multiplier.
  let reference: { source: string; price: number; updatedAt?: string; ageHours?: number; feed?: string } | null = fair.reference ?? null;
  // A pre-IPO token (ANTc) has no listed share: a "last price" for its ticker would be some other security.
  if (!reference && !NOT_LISTED.has(fair.ticker.toUpperCase())) {
    const last = await realStockPrice(fair.ticker);
    if (last) reference = { source: "market_last_price", price: last * (fair.multiplier ?? 1) };
  }
  return { fair, reference };
}

export async function stockQuoteCheck(params: Record<string, string>) {
  const symbol = (params.symbol || params.token || params.address || "").trim();
  if (!symbol) throw new Error("Provide symbol= (NVDA, NVDAc or the token address)");
  const amountUsd = params.amountUsd ? Number(params.amountUsd) : 100;
  if (!(amountUsd >= 1 && amountUsd <= 100_000)) throw new Error("amountUsd is the USDC you would spend: 1–100000 (default 100)");
  const given = params.quoteOut !== undefined && params.quoteOut !== "" ? Number(params.quoteOut) : null;
  if (given !== null && !(given > 0)) throw new Error("quoteOut is the number of shares (tokens) your route says you get; a positive number");

  const { fair, reference } = await stockReference(symbol);
  const ref = reference?.price ?? null;
  if (!ref) throw new Error(`${fair.symbol} has no reference price right now (no Chainlink feed, NAV or market price) — not charged`);

  const route = given !== null
    ? { source: "your quote" as const, tool: null, out: given, minOut: null as number | null, feesUsd: null as number | null }
    : { source: "lifi" as const, ...(await lifiQuote(fair.token, amountUsd)) };
  if (!(route.out > 0)) throw new Error("The route quotes zero shares — not charged");

  const effectivePriceUsd = amountUsd / route.out;
  const devBps = Math.round((effectivePriceUsd / ref - 1) * 10_000);
  const banded = quoteDecision(devBps, fair.referenceFrozen);
  const { okBps, stopBps } = banded;
  // A reference frozen by a corporate action cannot price the route: STOP whatever the gap.
  const freeze = corporateActionCheck(fair);
  const decision: QuoteDecision = freeze.ok ? banded.decision : "STOP";
  const pct = (Math.abs(devBps) / 100).toFixed(2);
  const above = devBps >= 0 ? "above" : "below";

  const warnings = [...(fair.warnings ?? [])];
  if (fair.pausedFeatures && Array.isArray(fair.pausedFeatures) && fair.pausedFeatures.length) {
    warnings.push(`Paused on this stock: ${fair.pausedFeatures.join(", ")}.`);
  }

  const reason = !freeze.ok
    ? `Reference frozen: ${freeze.detail}`
    : decision === "OK"
      ? `Effective price $${effectivePriceUsd.toFixed(4)} is ${pct}% ${above} the reference $${ref.toFixed(4)}: within ${okBps / 100}%.`
      : decision === "CAUTION"
        ? `Effective price $${effectivePriceUsd.toFixed(4)} is ${pct}% ${above} the reference $${ref.toFixed(4)}. Try a smaller size or another route.`
        : `Effective price $${effectivePriceUsd.toFixed(4)} is ${pct}% ${above} the reference $${ref.toFixed(4)}, beyond ${stopBps / 100}%. Do not sign this route.`;

  return {
    symbol: fair.symbol,
    ticker: fair.ticker,
    token: getAddress(fair.token),
    amountUsd,
    route: {
      source: route.source,
      tool: route.tool,
      sharesOut: Number(route.out.toPrecision(8)),
      sharesOutMin: route.minOut !== null ? Number(route.minOut.toPrecision(8)) : null,
      feesUsd: route.feesUsd,
    },
    effectivePriceUsd: Number(effectivePriceUsd.toFixed(6)),
    reference,
    referenceFrozen: fair.referenceFrozen,
    session: fair.session,
    dexPriceUsd: fair.dex?.priceUsd ?? null,
    deviationBps: devBps,
    decision,
    reason,
    thresholds: { okBps, stopBps },
    referenceCheck: freeze,
    warnings,
    next: "Before buying, also run pre-trade-gate on this address (with wallet=) for transfer policy and wallet eligibility.",
    note: "Compares a route's buy quote with the stock's reference price (Chainlink, else Coinbase NAV, else the listed share's last price times the multiplier). Fees are inside the quote. Read-only: no transaction is returned and nothing is traded. Not financial advice.",
    checkedAt: new Date().toISOString(),
  };
}
