import { describe, it, expect } from "vitest";
import { classifyPayer, isLookalike } from "@/lib/address-poisoning";

const OURS = "0xcdf2676525ce4c0716d19fcfd43066ee1489c365";
const FAKE = "0xcdf2bd98faf2e43c7f370ce837c244b42390c365";
const REAL = "0x54e10000000000000000000000000000000af4e0";

describe("address poisoning", () => {
  it("flags the 2026-12-25 look-alike of our payer", () => {
    expect(isLookalike(FAKE, OURS)).toBe(true);
    expect(isLookalike(OURS, OURS)).toBe(false);
    expect(classifyPayer(FAKE, 71n, [OURS])).toEqual({ spoof: true, reason: "lookalike", imitates: OURS });
  });

  it("flags dust from an unknown wallet", () => {
    expect(classifyPayer(REAL, 999n, [OURS])).toEqual({ spoof: true, reason: "dust" });
  });

  it("keeps a real paid call", () => {
    expect(classifyPayer(REAL, 30000n, [OURS])).toEqual({ spoof: false });
    expect(classifyPayer(REAL, 1000n, [OURS]).spoof).toBe(false);
  });
});
