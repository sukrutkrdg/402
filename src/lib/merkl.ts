/**
 * incentive-check — is this token's liquidity paid for, and when does the pay stop?
 *
 * Base runs its growth through rewards campaigns: 135 in 2026, most of them on
 * Merkl (Base Growth, "A Year of Base Growth", 2026-12-23). A pool or lending
 * market whose depth is bought with rewards is deep until the campaign ends;
 * that is when an exit sized for today's liquidity can find much less of it.
 *
 * This reads Merkl's public opportunities API for live campaigns on Base and
 * returns the ones that touch an address — a token, a pool, a vault or a
 * lending market: who pays, how much a day, on how much TVL, and when it ends.
 * It reports what is scheduled; it does not predict what liquidity will stay.
 *
 * The list is cached per instance for 10 minutes (never in KV), and one fetch
 * reads at most MAX_PAGES pages.
 */

import "server-only";

const API = "https://api.merkl.xyz/v4/opportunities";
const PAGE = 100;
const MAX_PAGES = 4;
const TTL_MS = 10 * 60_000;

export interface MerklOpportunity {
  type: string;
  identifier: string;
  name: string;
  action?: string;
  status?: string;
  tvl?: number;
  apr?: number;
  dailyRewards?: number;
  liveCampaigns?: number;
  latestCampaignEnd?: string;
  earliestCampaignEnd?: string;
  explorerAddress?: string;
  depositUrl?: string;
  tokens?: Array<{ address?: string; symbol?: string }>;
  protocol?: { id?: string; name?: string } | null;
}

export interface Campaign {
  protocol: string | null;
  name: string;
  type: string;
  action: string | null;
  tvlUsd: number | null;
  aprPct: number | null;
  dailyRewardsUsd: number | null;
  endsAt: string | null;
  daysLeft: number | null;
  identifier: string;
}

let cache: { at: number; rows: MerklOpportunity[] } | null = null;
let inflight: Promise<MerklOpportunity[]> | null = null;

