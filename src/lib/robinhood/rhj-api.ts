/**
 * Robinhood's official, keyless Stock Token API (docs.robinhood.com/chain/stock-token-apis,
 * 60 rps, data cached 15 s upstream):
 *  - /rhj/assets: the canonical list (symbol, ISIN, chain-4663 address, multiplier, status);
 *  - /rhj/prices/{symbol}: the underlying's bid/ask, the token's bid/ask and a trading-halt flag.
 * A second authenticity signal next to the bytecode match, and a true peg (on-chain DEX price vs
 * the issuer's own token quote). Every read returns null on failure: the caller degrades to its
 * older source, it never guesses.
 */
import "server-only";

const API = "https://api.robinhood.com/rhj";

export interface RhjAsset {
  symbol: string;
  name: string;
  address: string; // lowercased chain-4663 address
  isin: string | null;
  multiplier: number | null;
  pendingMultiplier: number | null;
  active: boolean;
}

export interface RhjQuote {
  symbol: string;
  bid: number;
  ask: number;
  mid: number;
  tokenBid: number | null;
  tokenAsk: number | null;
  tokenMid: number | null;
  halted: boolean;
  generatedAt: string | null;
}

const num = (v: unknown): number | null => {
  const n = typeof v === "string" || typeof v === "number" ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};

interface RawAsset {
  tokenSymbol?: string;
  tokenName?: string;
  deployments?: { contractAddress?: string; chainId?: number }[];
  currentMultiplier?: string;
  pendingMultiplier?: string;
  status?: string;
  isin?: string;
}

/** Pure: parse /rhj/assets. Exported for tests. */
export function parseAssets(raw: { assets?: RawAsset[] }): RhjAsset[] {
  const out: RhjAsset[] = [];
  for (const a of raw.assets ?? []) {
    const dep = (a.deployments ?? []).find((d) => d.chainId === 4663 && /^0x[0-9a-fA-F]{40}$/.test(d.contractAddress ?? ""));
    if (!dep || !a.tokenSymbol) continue;
    out.push({
      symbol: a.tokenSymbol,
      name: (a.tokenName ?? a.tokenSymbol).replace(/\s*•\s*Robinhood Token$/, ""),
      address: dep.contractAddress!.toLowerCase(),
      isin: a.isin || null,
      multiplier: num(a.currentMultiplier),
      pendingMultiplier: num(a.pendingMultiplier),
      active: a.status === "ASSET_STATUS_ACTIVE",
    });
  }
  return out;
}

/** Pure: parse /rhj/prices/{symbol}. Exported for tests. */
export function parseQuote(raw: { quotes?: Record<string, unknown>[] }): RhjQuote | null {
  const q = raw.quotes?.[0];
  if (!q) return null;
  const bid = num(q.bid);
  const ask = num(q.ask);
  if (bid === null || ask === null) return null;
  const tokenBid = num(q.tokenBid);
  const tokenAsk = num(q.tokenAsk);
  return {
    symbol: String(q.tokenSymbol ?? ""),
    bid,
    ask,
    mid: (bid + ask) / 2,
    tokenBid,
    tokenAsk,
    tokenMid: tokenBid !== null && tokenAsk !== null ? (tokenBid + tokenAsk) / 2 : null,
    halted: q.isTradingHalt === true,
    generatedAt: typeof q.generatedAt === "string" ? q.generatedAt : null,
  };
}

async function getJson(path: string, timeoutMs: number): Promise<unknown | null> {
  try {
    const r = await fetch(`${API}${path}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

let assetsCache: { at: number; list: RhjAsset[] } | null = null;

/** The canonical asset list, cached 1 h per instance. */
export async function rhjAssets(): Promise<RhjAsset[] | null> {
  if (assetsCache && Date.now() - assetsCache.at < 3_600_000) return assetsCache.list;
  const raw = (await getJson("/assets", 8000)) as { assets?: RawAsset[] } | null;
  if (!raw) return assetsCache?.list ?? null;
  const list = parseAssets(raw);
  if (list.length) assetsCache = { at: Date.now(), list };
  return list.length ? list : null;
}

/** The official listing for a chain-4663 address, or null (not listed, or the API is down: see `listReadable`). */
export async function rhjAssetByAddress(address: string): Promise<{ listReadable: boolean; asset: RhjAsset | null }> {
  const list = await rhjAssets();
  if (!list) return { listReadable: false, asset: null };
  return { listReadable: true, asset: list.find((a) => a.address === address.toLowerCase()) ?? null };
}

/** The issuer's live quote for a symbol (15 s upstream cache). */
export async function rhjQuote(symbol: string): Promise<RhjQuote | null> {
  if (!/^[A-Za-z0-9.\-]{1,12}$/.test(symbol)) return null;
  const raw = (await getJson(`/prices/${encodeURIComponent(symbol.toUpperCase())}`, 6000)) as { quotes?: Record<string, unknown>[] } | null;
  return raw ? parseQuote(raw) : null;
}
