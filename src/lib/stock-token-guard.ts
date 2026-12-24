/**
 * Tokenized stocks only go through stock-safe-swap, which runs the eligibility
 * checks (not a US person, not from the US or a sanctioned jurisdiction), the
 * reference-price band and the corporate-action freeze. The plain swaps
 * (safe-swap, base-swap, rh-safe-swap and the other chains) must refuse them,
 * or those checks could be skipped by passing the stock's contract address.
 *
 * Base: Coinbase's tokenized-stock roster (live API, seed fallback).
 * Robinhood Chain: Robinhood's official Stock Token list, and the official
 * Stock Token bytecode when the list can't be read. If neither can be read the
 * token is refused (fail closed), since we can't tell it is not a stock.
 */
import { findStock } from "./tokenized-stocks";
import { rhjAssetByAddress } from "./robinhood/rhj-api";
import { readRhStock } from "./robinhood/stock-reads";

const ADDR = /^0x[0-9a-fA-F]{40}$/;

/** Why this token can't be swapped here, or null when it isn't a tokenized stock. */
export async function stockTokenRefusal(chainKey: string, token: string): Promise<string | null> {
  const t = (token || "").trim();
  if (!ADDR.test(t)) return null; // symbols resolve to the chain's majors, never stocks
  if (chainKey === "base") {
    const s = await findStock(t);
    return s
      ? `${s.sym} (${s.ticker}) is a tokenized stock: use stock-safe-swap, which checks eligibility (non-US persons only, not from sanctioned jurisdictions), the reference price and corporate actions — not charged`
      : null;
  }
  if (chainKey === "robinhood") {
    const listing = await rhjAssetByAddress(t);
    if (listing.asset) return `${listing.asset.symbol} is a Robinhood Stock Token: stock tokens are not routed here (eligibility rules apply) — not charged`;
    const code = await readRhStock(t);
    if (code?.verified) return `${code.symbol ?? "This token"} is a Robinhood Stock Token (official bytecode): stock tokens are not routed here — not charged`;
    if (!listing.listReadable && code === null) return "Could not confirm this token is not a Robinhood Stock Token right now (stock tokens are not routed here) — not charged, retry shortly";
    return null;
  }
  return null;
}

/** Throws (not charged) when either side of the swap is a tokenized stock. */
export async function assertNoStockToken(chainKey: string, sell: string, buy: string): Promise<void> {
  for (const t of [sell, buy]) {
    const why = await stockTokenRefusal(chainKey, t);
    if (why) throw new Error(why);
  }
}
