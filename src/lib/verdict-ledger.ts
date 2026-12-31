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
 * - liquidity decides only when it was known and above zero at verdict time and is
 *   known later: a figure DexScreener does not report is not a drained pool;
 * - a horizon that was missed by too much is left unmeasured, never filled in late;
 * - our own wallets' calls are not recorded;
 * - tokens with no pair at verdict time cannot be measured and are counted apart.
 *
 * Best-effort, never throws: a missed write costs a row, never a paid call.
 */

import "server-only";
import * as kv from "./kv";
import { isRevokedKey, signVerdictProof, type VerdictProof } from "./response-signature";
import { signedCardUrl } from "./verdict-card";

export interface Snapshot {
  priceUsd: number;
  /** null = DexScreener lists the pair but reports no liquidity figure for it. */
  liquidityUsd: number | null;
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
  /** Origin of the verdict: a paid check, our daily sample (verdict-sample.ts) or the token scout. */
  source?: "paid" | "scout" | "sample";
  symbol?: string | null;
  reason?: string | null;
  /** Deepest pair at verdict time; null = no pair found. */
  t0: Snapshot | null;
  /** Cryptographic Ed25519 t0 timestamp proof verifiable via /.well-known/402-signing-key.json. */
  proof?: VerdictProof | null;
}

export interface Outcome {
  at: string;
  /** null = DexScreener answered with no pair for the token. */
  snap: Snapshot | null;
  /** 2 = a missing liquidity figure is stored as null. Older rows stored it as 0. */
  v?: 2;
}

export const HORIZONS = [1, 7, 30] as const;
export type Horizon = (typeof HORIZONS)[number];
/** Early 12-hour horizon specifically for surfacing fast Base rugs on the same day. */
export const EARLY_RUG_HORIZON_DAYS = 0.5;
export const EARLY_RUG_LABEL = "12h" as const;

const LIST = "verdicts:ledger";
const MAX = 5000;
const SUMMARY = "verdicts:summary";
/** Oldest age, in days, at which a measurement still counts for its horizon (the cron runs daily). */
const LATEST: Record<string, number> = { "12h": 2, "1d": 3, "7d": 10, "30d": 37 };
const outcomeKey = (id: string, h: number | string) => `verdict:outcome:${id}:${typeof h === "number" ? `${h}d` : h}`;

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
      const usd = p.liquidity?.usd;
      const liquidityUsd = typeof usd === "number" && Number.isFinite(usd) ? usd : null;
      if (!Number.isFinite(priceUsd) || priceUsd <= 0) continue;
      if (!best || (liquidityUsd ?? -1) > (best.liquidityUsd ?? -1)) best = { priceUsd, liquidityUsd };
    }
    return best;
  } catch {
    return undefined;
  }
}

export async function recordVerdict(e: Omit<VerdictEntry, "id" | "t0" | "proof">): Promise<void> {
  try {
    const t0 = await dexSnapshot(e.chain, e.address);
    const snap = t0 ?? null;
    const proof = signVerdictProof({
      chain: e.chain,
      address: e.address,
      verdict: e.verdict,
      at: e.at,
      priceUsd: snap?.priceUsd ?? null,
      liquidityUsd: snap?.liquidityUsd ?? null,
    });
    const entry: VerdictEntry = {
      ...e,
      id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      t0: snap,
      ...(proof ? { proof } : {}),
    };
    await kv.kvLPush(LIST, JSON.stringify(entry), MAX);
  } catch {
    /* best-effort */
  }
}

/** Every recorded verdict, or null when the store could not be read. */
export async function listVerdictsChecked(): Promise<VerdictEntry[] | null> {
  try {
    const raw = await kv.kvLRangeResult(LIST, 0, MAX - 1);
    if (!raw.ok) return null;
    return raw.value
      .map((r) => {
        try {
          return JSON.parse(r) as VerdictEntry;
        } catch {
          return null;
        }
      })
      .filter((r): r is VerdictEntry => r !== null && typeof r.address === "string");
  } catch {
    return null;
  }
}

