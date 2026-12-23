/**
 * stock-liquidity-map — where a tokenized stock's Base liquidity actually is,
 * and what sits on top of it.
 *
 * Base Growth's 2026 review (2026-12-23): tokenized-stock volume tops $1B a
 * week and 96% of it trades through Aerodrome pools; Aave V4's Coinbase Stocks
 * market on Base holds tens of millions of stocks posted as collateral. Both
 * matter to anyone sizing a trade:
 *  - venue: how much of the stock's DEX depth is on Aerodrome versus elsewhere,
 *    and which pool is deepest;
 *  - overhang: stock posted as Aave V4 collateral. When the 24/5 reference
 *    reopens after a gap, liquidations sell that collateral into these same
 *    pools, so collateral that is large next to DEX depth is a sell wall in
 *    waiting;
 *  - incentives: Merkl campaigns paying for the stock's pools or lending, and
 *    when they end.
 *
 * Read-only. DEX data from DexScreener (Base pools only); collateral and
 * incentives from Merkl's live campaign list (its TVL for the Aave V4 Coinbase
 * Stocks supply campaigns). Not offered to US persons; not financial advice.
 */

import "server-only";
import { dexTokenPairs } from "./upstream-cache";
import { deepestPool, type DexPoolLike } from "./dex-pool";
import { findStockBySymbol } from "./tokenized-stocks";
import { marketSession } from "./stock-fair-value";
import { campaignsFor, merklBaseLive, summarise, type Campaign, type MerklOpportunity } from "./merkl";

/** Overhang above this share of DEX depth is called out. */
export const OVERHANG_WARN_PCT = 50;

export interface VenueRow {
  dex: string;
  liquidityUsd: number;
  sharePct: number;
  pools: number;
}

/** DexScreener lists Aerodrome under both "aero" and "aerodrome" (and slipstream variants). */
export function dexName(id: string | undefined): string {
  const k = (id || "unknown").toLowerCase();
  return /^aero(drome)?\b|^aerodrome/.test(k) ? "aerodrome" : k;
}

/** Pure: DEX depth by venue, deepest first. */
export function venues(pairs: readonly DexPoolLike[], token: string): VenueRow[] {
  const a = token.toLowerCase();
  const mine = pairs.filter((p) => p?.baseToken?.address?.toLowerCase() === a || p?.quoteToken?.address?.toLowerCase() === a);
  const total = mine.reduce((t, p) => t + (Number(p.liquidity?.usd) || 0), 0);
  const by = new Map<string, { liq: number; n: number }>();
  for (const p of mine) {
    const k = dexName(p.dexId);
    const r = by.get(k) ?? { liq: 0, n: 0 };
    r.liq += Number(p.liquidity?.usd) || 0;
    r.n += 1;
    by.set(k, r);
  }
  return [...by.entries()]
    .map(([dex, r]) => ({ dex, liquidityUsd: Math.round(r.liq), sharePct: total > 0 ? +((r.liq / total) * 100).toFixed(1) : 0, pools: r.n }))
    .sort((x, y) => y.liquidityUsd - x.liquidityUsd);
}

/** Pure: the stock supplied to Aave V4's Coinbase Stocks market, from Merkl's supply campaigns. */
export function aaveCollateralUsd(rows: readonly MerklOpportunity[], token: string): number | null {
  const a = token.toLowerCase();
  // Spoke and hub campaigns report the same supply; take the largest single one, never the sum.
  const supply = rows.filter(
    (o) => o.type === "AAVE_V4_SPOKE_SUPPLY" && (o.tokens ?? []).some((t) => t.address?.toLowerCase() === a) && typeof o.tvl === "number",
  );
  if (!supply.length) return null;
  return Math.round(Math.max(...supply.map((o) => o.tvl!)));
}

