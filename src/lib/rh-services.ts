/**
 * Robinhood Chain (chain 4663) services — the token-safety angle for tokenized
 * stocks: not "is it a rug" (Robinhood issues them) but "is this the REAL
 * Robinhood AAPL, or a token wearing the ticker?" Authenticity by on-chain
 * bytecode match against the official Stock Token. Isolated; nothing in the other
 * chain paths imports this. Billing: an unreadable chain → UNKNOWN, not charged.
 * Not advice.
 */
import "server-only";
import { getAddress } from "viem";
import { readRhStock, rhMarket } from "./robinhood/stock-reads";
import { realStockPrice } from "./stock-quote";
import { rhjAssetByAddress, rhjQuote, type RhjQuote } from "./robinhood/rhj-api";

/**
 * The reference for the peg: Robinhood's own token quote (issuer bid/ask, multiplier-adjusted),
 * else the underlying's official mid, else the equity's last market price. Pure; exported for tests.
 */
export function pegReference(q: RhjQuote | null, marketPrice: number | null): { price: number; source: string } | null {
  if (q?.tokenMid) return { price: q.tokenMid, source: "robinhood_token_quote" };
  if (q?.mid) return { price: q.mid, source: "robinhood_underlying_quote" };
  if (marketPrice !== null) return { price: marketPrice, source: "market_last_price" };
  return null;
}

const haltWarning = (q: RhjQuote | null) =>
  q?.halted ? ["TRADING_HALT: Robinhood reports a trading halt on the underlying; on-chain prices can drift and mint/redeem may pause. Do not trade on this price."] : [];

const now = () => new Date().toISOString();

function addrOf(params: Record<string, string>): string {
  const raw = (params.address || params.token || "").trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(raw)) throw new Error("Provide a valid 0x… Robinhood Chain token address (address=)");
  return getAddress(raw);
}

/** rh-stock-price — the on-chain tradeable price, liquidity and 24h volume for a Robinhood stock token. */
export async function rhStockPrice(params: Record<string, string>) {
  const address = addrOf(params);
  const m = await rhMarket(address);
  if (!m || m.priceUsd === null) {
    return { address, chain: "robinhood" as const, priceUsd: null, note: "No DEX price on Robinhood Chain this call — not charged.", receipt: { refundable: true }, checkedAt: now() };
  }
  const depth = (m.liquidityUsd ?? 0) >= 100000 ? "deep" : (m.liquidityUsd ?? 0) >= 10000 ? "moderate" : "thin";
  return {
    address,
    chain: "robinhood" as const,
    priceUsd: m.priceUsd,
    liquidityUsd: m.liquidityUsd,
    volume24hUsd: m.volume24hUsd,
    depth,
    headline: `$${m.priceUsd} on-chain — ${depth} liquidity ($${Math.round(m.liquidityUsd ?? 0).toLocaleString()}), $${Math.round(m.volume24hUsd ?? 0).toLocaleString()} 24h volume.`,
    note: "On-chain DEX price of the tokenized stock — compare to the real equity to spot a de-peg. Not advice.",
    receipt: { refundable: false },
    checkedAt: now(),
  };
}

/** rh-stock-peg — does the tokenized stock still track the real equity, or has it de-pegged? */
export async function rhStockPeg(params: Record<string, string>) {
  const address = addrOf(params);
  const [s, m] = await Promise.all([readRhStock(address), rhMarket(address)]);
  const ticker = s?.symbol ?? null;
  if (!s || !ticker) {
    return { address, chain: "robinhood" as const, verdict: "UNKNOWN", pegPct: null, note: "Could not read the stock ticker on-chain — not charged.", receipt: { refundable: true }, checkedAt: now() };
  }
  const q = await rhjQuote(ticker);
  const ref = pegReference(q, q ? null : await realStockPrice(ticker));
  const real = ref?.price ?? null;
  if (!m || m.priceUsd === null || real === null) {
    return { address, chain: "robinhood" as const, ticker, verdict: "UNKNOWN", pegPct: null, note: "On-chain or real price unavailable this call — not charged.", receipt: { refundable: true }, checkedAt: now() };
  }
  const pegPct = ((m.priceUsd - real) / real) * 100;
  const abs = Math.abs(pegPct);
  const verdict = abs < 2 ? "IN_PEG" : pegPct > 0 ? "PREMIUM" : "DISCOUNT";
  return {
    address,
    chain: "robinhood" as const,
    ticker,
    verdict,
    verified: s.verified,
    onchainPriceUsd: m.priceUsd,
    realPriceUsd: +real.toFixed(4),
    referenceSource: ref!.source,
    tradingHalt: q?.halted ?? null,
    warnings: haltWarning(q),
    pegPct: +pegPct.toFixed(2),
    headline: (q?.halted ? "TRADING HALT. " : "") + (
      verdict === "IN_PEG"
        ? `${ticker} tracking its real price — on-chain $${m.priceUsd} vs real $${real} (${pegPct >= 0 ? "+" : ""}${pegPct.toFixed(2)}%).`
        : `${ticker} trading at a ${abs.toFixed(2)}% ${verdict === "PREMIUM" ? "PREMIUM over" : "DISCOUNT to"} its real price — on-chain ${m.priceUsd} vs real ${real.toFixed(2)}.`),
    note: "On-chain DEX price vs Robinhood's own token quote (issuer bid/ask, multiplier-adjusted; else the underlying's quote, else the last market price). A wide gap = premium/discount (thin pools, after-hours, or stale). Not advice.",
    receipt: { refundable: false },
    checkedAt: now(),
  };
}

