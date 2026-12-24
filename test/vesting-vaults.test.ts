import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";

vi.mock("server-only", () => ({}));

import { releasableShare, BASESTONK_VESTING_FACTORY } from "@/lib/vesting-vaults";

// 2026-12-23: dump-risk counted BaseStonk dev-buy vesting vaults as an "unknown
// contract" that could sell everything (34.43% of BZPX supply, fully locked).
describe("vesting vaults in dump-risk", () => {
  it("a fully locked vault has nothing sellable now", () => {
    expect(releasableShare(0n, 1000n)).toBe(0);
  });

  it("only the releasable part counts", () => {
    expect(releasableShare(230n, 1000n)).toBe(0.23);
  });

  it("an odd read never makes a vault look more locked than it is", () => {
    expect(releasableShare(2000n, 1000n)).toBe(1);
    expect(releasableShare(5n, 0n)).toBe(1);
  });

  it("uses BaseStonk's published LaunchVestingFactory", () => {
    expect(BASESTONK_VESTING_FACTORY).toBe("0xAAC771d8Cf973131d93a8fAA163E9210289ABfA2");
  });

  it("dump-risk applies the vault share before picking the top holder, and a failed read keeps it dumpable", () => {
    const src = readFileSync("src/lib/dump-risk.ts", "utf8");
    expect(src).toContain("findVestingVault(");
    expect(src).toMatch(/findVestingVault\([^;]*\)\.catch\(\(\) => null\)/);
    expect(src.indexOf("const vesting = await vestingP")).toBeLessThan(src.indexOf("const dumpableAll ="));
  });
});
