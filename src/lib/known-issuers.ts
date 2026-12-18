/**
 * Known issuers: canonical Base contracts of large, independently listed tokens
 * whose owner powers come from how the issuer runs them (a bridge that mints and
 * burns, an upgradeable proxy behind governance), not from a launch-day trap.
 *
 * Why it exists: GoPlus reads owner_change_balance and hidden_owner on the
 * canonical Base AAVE and VIRTUAL. Those are critical powers, so owner-powers
 * answered owner_controlled_danger, token-verdict said AVOID and safe-swap
 * refused the real tokens. Measured 2026-12-18 on the live API.
 *
 * What it changes is narrow:
 *   - The address must match exactly. A copycat with the same name and symbol
 *     is a different address and keeps the strict reading.
 *   - Only the powers listed for that address are reported as context. A power
 *     that appears later and is not listed (pausable transfers, a raisable tax,
 *     a blacklist) still stops the trade.
 *   - pre-trade-gate must have come back clean on the same call (sellable, no
 *     sell tax, a route). Its caller enforces that.
 *
 * Each entry is checked against an independent listing before it is added:
 * the CoinGecko coin's Base platform address, and name() / symbol() read from
 * the contract on Base. Add a token only the same way.
 */

export interface KnownIssuer {
  symbol: string;
  issuer: string;
  /** Critical owner powers GoPlus reports for this contract that are the issuer's own. */
  expectedPowers: readonly string[];
  /** How the address was confirmed. */
  basis: string;
}

const KNOWN_ISSUERS: Record<string, KnownIssuer> = {
  "0x63706e401c06ac8513145b7687a14804d17f814b": {
    symbol: "AAVE",
    issuer: "Aave (bridged AAVE on Base)",
    expectedPowers: ["owner_change_balance", "hidden_owner"],
    basis: "CoinGecko aave Base platform address; name() Aave Token, symbol() AAVE (checked 2026-12-18)",
  },
  "0x0b3e328455c4059eeb9e3f84b5543f74e24e7e1b": {
    symbol: "VIRTUAL",
    issuer: "Virtuals Protocol",
    expectedPowers: ["owner_change_balance", "hidden_owner"],
    basis: "CoinGecko virtual-protocol Base platform address; name() Virtual Protocol, symbol() VIRTUAL (checked 2026-12-18)",
  },
};

export function knownIssuer(address: string): KnownIssuer | null {
  return KNOWN_ISSUERS[address.trim().toLowerCase()] ?? null;
}

/** Risk flags (token-risk names) that a known issuer's listed powers explain. */
const POWER_TO_RISK_FLAG: Record<string, string> = { hidden_owner: "hidden_owner" };

/**
 * The token-risk flags to report as context instead of scoring, for this exact
 * address. Empty for every other token. Only flags present and listed move.
 */
export function issuerContextRiskFlags(address: string, flags: readonly string[]): string[] {
  const issuer = knownIssuer(address);
  if (!issuer) return [];
  return issuer.expectedPowers.map((p) => POWER_TO_RISK_FLAG[p]).filter((f): f is string => !!f && flags.includes(f));
}
