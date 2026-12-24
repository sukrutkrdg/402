/**
 * Stablecoin peg monitor — are the dollars (and euros) an agent is holding still worth their peg?
 *
 * An agent parked in stables treats them as $1.00 and prices everything off that. A depeg breaks
 * that silently: balanceOf does not change, only what it is worth does. This reads the live DEX
 * price of each major stablecoin on Base and Solana (the price the agent can actually exit at on
 * that chain, from the deepest pool) and reports the deviation from its peg.
 *
 * EURC is scored against the euro (ECB reference via frankfurter.app), not the dollar: scoring it
 * against $1.00 would be wrong by the EUR/USD rate.
 *
 * A price we could not read is "unknown", never 1.0 — a feed outage must not read as a healthy
 * peg, which is the one false-negative this exists to avoid.
 */

import "server-only";

export type PegChain = "base" | "solana";

/** Major stablecoins by chain. Base addresses: symbol()/decimals() read on-chain 2026-12-24;
 *  Solana mints: the issuers' canonical mints, priced on DexScreener the same day. */
export const STABLES: Array<{ symbol: string; name: string; chain: PegChain; address: string; peg: "USD" | "EUR" }> = [
  { symbol: "USDC", name: "USD Coin", chain: "base", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", peg: "USD" },
  { symbol: "USDT", name: "Tether USD", chain: "base", address: "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2", peg: "USD" },
  { symbol: "DAI", name: "Dai", chain: "base", address: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb", peg: "USD" },
  { symbol: "USDbC", name: "USD Base Coin", chain: "base", address: "0xd9aAEc86B65D86f6A7B5B1b0c42FFA531710b6CA", peg: "USD" },
  { symbol: "USDS", name: "Sky Dollar", chain: "base", address: "0x820C137fa70C8691f0e44Dc420a5e53c168921Dc", peg: "USD" },
  { symbol: "USDe", name: "Ethena USDe (synthetic)", chain: "base", address: "0x5d3a1Ff2b6BAb83b63cd9AD0787074081a52ef34", peg: "USD" },
  { symbol: "EURC", name: "Euro Coin", chain: "base", address: "0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42", peg: "EUR" },
  { symbol: "USDC", name: "USD Coin", chain: "solana", address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", peg: "USD" },
  { symbol: "USDT", name: "Tether USD", chain: "solana", address: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", peg: "USD" },
  { symbol: "PYUSD", name: "PayPal USD", chain: "solana", address: "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", peg: "USD" },
  { symbol: "USDG", name: "Global Dollar (Paxos)", chain: "solana", address: "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH", peg: "USD" },
];

/** Back-compat: the Base USD-pegged set. */
export const USD_STABLES = STABLES.filter((s) => s.chain === "base" && s.peg === "USD");

/** Deviation thresholds in basis points from the peg. */
const WATCH_BPS = 50; // 0.5%
const DEPEG_BPS = 200; // 2%

export interface PegRow {
  symbol: string;
  name: string;
  chain: PegChain;
  peg: "USD" | "EUR";
  address: string;
  /** The peg in USD: 1 for dollars, the ECB EUR/USD rate for EURC. */
  pegUsd: number | null;
  /** Live DEX price, or null when the feed could not be read. NEVER 1.0 as a stand-in. */
  priceUsd: number | null;
  /** Signed deviation from the peg in basis points (negative = under peg). null when unread. */
  deviationBps: number | null;
  liquidityUsd: number | null;
  status: "healthy" | "watch" | "depeg" | "unknown";
}

export function classify(priceUsd: number | null, pegUsd: number | null = 1): { deviationBps: number | null; status: PegRow["status"] } {
  if (priceUsd === null || !Number.isFinite(priceUsd) || priceUsd <= 0) return { deviationBps: null, status: "unknown" };
  if (pegUsd === null || !Number.isFinite(pegUsd) || pegUsd <= 0) return { deviationBps: null, status: "unknown" };
  const deviationBps = Math.round((priceUsd / pegUsd - 1) * 10_000);
  const abs = Math.abs(deviationBps);
  const status = abs >= DEPEG_BPS ? "depeg" : abs >= WATCH_BPS ? "watch" : "healthy";
  return { deviationBps, status };
}

interface DexPair { baseToken?: { address?: string }; priceUsd?: string; liquidity?: { usd?: number } }

/** Pure: the deepest pool's price for each token where it is the BASE token. Exported for tests. */
export function bestPrices(pairs: DexPair[], chain: PegChain): Map<string, { priceUsd: number; liquidityUsd: number }> {
  const out = new Map<string, { priceUsd: number; liquidityUsd: number }>();
  for (const p of pairs) {
    const addr = p.baseToken?.address;
    const px = Number(p.priceUsd);
    const liq = p.liquidity?.usd ?? 0;
    if (!addr || !Number.isFinite(px) || px <= 0) continue;
    const key = chain === "base" ? addr.toLowerCase() : addr;
    const cur = out.get(key);
    if (!cur || liq > cur.liquidityUsd) out.set(key, { priceUsd: px, liquidityUsd: liq });
  }
  return out;
}

async function dexPrices(chain: PegChain, addresses: string[]): Promise<Map<string, { priceUsd: number; liquidityUsd: number }>> {
  try {
    const r = await fetch(`https://api.dexscreener.com/tokens/v1/${chain}/${addresses.join(",")}`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) return new Map();
    return bestPrices((await r.json()) as DexPair[], chain);
  } catch {
    return new Map(); // feed outage → unknown, never 1.0
  }
}

async function eurUsd(): Promise<number | null> {
  try {
    const r = await fetch("https://api.frankfurter.app/latest?from=EUR&to=USD", { signal: AbortSignal.timeout(6000) });
    const j = (await r.json()) as { rates?: { USD?: number } };
    return typeof j.rates?.USD === "number" && j.rates.USD > 0 ? j.rates.USD : null;
  } catch {
    return null;
  }
}

export async function stablecoinPeg(params: Record<string, string>) {
  // Optional filters: one symbol, one chain. Default: every coin on both chains.
  const only = (params.symbol || params.token || "").trim().toUpperCase();
  const chainQ = (params.chain || "").trim().toLowerCase();
  if (chainQ && chainQ !== "base" && chainQ !== "solana" && chainQ !== "all") throw new Error("chain is base, solana or all — not charged");
  const set = STABLES.filter((s) => (!only || s.symbol.toUpperCase() === only) && (!chainQ || chainQ === "all" || s.chain === chainQ));
  if (set.length === 0) {
    throw new Error(`Unknown stablecoin${chainQ ? ` on ${chainQ}` : ""}: ${only}. Covered: ${[...new Set(STABLES.map((s) => s.symbol))].join(", ")} — not charged.`);
  }

  const chains = [...new Set(set.map((s) => s.chain))];
  const [priced, eur] = await Promise.all([
    Promise.all(chains.map(async (c) => [c, await dexPrices(c, set.filter((s) => s.chain === c).map((s) => s.address))] as const)),
    set.some((s) => s.peg === "EUR") ? eurUsd() : Promise.resolve(null),
  ]);
  const byChain = new Map(priced);
  const rows: PegRow[] = set.map((s) => {
    const hit = byChain.get(s.chain)?.get(s.chain === "base" ? s.address.toLowerCase() : s.address) ?? null;
    const pegUsd = s.peg === "USD" ? 1 : eur;
    const priceUsd = hit?.priceUsd ?? null;
    const { deviationBps, status } = classify(priceUsd, pegUsd);
    return { symbol: s.symbol, name: s.name, chain: s.chain, peg: s.peg, address: s.address, pegUsd, priceUsd, deviationBps, liquidityUsd: hit?.liquidityUsd ?? null, status };
  });

  const rank = { healthy: 0, watch: 1, unknown: 2, depeg: 3 } as const;
  const worst = rows.reduce<PegRow["status"]>((w, r) => (rank[r.status] > rank[w] ? r.status : w), "healthy");
  const depegged = rows.filter((r) => r.status === "depeg");
  const unread = rows.filter((r) => r.status === "unknown");

  return {
    asOf: new Date().toISOString(),
    count: rows.length,
    rows,
    worst, // healthy | watch | unknown | depeg
    ...(unread.length ? { degraded: true, unreadable: unread.map((r) => `${r.symbol}@${r.chain}`) } : {}),
    finding:
      depegged.length > 0
        ? `${depegged.map((r) => `${r.symbol} on ${r.chain} is ${r.deviationBps! < 0 ? "under" : "over"} peg by ${Math.abs(r.deviationBps!) / 100}% ($${r.priceUsd})`).join("; ")} — reprice anything denominated in it before trading.`
        : unread.length === rows.length
          ? "No stablecoin price could be read this call (DEX feed) — peg status UNKNOWN, not healthy. Re-check."
          : `All ${rows.length - unread.length} readable stablecoins are within ${DEPEG_BPS / 100}% of their peg${unread.length ? ` (${unread.length} unread)` : ""}.`,
    thresholds: { watchBps: WATCH_BPS, depegBps: DEPEG_BPS },
    note: "Deepest-pool DEX price (DexScreener) vs the peg for major stablecoins on Base and Solana. EURC is scored against the euro (ECB reference rate). USDe is synthetic, not a fiat-backed payment stablecoin. A feed outage reads as 'unknown', never a healthy peg. Not financial advice.",
    checkedAt: new Date().toISOString(),
  };
}