async function fetchLive(): Promise<MerklOpportunity[]> {
  const rows: MerklOpportunity[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await fetch(`${API}?chainId=8453&status=LIVE&items=${PAGE}&page=${page}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`Merkl ${res.status}`);
    const batch = (await res.json()) as unknown;
    if (!Array.isArray(batch)) throw new Error("Merkl returned no list");
    rows.push(...(batch as MerklOpportunity[]));
    if (batch.length < PAGE) break;
  }
  return rows;
}

/** Live Merkl opportunities on Base. Throws when Merkl cannot be read and nothing is cached. */
export async function merklBaseLive(): Promise<MerklOpportunity[]> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.rows;
  if (!inflight) {
    inflight = fetchLive()
      .then((rows) => {
        cache = { at: Date.now(), rows };
        return rows;
      })
      .finally(() => {
        inflight = null;
      });
  }
  try {
    return await inflight;
  } catch (e) {
    if (cache) return cache.rows; // a stale list beats none for a report
    throw e;
  }
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Pure: the campaigns among `rows` that touch `address` (token, pool, vault or market). */
export function campaignsFor(rows: readonly MerklOpportunity[], address: string, now = Date.now()): Campaign[] {
  const a = address.toLowerCase();
  const touches = (o: MerklOpportunity) =>
    o.identifier?.toLowerCase().startsWith(a) ||
    o.explorerAddress?.toLowerCase() === a ||
    (o.tokens ?? []).some((t) => t.address?.toLowerCase() === a);
  return rows
    .filter(touches)
    .map((o) => {
      const endSec = Number(o.latestCampaignEnd ?? o.earliestCampaignEnd ?? NaN);
      const endsAt = Number.isFinite(endSec) && endSec > 0 ? new Date(endSec * 1000).toISOString() : null;
      return {
        protocol: o.protocol?.name ?? o.protocol?.id ?? null,
        name: o.name,
        type: o.type,
        action: o.action ?? null,
        tvlUsd: num(o.tvl) !== null ? Math.round(o.tvl!) : null,
        aprPct: num(o.apr) !== null ? +o.apr!.toFixed(2) : null,
        dailyRewardsUsd: num(o.dailyRewards) !== null ? Math.round(o.dailyRewards!) : null,
        endsAt,
        daysLeft: endsAt ? +((endSec * 1000 - now) / 86_400_000).toFixed(1) : null,
        identifier: o.identifier,
      };
    })
    .sort((x, y) => (y.tvlUsd ?? 0) - (x.tvlUsd ?? 0));
}

/** Pure: totals and the plain-language line for a set of campaigns. */
export function summarise(c: readonly Campaign[]) {
  const sum = (f: (x: Campaign) => number | null) => c.reduce((t, x) => t + (f(x) ?? 0), 0);
  const ends = c.map((x) => x.daysLeft).filter((d): d is number => d !== null && d >= 0);
  const soonestDays = ends.length ? Math.min(...ends) : null;
  const endingWithin7d = ends.filter((d) => d <= 7).length;
  const incentivizedTvlUsd = Math.round(sum((x) => x.tvlUsd));
  const dailyRewardsUsd = Math.round(sum((x) => x.dailyRewardsUsd));
  const read =
    c.length === 0
      ? "No live Merkl campaign on Base touches this address: its liquidity is not being paid for there."
      : `${c.length} live Merkl campaign${c.length === 1 ? "" : "s"} on Base pay about $${dailyRewardsUsd.toLocaleString("en-US")}/day across $${incentivizedTvlUsd.toLocaleString("en-US")} of TVL` +
        (soonestDays !== null ? `; the soonest ends in ${soonestDays} day${soonestDays === 1 ? "" : "s"}` : "") +
        ". Depth that rewards pay for can leave when they stop — size exits for after the end date.";
  return { liveCampaigns: c.length, incentivizedTvlUsd, dailyRewardsUsd, soonestEndDays: soonestDays, endingWithin7d, read };
}

/** A one-line note for a safety report, or null when nothing ends within `days`. */
export function endingSoonNote(c: readonly Campaign[], days = 7): string | null {
  const soon = c.filter((x) => x.daysLeft !== null && x.daysLeft >= 0 && x.daysLeft <= days);
  if (!soon.length) return null;
  const tvl = Math.round(soon.reduce((t, x) => t + (x.tvlUsd ?? 0), 0));
  const first = Math.min(...soon.map((x) => x.daysLeft!));
  return `Merkl rewards on $${tvl.toLocaleString("en-US")} of this token's Base liquidity/lending end within ${Math.ceil(first)} day${Math.ceil(first) === 1 ? "" : "s"} (${soon.length} campaign${soon.length === 1 ? "" : "s"}) — depth paid for by rewards can leave after that.`;
}

/** Live campaigns for an address; null when Merkl cannot be read. Never throws. */
export async function incentivesFor(address: string): Promise<Campaign[] | null> {
  // The safety suites run preTradeBundle without network; this note is informational.
  if (process.env.NODE_ENV === "test" && process.env.MERKL_IN_TESTS !== "1") return null;
  try {
    return campaignsFor(await merklBaseLive(), address);
  } catch {
    return null;
  }
}

export async function incentiveCheck(params: Record<string, string>) {
  const raw = (params.address || params.token || params.pool || "").trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(raw)) throw new Error("Provide address= (a Base token, pool, vault or lending market, 0x…).");
  let rows: MerklOpportunity[];
  try {
    rows = await merklBaseLive();
  } catch {
    throw new Error("Merkl's campaign API is unavailable — not charged, retry shortly.");
  }
  const campaigns = campaignsFor(rows, raw);
  return {
    address: raw,
    chain: "base",
    ...summarise(campaigns),
    campaigns: campaigns.slice(0, 25),
    source: "Merkl public API (api.merkl.xyz/v4/opportunities, status=LIVE, Base); TVL, APR and daily rewards as Merkl reports them.",
    note: "Scheduled rewards, not a forecast of what liquidity stays. Not financial advice.",
    checkedAt: new Date().toISOString(),
  };
}
