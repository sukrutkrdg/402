/**
 * Verdict track record: did the verdicts we sold turn out right?
 *
 * Every paid token-verdict is recorded with the token's price and liquidity at
 * the moment we answered (DexScreener, deepest pair). A daily cron measures the
 * same token again 1, 7 and 30 days later. /accuracy publishes the result per
 * verdict class: how many AVOID tokens collapsed, and how many SAFE ones did.
 *
 * Why this exists: anyone can copy a scanner, nobody can copy a track record
 * that started earlier. It only grows with time, so it starts now.
 *
 * Counting rules (kept simple and stated on the page):
 * - one entry per token (chain + address): its FIRST recorded verdict counts;
 * - "collapsed" = price down at least 80%, or liquidity down at least 90%, or
 *   no trading pair left at all, measured against the snapshot at verdict time;
 * - tokens with no pair at verdict time cannot be measured and are counted apart.
 *
 * Best-effort, never throws: a missed write costs a row, never a paid call.
 */

import "server-only";
import { kvGet, kvGetMany, kvLPush, kvLRange, kvSet } from "./kv";

export interface Snapshot {
  priceUsd: number;
  liquidityUsd: number;
}

export interface VerdictEntry {
  id: string;
  at: string;
  service: string;
  /** DexScreener chain slug: base, solana, arbitrum… */
  chain: string;
  address: string;
  verdict: string;
  confidence?: string;
  /** Deepest pair at verdict time; null = no pair found. */
  t0: Snapshot | null;
}

export interface Outcome {
  at: string;
  /** null = DexScreener answered with no pair for the token. */
  snap: Snapshot | null;
}

export const HORIZONS = [1, 7, 30] as const;
export type Horizon = (typeof HORIZONS)[number];

const LIST = "verdicts:ledger";
const MAX = 5000;
const SUMMARY = "verdicts:summary";
const OUTCOME_TTL = 60 * 60 * 24 * 120;
const outcomeKey = (id: string, h: number) => `verdict:outcome:${id}:${h}d`;

/** Service id prefix → DexScreener chain slug. Unknown prefixes are not recorded. */
const PREFIX_CHAIN: Record<string, string> = {
  token: "base", // token-verdict (the Base hero)
  sol: "solana",
  arb: "arbitrum",
  eth: "ethereum",
  op: "optimism",
  bsc: "bsc",
  polygon: "polygon",
  avax: "avalanche",
  linea: "linea",
  unichain: "unichain",
  sonic: "sonic",
  scroll: "scroll",
  bera: "berachain",
  world: "worldchain",
};

export function isVerdictService(serviceId: string): boolean {
  return serviceId === "token-verdict" || serviceId.endsWith("-token-verdict");
}

export function chainForService(serviceId: string): string | null {
  if (!isVerdictService(serviceId)) return null;
  return PREFIX_CHAIN[serviceId.split("-")[0]] ?? null;
}

/** Pull the token and verdict out of a paid verdict response body. */
export function verdictFromBody(body: unknown): { address: string; verdict: string; confidence?: string } | null {
  if (!body || typeof body !== "object") return null;
  const data = (body as { data?: Record<string, unknown> }).data;
  if (!data || typeof data !== "object") return null;
  const verdict = typeof data.verdict === "string" ? data.verdict : null;
  const address = [data.address, data.mint, data.token].find((v): v is string => typeof v === "string" && v.length > 20);
  if (!verdict || !address) return null;
  return { address, verdict, confidence: typeof data.confidence === "string" ? data.confidence : undefined };
}

interface DexPair {
  baseToken?: { address?: string };
  priceUsd?: string;
  liquidity?: { usd?: number };
}

/**
 * Deepest pair where the token is the base token. undefined = the lookup
 * failed (network / HTTP), null = DexScreener answered and has no pair.
 */
export async function dexSnapshot(chain: string, address: string): Promise<Snapshot | null | undefined> {
  try {
    const r = await fetch(`https://api.dexscreener.com/tokens/v1/${chain}/${address}`, { signal: AbortSignal.timeout(6000) });
    if (!r.ok) return undefined;
    const pairs = (await r.json()) as DexPair[];
    if (!Array.isArray(pairs)) return undefined;
    const same = (a?: string) => (chain === "solana" ? a === address : a?.toLowerCase() === address.toLowerCase());
    let best: Snapshot | null = null;
    for (const p of pairs) {
      if (!same(p.baseToken?.address)) continue;
      const priceUsd = Number(p.priceUsd);
      const liquidityUsd = Number(p.liquidity?.usd ?? 0);
      if (!Number.isFinite(priceUsd) || priceUsd <= 0) continue;
      if (!best || liquidityUsd > best.liquidityUsd) best = { priceUsd, liquidityUsd };
    }
    return best;
  } catch {
    return undefined;
  }
}

export async function recordVerdict(e: Omit<VerdictEntry, "id" | "t0">): Promise<void> {
  try {
    const t0 = await dexSnapshot(e.chain, e.address);
    const entry: VerdictEntry = { ...e, id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, t0: t0 ?? null };
    await kvLPush(LIST, JSON.stringify(entry), MAX);
  } catch {
    /* best-effort */
  }
}