/** Read a stored outcome. An old row's zero liquidity may mean "not reported", so it is read as unknown. */
export function parseOutcome(raw: string | null | undefined): Outcome | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as Outcome;
    if (o.v !== 2 && o.snap && o.snap.liquidityUsd === 0) o.snap.liquidityUsd = null;
    return o;
  } catch {
    return null;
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
  if (later.priceUsd <= t0.priceUsd * 0.2) return true;
  return !!t0.liquidityUsd && later.liquidityUsd !== null && later.liquidityUsd <= t0.liquidityUsd * 0.1;
}

export interface ClassStats {
  verdict: string;
  tokens: number;
  unmeasurable: number;
  horizons: Record<string, { measured: number; collapsed: number; medianPriceChangePct: number | null }>;
}

export interface CaughtRug {
  id: string;
  chain: string;
  address: string;
  symbol: string | null;
  source: "paid" | "scout" | "sample";
  verdictAt: string;
  reason: string | null;
  t0PriceUsd: number;
  t0LiquidityUsd: number | null;
  horizon: "12h" | "1d" | "7d" | "30d";
  priceChangePct: number;
  liquidityChangePct: number | null;
  ed25519Signed: boolean;
  proofUrl: string;
  cardUrl: string;
}

export interface LedgerSummary {
  updatedAt: string;
  since: string | null;
  entries: number;
  tokens: number;
  paidTokens?: number;
  scoutTokens?: number;
  sampleTokens?: number;
  classes: ClassStats[];
  caughtRugs?: CaughtRug[];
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
  const caughtRugs: CaughtRug[] = [];
  const catchWindows: Array<{ keySuffix: number | string; label: "12h" | "1d" | "7d" | "30d" }> = [
    { keySuffix: EARLY_RUG_LABEL, label: "12h" },
    { keySuffix: 1, label: "1d" },
    { keySuffix: 7, label: "7d" },
    { keySuffix: 30, label: "30d" },
  ];
  for (const e of tokens) {
    if (e.verdict !== "AVOID" || !e.t0) continue;
    for (const w of catchWindows) {
      const o = outcomes.get(outcomeKey(e.id, w.keySuffix));
      if (!o || !collapsed(e.t0, o.snap)) continue;
      const priceChangePct = o.snap ? +((o.snap.priceUsd / e.t0.priceUsd - 1) * 100).toFixed(1) : -100;
      const liquidityChangePct = !o.snap
        ? -100
        : e.t0.liquidityUsd && o.snap.liquidityUsd !== null
          ? +((o.snap.liquidityUsd / e.t0.liquidityUsd - 1) * 100).toFixed(1)
          : null;
      caughtRugs.push({
        id: e.id,
        chain: e.chain,
        address: e.address,
        symbol: e.symbol ?? null,
        source: e.source ?? "paid",
        verdictAt: e.at,
        reason: e.reason ?? null,
        t0PriceUsd: e.t0.priceUsd,
        t0LiquidityUsd: e.t0.liquidityUsd ? Math.round(e.t0.liquidityUsd) : null,
        horizon: w.label,
        priceChangePct,
        liquidityChangePct,
        ed25519Signed: Boolean(e.proof?.sig) && !isRevokedKey(e.proof?.pubkey),
        proofUrl: `/api/accuracy/proof?id=${encodeURIComponent(e.id)}`,
        cardUrl: signedCardUrl({
          v: "AVOID",
          addr: e.address,
          conf: e.confidence ?? "high",
          reason: e.reason ?? `Flagged AVOID before ${Math.abs(Math.round(priceChangePct))}% collapse`,
        }),
      });
      break;
    }
  }
  caughtRugs.sort((a, b) => b.verdictAt.localeCompare(a.verdictAt));

