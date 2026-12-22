import { describe, it, expect } from "vitest";
import { presetAmount, gasReserve } from "@/lib/amount-presets";

describe("amount presets", () => {
  it("picks shares of a token balance, never above it", () => {
    expect(presetAmount(10_000_000n, 0n, 100, 6)).toBe("10");
    expect(presetAmount(10_000_000n, 0n, 50, 6)).toBe("5");
    expect(presetAmount(10_000_001n, 0n, 25, 6)).toBe("2.5"); // 2.50000025 rounded down to 6 dp
    expect(presetAmount(3n, 0n, 25, 6)).toBeNull();
  });
  it("rounds 18-decimal amounts down to 8 decimals", () => {
    const v = presetAmount(123456789123456789n, 0n, 100, 18)!;
    expect(v).toBe("0.12345678");
  });
  it("keeps the gas reserve back for the native coin", () => {
    const r = gasReserve(true, "ETH", 8453, 18);
    expect(presetAmount(10n ** 15n, r, 100, 18)).toBe("0.0005"); // 0.001 − 0.0005
    expect(presetAmount(r, r, 100, 18)).toBeNull();
    expect(gasReserve(true, "ETH", 1, 18)).toBe(3n * 10n ** 15n);
    expect(gasReserve(false, "USDC", 8453, 6)).toBe(0n);
  });
});