export async function listVerdicts(): Promise<VerdictEntry[]> {
  try {
    const raw = await kvLRange(LIST, 0, MAX - 1);
    return raw
      .map((r) => {
        try {
          return JSON.parse(r) as VerdictEntry;
        } catch {
          return null;
        }
      })
      .filter((r): r is VerdictEntry => r !== null && typeof r.address === "string");
  } catch {
    return [];
  }
}

/** First verdict per token, oldest first. */
export function firstPerToken(entries: VerdictEntry[]): VerdictEntry[] {
  const byToken = new Map<string, VerdictEntry>();
  for (const e of [...entries].sort((a, b) => a.at.localeCompare(b.at))) {
    const k = `${e.chain}:${e.chain === "solana" ? e.address : e.address.toLowerCase()}`;
    if (!byToken.has(k)) byToken.set(k, e);
  }
  return [...byToken.values()];
}

export function collapsed(t0: Snapshot, later: Snapshot | null): boolean {
  if (!later) return true;
  return later.priceUsd <= t0.priceUsd * 0.2 || later.liquidityUsd <= t0.liquidityUsd * 0.1;
}

export interface ClassStats {
  verdict: string;
  tokens: number;
  unmeasurable: number;
  horizons: Record<string, { measured: number; collapsed: number; medianPriceChangePct: number | null }>;
}

export interface LedgerSummary {
  updatedAt: string;
  since: string | null;
  entries: number;
  tokens: number;
  classes: ClassStats[];
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function summarize(entries: VerdictEntry[], outcomes: Map<string, Outcome>, now = new Date()): LedgerSummary {
  const tokens = firstPerToken(entries);
  const classes = new Map<string, ClassStats>();
  for (const e of tokens) {
    const c =
      classes.get(e.verdict) ??
      ({ verdict: e.verdict, tokens: 0, unmeasurable: 0, horizons: {} } as ClassStats);
    classes.set(e.verdict, c);
    c.tokens++;
    if (!e.t0) {
      c.unmeasurable++;
      continue;
    }
    for (const h of HORIZONS) {
      const slot = (c.horizons[`${h}d`] ??= { measured: 0, collapsed: 0, medianPriceChangePct: null });
      const o = outcomes.get(outcomeKey(e.id, h));
      if (!o) continue;
      slot.measured++;
      if (collapsed(e.t0, o.snap)) slot.collapsed++;
    }
  }
  // Median price change per class and horizon (gone = -100%).
  for (const c of classes.values()) {
    for (const h of HORIZONS) {
      const changes: number[] = [];
      for (const e of tokens) {
        if (e.verdict !== c.verdict || !e.t0) continue;
        const o = outcomes.get(outcomeKey(e.id, h));
        if (!o) continue;
        changes.push(o.snap ? (o.snap.priceUsd / e.t0.priceUsd - 1) * 100 : -100);
      }
      const slot = c.horizons[`${h}d`];
      if (slot) slot.medianPriceChangePct = median(changes);
    }
  }
  const order = ["AVOID", "CAUTION", "SAFE", "UNKNOWN"];
  return {
    updatedAt: now.toISOString(),
    since: tokens[0]?.at ?? null,
    entries: entries.length,
    tokens: tokens.length,
    classes: [...classes.values()].sort((a, b) => order.indexOf(a.verdict) - order.indexOf(b.verdict)),
  };
}

/**
 * Measure every due (entry, horizon) once, then rebuild the public summary.
 * maxFetches bounds the DexScreener calls per run (rate limit ~300/min).
 */
export async function measureDue(now = new Date(), maxFetches = 200): Promise<{ measured: number; failed: number; summary: LedgerSummary }> {
  const entries = firstPerToken(await listVerdicts());
  const keys = entries.flatMap((e) => HORIZONS.map((h) => outcomeKey(e.id, h)));
  const outcomes = new Map<string, Outcome>();
  for (let i = 0; i < keys.length; i += 500) {
    const chunk = keys.slice(i, i + 500);
    const vals = await kvGetMany(chunk);
    vals.forEach((v, j) => {
      if (!v) return;
      try {
        outcomes.set(chunk[j], JSON.parse(v) as Outcome);
      } catch {
        /* skip */
      }
    });
  }
  let measured = 0;
  let failed = 0;
  let fetches = 0;
  for (const e of entries) {
    if (!e.t0) continue;
    const ageDays = (now.getTime() - new Date(e.at).getTime()) / 86_400_000;
    for (const h of HORIZONS) {
      const k = outcomeKey(e.id, h);
      if (ageDays < h || outcomes.has(k)) continue;
      if (fetches >= maxFetches) break;
      fetches++;
      const snap = await dexSnapshot(e.chain, e.address);
      if (snap === undefined) {
        failed++;
        continue;
      }
      const o: Outcome = { at: now.toISOString(), snap };
      await kvSet(k, JSON.stringify(o), OUTCOME_TTL);
      outcomes.set(k, o);
      measured++;
    }
  }
  const summary = summarize(entries, outcomes, now);
  await kvSet(SUMMARY, JSON.stringify(summary));
  return { measured, failed, summary };
}

export async function readSummary(): Promise<LedgerSummary | null> {
  try {
    const v = await kvGet(SUMMARY);
    return v ? (JSON.parse(v) as LedgerSummary) : null;
  } catch {
    return null;
  }
}

export const __test = { outcomeKey };