  const scoutCount = tokens.filter((t) => t.source === "scout").length;
  const sampleCount = tokens.filter((t) => t.source === "sample").length;
  const order = ["AVOID", "CAUTION", "SAFE", "UNKNOWN"];
  return {
    updatedAt: now.toISOString(),
    since: tokens[0]?.at ?? null,
    entries: entries.length,
    tokens: tokens.length,
    paidTokens: tokens.length - scoutCount - sampleCount,
    scoutTokens: scoutCount,
    sampleTokens: sampleCount,
    classes: [...classes.values()].sort((a, b) => order.indexOf(a.verdict) - order.indexOf(b.verdict)),
    caughtRugs: caughtRugs.slice(0, 15),
  };
}

/**
 * Measure every due (entry, horizon) once, then rebuild the public summary.
 * maxFetches bounds the DexScreener calls per run (rate limit ~300/min).
 * Throws when the store cannot be read: an outage must not publish an empty
 * record, or measure an old verdict again and overwrite what we found on time.
 */
export async function measureDue(now = new Date(), maxFetches = 200): Promise<{ measured: number; failed: number; summary: LedgerSummary }> {
  const all = await listVerdictsChecked();
  if (!all) throw new Error("verdict ledger unreadable");
  const entries = firstPerToken(all);
  const keys = entries.flatMap((e) => [
    ...(e.verdict === "AVOID" ? [outcomeKey(e.id, EARLY_RUG_LABEL)] : []),
    ...HORIZONS.map((h) => outcomeKey(e.id, h)),
  ]);
  const outcomes = new Map<string, Outcome>();
  for (let i = 0; i < keys.length; i += 500) {
    const chunk = keys.slice(i, i + 500);
    const vals = await kv.kvGetManyResult(chunk);
    if (!vals.ok) throw new Error("verdict outcomes unreadable");
    for (const [j, v] of vals.value.entries()) {
      const o = parseOutcome(v);
      if (!o) continue;
      if (o.v !== 2) {
        // Older rows were written with a 120-day expiry; keep them for good.
        o.v = 2;
        await kv.kvSet(chunk[j], JSON.stringify(o));
      }
      outcomes.set(chunk[j], o);
    }
  }
  let measured = 0;
  let failed = 0;
  let fetches = 0;
  for (const e of entries) {
    if (!e.t0) continue;
    const ageDays = (now.getTime() - new Date(e.at).getTime()) / 86_400_000;
    const checks: Array<{ minDays: number; maxDays: number; key: string }> = [
      ...(e.verdict === "AVOID" ? [{ minDays: EARLY_RUG_HORIZON_DAYS, maxDays: LATEST[EARLY_RUG_LABEL], key: outcomeKey(e.id, EARLY_RUG_LABEL) }] : []),
      ...HORIZONS.map((h) => ({ minDays: h, maxDays: LATEST[`${h}d`], key: outcomeKey(e.id, h) })),
    ];
    for (const c of checks) {
      if (ageDays < c.minDays || ageDays > c.maxDays || outcomes.has(c.key)) continue;
      if (fetches >= maxFetches) break;
      fetches++;
      const snap = await dexSnapshot(e.chain, e.address);
      if (snap === undefined) {
        failed++;
        continue;
      }
      const o: Outcome = { at: now.toISOString(), snap, v: 2 };
      await kv.kvSet(c.key, JSON.stringify(o));
      outcomes.set(c.key, o);
      measured++;
    }
  }
  const summary = { ...summarize(entries, outcomes, now), entries: all.length };
  await kv.kvSet(SUMMARY, JSON.stringify(summary));
  return { measured, failed, summary };
}

export async function readSummary(): Promise<LedgerSummary | null> {
  try {
    const v = await kv.kvGet(SUMMARY);
    return v ? (JSON.parse(v) as LedgerSummary) : null;
  } catch {
    return null;
  }
}

export const __test = { outcomeKey };