/** rh-stock-bundle — the whole Robinhood-stock read in one call: authenticity + price + peg + liquidity. */
export async function rhStockBundle(params: Record<string, string>) {
  const address = addrOf(params);
  const [s, m] = await Promise.all([readRhStock(address), rhMarket(address)]);
  if (!s) {
    return { address, chain: "robinhood" as const, verdict: "UNKNOWN", note: "Could not read Robinhood Chain this call — not charged.", receipt: { refundable: true }, checkedAt: now() };
  }
  const ticker = s.symbol ?? null;
  const [q, listing] = await Promise.all([ticker ? rhjQuote(ticker) : Promise.resolve(null), rhjAssetByAddress(address)]);
  const ref = ticker ? pegReference(q, q ? null : await realStockPrice(ticker)) : null;
  const real = ref?.price ?? null;
  const pegPct = m?.priceUsd != null && real != null ? ((m.priceUsd - real) / real) * 100 : null;
  const pegVerdict = pegPct == null ? "UNKNOWN" : Math.abs(pegPct) < 2 ? "IN_PEG" : pegPct > 0 ? "PREMIUM" : "DISCOUNT";
  return {
    address,
    chain: "robinhood" as const,
    ticker,
    name: s.name,
    authentic: s.verified || listing.asset !== null,
    officialListing: listing.listReadable ? (listing.asset ? { listed: true, isin: listing.asset.isin, multiplier: listing.asset.multiplier, pendingMultiplier: listing.asset.pendingMultiplier } : { listed: false }) : null,
    onchainPriceUsd: m?.priceUsd ?? null,
    realPriceUsd: real !== null ? +real.toFixed(4) : null,
    referenceSource: ref?.source ?? null,
    tradingHalt: q?.halted ?? null,
    warnings: haltWarning(q),
    pegPct: pegPct != null ? +pegPct.toFixed(2) : null,
    pegVerdict,
    liquidityUsd: m?.liquidityUsd ?? null,
    volume24hUsd: m?.volume24hUsd ?? null,
    supply: s.supply,
    headline: `${q?.halted ? "TRADING HALT · " : ""}${ticker ?? "?"}: ${s.verified || listing.asset ? "AUTHENTIC" : "UNVERIFIED"}${pegPct != null ? ` · ${pegVerdict} (${pegPct >= 0 ? "+" : ""}${pegPct.toFixed(2)}%)` : ""}${m?.priceUsd != null ? ` · $${m.priceUsd} on-chain` : ""}.`,
    note: "Authenticity (official issuance?), on-chain vs real price (peg), and liquidity — in one call. Not advice.",
    receipt: { refundable: false },
    checkedAt: now(),
  };
}

/** rh-stock-verify — authentic Robinhood tokenized stock, or an impersonator? */
export async function rhStockVerify(params: Record<string, string>) {
  const raw = (params.address || params.token || "").trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(raw)) throw new Error("Provide a valid 0x… Robinhood Chain token address (address=)");
  const address = getAddress(raw);

  const [s, listing] = await Promise.all([readRhStock(address), rhjAssetByAddress(address)]);
  if (!s) {
    return {
      address,
      chain: "robinhood" as const,
      verdict: "UNKNOWN" as const,
      verified: null,
      headline: "Could not read Robinhood Chain this call — treat as UNVERIFIED. Re-check before trading.",
      detail: {},
      receipt: { refundable: true }, // not charged
      checkedAt: now(),
    };
  }

  // Two signals: the bytecode match and Robinhood's own asset list. Either one is the issuer's word.
  const authentic = s.verified || listing.asset !== null;
  const verdict = authentic ? "AUTHENTIC" : "UNVERIFIED";
  const headline = authentic
    ? `✅ Authentic Robinhood tokenized stock${s.symbol ? ` (${s.symbol})` : ""} — ${[s.verified ? "bytecode matches the official issuance" : "", listing.asset ? "listed in Robinhood's official Stock Token API" : ""].filter(Boolean).join("; ")}.`
    : s.isContract
      ? "⚠️ NOT an official Robinhood stock token — the bytecode does NOT match Robinhood's issuance. Could be an impersonator wearing the ticker."
      : "⚠️ No contract at this address on Robinhood Chain — not a token.";
  return {
    address,
    chain: "robinhood" as const,
    verdict,
    verified: authentic,
    signals: { bytecodeMatch: s.verified, officialList: listing.listReadable ? listing.asset !== null : null },
    officialListing: listing.asset ? { isin: listing.asset.isin, multiplier: listing.asset.multiplier, pendingMultiplier: listing.asset.pendingMultiplier, active: listing.asset.active } : null,
    headline,
    detail: {
      ticker: s.symbol,
      name: s.name,
      decimals: s.decimals,
      supply: s.supply,
      isContract: s.isContract,
    },
    receipt: { refundable: false },
    checkedAt: now(),
  };
}
