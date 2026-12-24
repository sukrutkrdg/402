import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { spreadBps, defaultMaxSpreadBps } from "@/lib/stable-swap";

describe("stable-swap spread on the worst fill", () => {
  it("same-currency: 100 USDC for a minimum 99.5 USDT is 50 bps under 1:1", () => {
    expect(spreadBps(100, 99.5, 1, 1)).toBe(50);
  });
  it("USD to EUR is judged against the euro rate, not 1:1", () => {
    // EUR/USD 1.07: 10 USDC is worth 9.3458 EURC; a minimum of 9.213 is ~142 bps under
    expect(spreadBps(10, 9.213043, 1, 1.07)).toBe(142);
    expect(Math.abs(spreadBps(10, 9.3458, 1, 1.07))).toBe(0);
  });
  it("a fill above fair is negative (you get more)", () => {
    expect(spreadBps(100, 100.2, 1, 1)).toBe(-20);
  });
  it("defaults: tighter for same-currency, looser across currencies", () => {
    expect(defaultMaxSpreadBps("USD", "USD")).toBe(100);
    expect(defaultMaxSpreadBps("USD", "EUR")).toBe(200);
  });
});
