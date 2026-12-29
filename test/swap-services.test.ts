import { describe, it, expect } from "vitest";
import { EVM_CHAINS } from "@/lib/evm-chains";
import { isPolicySwapService, POLICY_SAFE_SWAPS, POLICY_REFUSED_SWAPS } from "@/lib/swap-services";
import { SERVICES } from "@/lib/catalog";

/**
 * A fleet child's bound swap policy is merged into every safe-swap call. A
 * safe-swap missing from POLICY_SAFE_SWAPS runs without the owner's rules — that
 * is how eth-/op-/bsc-/polygon-safe-swap shipped on 2026-12-22 before this list
 * was built from the chain table.
 */
describe("fleet swap-policy coverage", () => {
  it("covers every safe-swap in the catalog", () => {
    const safeSwaps = SERVICES.map((s) => s.id).filter((id) => /(^|-)safe-swap$/.test(id) && id !== "stock-safe-swap");
    for (const id of safeSwaps) expect(POLICY_SAFE_SWAPS.has(id), id).toBe(true);
  });

  it("covers every table-built EVM chain", () => {
    for (const c of EVM_CHAINS) expect(isPolicySwapService(`${c.prefix}-safe-swap`, false), c.key).toBe(true);
  });

  it("refuses the unguarded swaps, and counts pre-trade-bundle only when it quotes a swap", () => {
    for (const id of ["base-swap", "base-swap-validity", "stock-safe-swap", "stable-swap", "near-swap", "bridge-route"]) expect(POLICY_REFUSED_SWAPS.has(id)).toBe(true);
    expect(isPolicySwapService("pre-trade-bundle", false)).toBe(false);
    expect(isPolicySwapService("pre-trade-bundle", true)).toBe(true);
    expect(isPolicySwapService("token-verdict", false)).toBe(false);
  });

  it("classifies every service that builds a transaction for a taker", () => {
    // stable-swap was in neither list, so a bound child could trade through it without its owner's rules.
    const unclassified = SERVICES.filter((s) => s.params.some((p) => p.name === "taker") && !isPolicySwapService(s.id, true)).map((s) => s.id);
    expect(unclassified).toEqual([]);
  });

  it("names only services that exist", () => {
    const ids = new Set(SERVICES.map((s) => s.id));
    for (const id of [...POLICY_SAFE_SWAPS, ...POLICY_REFUSED_SWAPS]) expect(ids.has(id), id).toBe(true);
  });
});
