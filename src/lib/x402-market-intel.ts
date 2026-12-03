/**
 * x402 market intelligence — what the Bazaar holds for a capability, and the real
 * demand behind it.
 *
 * The CDP discovery index is the directory agents search, and each indexed
 * resource carries a quality block the index computes itself: 30-day total calls
 * and unique payers. That is actual demand, not a guess — so a builder deciding
 * what to ship, or an agent picking among providers, can see which capabilities
 * are busy and crowded versus thin, and (with a payTo) where a given seller sits.
 *
 * Reads the public discovery/search endpoint (the same one index-health uses,
 * no auth), aggregates the matches for a query, and reports price distribution,
 * networks, distinct sellers and the demand totals. Honest about its source: the
 * index returns partialResults and is known to under-report (the project has
 * filed issues on its completeness), so counts are a floor — "at least this
 * many", never "exactly". A failed read is surfaced, never reported as "none".
 */

import "server-only";
import { USDC_BASE } from "./config";

const SEARCH = "https://api.cdp.coinbase.com/platform/v2/x402/discovery/search";

interface Accept { amount?: string; network?: string; payTo?: string; asset?: string }
interface Resource {
  resource?: string;
  url?: string;
  description?: string;
  curated?: boolean;
  accepts?: Accept[];
  quality?: { l30DaysTotalCalls?: number; l30DaysUniquePayers?: number; lastCalledAt?: string };
}

/** USDC atomic amount (6 decimals) → USD number, or null for a non-USDC accept. */
function usd(accept: Accept | undefined): number | null {
  if (!accept?.amount || !accept.asset) return null;
  if (accept.asset.toLowerCase() !== USDC_BASE.toLowerCase()) return null;
  try { return Number(BigInt(accept.amount)) / 1e6; } catch { return null; }
}

const median = (xs: number[]): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : +((s[m - 1] + s[m]) / 2).toFixed(6);
};

/** One discovery/search read. Returns the resources (a floor) or an error string
 *  — never throws, so the snapshot sweep can tolerate a partial failure. */