/** Pure: the plain-language reading. */
export function readLines(x: {
  sym: string;
  totalLiquidityUsd: number;
  aerodromeSharePct: number | null;
  deepest: { dex: string; liquidityUsd: number } | null;
  aaveCollateralUsd: number | null;
  overhangPct: number | null;
  session: string;
  incentives: { liveCampaigns: number; soonestEndDays: number | null };
}): string[] {
  const out: string[] = [];
  if (x.totalLiquidityUsd <= 0) out.push(`${x.sym} has no indexed Base DEX liquidity — no exit to size against.`);
  else {
    out.push(
      `${x.sym}: $${x.totalLiquidityUsd.toLocaleString("en-US")} of Base DEX liquidity` +
        (x.aerodromeSharePct !== null ? `, ${x.aerodromeSharePct}% of it on Aerodrome` : "") +
        (x.deepest ? `; deepest pool on ${x.deepest.dex} ($${x.deepest.liquidityUsd.toLocaleString("en-US")}).` : "."),
    );
  }
  if (x.aaveCollateralUsd !== null) {
    const rel = x.overhangPct !== null ? ` — ${x.overhangPct}% of its DEX depth` : "";
    const warn =
      x.overhangPct !== null && x.overhangPct >= OVERHANG_WARN_PCT
        ? x.session === "regular"
          ? " A sharp move can trigger liquidations that sell into these pools."
          : " The reference is frozen while the US market is shut; a reopen gap can liquidate positions that then sell into these pools."
        : "";
    out.push(`$${x.aaveCollateralUsd.toLocaleString("en-US")} of ${x.sym} is posted as Aave V4 collateral on Base${rel}.${warn}`);
  }
  if (x.incentives.liveCampaigns > 0) {
    out.push(
      `${x.incentives.liveCampaigns} live Merkl campaign${x.incentives.liveCampaigns === 1 ? "" : "s"} pay for ${x.sym} liquidity or lending` +
        (x.incentives.soonestEndDays !== null ? `; the soonest ends in ${x.incentives.soonestEndDays} days.` : "."),
    );
  }
  return out;
}

export interface StockLiquidityMap {
  symbol: string;
  token: string;
  session: string;
  totalLiquidityUsd: number;
  aerodromeSharePct: number | null;
  venues: VenueRow[];
  deepestPool: { dex: string; pair: string | null; liquidityUsd: number; priceUsd: number | null } | null;
  aaveCollateralUsd: number | null;
  overhangPct: number | null;
  incentives: ReturnType<typeof summarise> & { campaigns: Campaign[] };
  read: string[];
}

/** The map for a known stock token. Upstream failures leave their part null; never throws. */
export async function stockLiquidityFor(token: string, sym: string): Promise<StockLiquidityMap> {
  const [pairsR, merklR] = await Promise.allSettled([dexTokenPairs<DexPoolLike>(token), merklBaseLive()]);
  const pairs = pairsR.status === "fulfilled" && pairsR.value ? pairsR.value : [];
  const rows = merklR.status === "fulfilled" ? merklR.value : [];
  const v = venues(pairs, token);
  const total = v.reduce((t, r) => t + r.liquidityUsd, 0);
  const aero = v.filter((r) => r.dex === "aerodrome").reduce((t, r) => t + r.liquidityUsd, 0);
  const deep = deepestPool(pairs, token);
  const collateral = merklR.status === "fulfilled" ? aaveCollateralUsd(rows, token) : null;
  const overhangPct = collateral !== null && total > 0 ? +((collateral / total) * 100).toFixed(1) : null;
  const campaigns = merklR.status === "fulfilled" ? campaignsFor(rows, token) : [];
  const inc = { ...summarise(campaigns), campaigns: campaigns.slice(0, 10) };
  const session = marketSession(new Date());
  const deepestPoolOut = deep
    ? { dex: dexName(deep.pair.dexId), pair: deep.pair.pairAddress ?? null, liquidityUsd: Math.round(deep.liquidityUsd), priceUsd: deep.priceUsd }
    : null;
  return {
    symbol: sym,
    token,
    session,
    totalLiquidityUsd: total,
    aerodromeSharePct: total > 0 ? +((aero / total) * 100).toFixed(1) : null,
    venues: v,
    deepestPool: deepestPoolOut,
    aaveCollateralUsd: collateral,
    overhangPct,
    incentives: inc,
    read: readLines({
      sym,
      totalLiquidityUsd: total,
      aerodromeSharePct: total > 0 ? +((aero / total) * 100).toFixed(1) : null,
      deepest: deepestPoolOut,
      aaveCollateralUsd: collateral,
      overhangPct,
      session,
      incentives: inc,
    }),
  };
}

export async function stockLiquidityMap(params: Record<string, string>) {
  const q = (params.symbol || params.address || params.token || "").trim();
  if (!q) throw new Error("Provide symbol= (NVDA, NVDAc) or the stock's token address.");
  const stock = await findStockBySymbol(q);
  if (!stock) throw new Error(`"${q}" is not a Coinbase tokenized stock on Base. Pass a ticker (NVDA) or its token address.`);
  const m = await stockLiquidityFor(stock.token, stock.sym);
  return {
    ...m,
    ticker: stock.ticker,
    name: stock.name,
    sources: "DexScreener (Base pools); Merkl live campaigns (Aave V4 Coinbase Stocks supply TVL, incentives).",
    note: "Tokenized stocks are not offered to US persons. Not financial advice.",
    checkedAt: new Date().toISOString(),
  };
}
