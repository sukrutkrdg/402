/**
 * Which services a fleet child's bound swap policy applies to.
 *
 * A child token whose owner set a swap policy may trade only through the
 * safe-swap services, which merge the owner's rules into the call; the unguarded
 * swap services are refused for it. Every safe-swap must be on this list: one
 * that is missing runs without the owner's rules (no maxTradeUsd, allowlist or
 * minVerdict). The table-built EVM chains are added from evm-chains.ts so a new
 * chain cannot be forgotten here.
 */
import { EVM_CHAINS } from "./evm-chains";

/** Safe-swaps that enforce a bound policy (applySwapPolicy merges it into their params). */
export const POLICY_SAFE_SWAPS: ReadonlySet<string> = new Set([
  "safe-swap",
  "sol-safe-swap",
  "arb-safe-swap",
  ...EVM_CHAINS.map((c) => `${c.prefix}-safe-swap`),
]);

/** Swap services a policy-bound child is refused (they do not enforce the policy). */
/** near-swap (a deposit address) and bridge-route (a ready-to-send tx) move funds too, so a bound child is refused them. */
export const POLICY_REFUSED_SWAPS: ReadonlySet<string> = new Set(["base-swap", "base-swap-validity", "stock-safe-swap", "pre-trade-bundle", "near-swap", "bridge-route"]);

/** True when the call must read the child's swap policy first. pre-trade-bundle counts only when it quotes a swap (taker set). */
export function isPolicySwapService(id: string, hasTaker: boolean): boolean {
  if (id === "pre-trade-bundle") return hasTaker;
  return POLICY_SAFE_SWAPS.has(id) || POLICY_REFUSED_SWAPS.has(id);
}

export const POLICY_SAFE_SWAP_PATHS = () => [...POLICY_SAFE_SWAPS].map((id) => `/api/x402/${id}`).join(", ");