async function searchIndex(query: string, payTo?: string): Promise<{ resources: Resource[]; partial: boolean } | { error: string }> {
  const url = `${SEARCH}?query=${encodeURIComponent(query)}${payTo ? `&payTo=${encodeURIComponent(payTo)}` : ""}&limit=20`;
  let res: Response;
  try {
    res = await fetch(url, { headers: { accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(9_000) });
  } catch { return { error: "discovery index unreachable this call" }; }
  if (!res.ok) return { error: `discovery index returned HTTP ${res.status}` };
  try {
    const body = (await res.json()) as { resources?: Resource[]; partialResults?: boolean };
    return { resources: body.resources ?? [], partial: Boolean(body.partialResults) };
  } catch { return { error: "discovery index returned an unreadable body" }; }
}

export async function x402MarketIntel(params: Record<string, string>) {
  // Snapshot mode: sweep the whole Bazaar (no single keyword) — set snapshot=1 or mode=snapshot.
  if (/^(1|true|yes|snapshot|all)$/i.test((params.snapshot || params.mode || "").trim())) {
    return marketSnapshot();
  }

  const query = (params.query || params.q || params.capability || "").trim();
  if (!query) throw new Error("Provide a capability/keyword (query=…, e.g. 'token safety'), or set snapshot=1 for a whole-Bazaar demand snapshot");
  const payTo = (params.payTo || params.seller || "").trim();

  const got = await searchIndex(query, payTo || undefined);
  if ("error" in got) return degraded(query, got.error);
  const resources = got.resources;
  const body = { partialResults: got.partial };
  const prices: number[] = [];
  const sellers = new Set<string>();
  const networks = new Set<string>();
  let totalCalls = 0, totalPayers = 0, curated = 0, withDemand = 0;

  const ranked = resources.map((r) => {
    const a0 = r.accepts?.[0];
    const price = usd(a0);
    if (price !== null) prices.push(price);
    for (const a of r.accepts ?? []) { if (a.payTo) sellers.add(a.payTo.toLowerCase()); if (a.network) networks.add(a.network); }
    if (r.curated) curated++;
    const calls = r.quality?.l30DaysTotalCalls ?? 0;
    const payers = r.quality?.l30DaysUniquePayers ?? 0;
    if (calls > 0) withDemand++;
    totalCalls += calls;
    totalPayers += payers;
    return {
      resource: r.resource || r.url || null,
      description: r.description ? r.description.slice(0, 140) : null,
      priceUsd: price,
      curated: Boolean(r.curated),
      l30dCalls: calls,
      l30dUniquePayers: payers,
    };
  }).sort((a, b) => b.l30dCalls - a.l30dCalls);

  const ours = payTo ? ranked.length : null;

  return {
    query,
    ...(payTo ? { payTo } : {}),
    matches: resources.length,
    partial: Boolean(body.partialResults),
    distinctSellers: sellers.size,
    networks: [...networks],
    priceUsd: { min: prices.length ? Math.min(...prices) : null, median: median(prices), max: prices.length ? Math.max(...prices) : null },
    demand30d: { totalCalls, totalUniquePayers: totalPayers, resourcesWithAnyCalls: withDemand },
    top: ranked.slice(0, 10),
    ...(payTo ? { yourResources: ours } : {}),
    finding:
      resources.length === 0
        ? `The discovery index returned no matches for "${query}" right now. It under-reports (partialResults), so this is "none surfaced", not "none exist".`
        : `At least ${resources.length} indexed resource(s) match "${query}" across ${sellers.size} seller(s); ${withDemand} have taken a call in the last 30 days (${totalCalls} calls, ${totalPayers} unique payers total). Prices from $${prices.length ? Math.min(...prices) : "?"} to $${prices.length ? Math.max(...prices) : "?"}.`,
    note: "x402 market intelligence from the CDP discovery index (the directory agents search). Demand (30-day calls / unique payers) is the index's own quality metric — real, not inferred. The index returns partial results and is known to under-report, so counts are a FLOOR. Pass payTo to scope to one seller. Not financial advice.",
    checkedAt: new Date().toISOString(),
  };
}

/** Capability keywords swept for the whole-Bazaar snapshot — a spread across the
 *  demand the CDP index actually shows (utilities, data, media, on-chain). */
const SNAPSHOT_QUERIES = [
  "token safety", "web search", "news", "weather", "crypto price", "image generation",
  "video", "web scraping", "pdf", "geocoding", "email", "defi", "nft", "wallet",
  "stock", "translation", "llm inference", "data",
];

/**
 * Whole-Bazaar demand snapshot: sweep the capability keywords, dedupe resources,
 * and report the shape of the market — total 30-day calls, the price split that
 * clears, and which capabilities are crowded vs open. Same public source as a
 * single lookup, swept and deduped. Payers can't be deduped across services (the
 * index gives per-service counts only), so there is no global payer total.
 */
async function marketSnapshot() {
  const results = await Promise.all(SNAPSHOT_QUERIES.map((q) => searchIndex(q).then((r) => [q, r] as const)));

  const seen = new Map<string, { resource: string; description: string | null; priceUsd: number | null; l30dCalls: number; l30dUniquePayers: number }>();
  const categories: Array<{ keyword: string; matches: number; distinctSellers: number; calls30d: number }> = [];
  let queriesRun = 0, queryErrors = 0;

  for (const [q, r] of results) {
    if ("error" in r) { queryErrors++; continue; }
    queriesRun++;
    const sellers = new Set<string>();
    let catCalls = 0;
    for (const res of r.resources) {
      const key = res.resource || res.url;
      if (!key) continue;
      const calls = res.quality?.l30DaysTotalCalls ?? 0;
      catCalls += calls;
      for (const a of res.accepts ?? []) if (a.payTo) sellers.add(a.payTo.toLowerCase());
      if (!seen.has(key)) {
        seen.set(key, {
          resource: key,
          description: res.description ? res.description.slice(0, 120) : null,
          priceUsd: usd(res.accepts?.[0]),
          l30dCalls: calls,
          l30dUniquePayers: res.quality?.l30DaysUniquePayers ?? 0,
        });
      }
    }
    categories.push({ keyword: q, matches: r.resources.length, distinctSellers: sellers.size, calls30d: catCalls });
  }

  if (queriesRun === 0) return degraded("snapshot", "discovery index unreachable for every capability query");

  const all = [...seen.values()];
  const prices = all.map((s) => s.priceUsd).filter((p): p is number => p !== null);
  const calls = all.map((s) => s.l30dCalls);
  const totalCalls = calls.reduce((n, c) => n + c, 0);
  const subDime = prices.filter((p) => p < 0.1).length;
  const premium = prices.filter((p) => p >= 0.1).length;
  const pct = (n: number) => (prices.length ? +((n / prices.length) * 100).toFixed(0) : null);

  return {
    mode: "snapshot",
    source: SEARCH,
    queriesRun,
    queryErrors,
    servicesSeen: all.length,
    demand30d: { totalCalls, medianCallsPerService: median(calls), servicesWithAnyCalls: all.filter((s) => s.l30dCalls > 0).length },
    priceSplit: {
      subDimeUsd: { count: subDime, sharePct: pct(subDime) },
      premiumUsd: { count: premium, sharePct: pct(premium) },
      medianUsd: median(prices),
      ceilingUsd: prices.length ? Math.max(...prices) : null,
    },
    // Crowded (high 30-day calls) → open (little/no demand). Sellers count shows saturation.
    categories: categories.sort((a, b) => b.calls30d - a.calls30d),
    topByDemand: all.sort((a, b) => b.l30dCalls - a.l30dCalls).slice(0, 15),
    finding: `Swept ${queriesRun}/${SNAPSHOT_QUERIES.length} capability queries across the CDP discovery index: at least ${all.length} distinct services, ${totalCalls} total 30-day calls (median ${median(calls)}/service). Categories ranked by calls (crowded → open); services ranked by demand. The index under-reports (partial), so every count is a FLOOR.`,
    note: "Whole-Bazaar x402 demand snapshot from the CDP discovery index (same source as a keyword lookup, swept across capabilities and deduped). Demand (30-day calls / unique payers) is the index's own quality metric — real, not inferred, and a FLOOR. Distinct payers cannot be deduped across services (the index returns per-service counts only), so there is no global payer total — use each service's l30dUniquePayers. Not financial advice.",
    checkedAt: new Date().toISOString(),
  };
}

/**
 * The index could not be read. That is not an answer — demand is unknown, not
 * zero — so it is refused (not charged) rather than sold. It used to return a
 * billed `verdict: "unknown"`; from 2026-10 the index also refused limit=200
 * (its maximum is 20), so every call paid for "unknown" until our own paid
 * sweep found it on 2026-10-17.
 */
function degraded(query: string, reason: string): never {
  throw new Error(`x402 discovery index unavailable (${reason}) for "${query}" — not charged, retry shortly`);
}
