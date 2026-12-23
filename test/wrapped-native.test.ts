import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { wrappedNativeAddress } from "@/lib/safe-swap";
import { EVM_CHAINS } from "@/lib/evm-chains";

// Audit 2026-12-23: the market check priced the native coin as majors.WETH,
// which is bridged ETH on Polygon/Sonic/Berachain and missing on BSC/Avalanche.
describe("wrappedNativeAddress", () => {
  const by = (k: string) => EVM_CHAINS.find((c) => c.key === k)!;

  it("uses the chain's own wrapped native coin", () => {
    expect(wrappedNativeAddress(by("polygon"))).toBe(by("polygon").majors.WPOL.address);
    expect(wrappedNativeAddress(by("sonic"))).toBe(by("sonic").majors.WS.address);
    expect(wrappedNativeAddress(by("berachain"))).toBe(by("berachain").majors.WBERA.address);
    expect(wrappedNativeAddress(by("bsc"))).toBe(by("bsc").majors.WBNB.address);
    expect(wrappedNativeAddress(by("avalanche"))).toBe(by("avalanche").majors.WAVAX.address);
    expect(wrappedNativeAddress(by("ethereum"))).toBe(by("ethereum").majors.WETH.address);
  });

  it("resolves an address on every listed EVM chain", () => {
    for (const c of EVM_CHAINS) expect(wrappedNativeAddress(c), c.key).toMatch(/^0x[0-9a-fA-F]{40}$/);
  });
});
