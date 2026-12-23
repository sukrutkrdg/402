import { describe, it, expect } from "vitest";
import { normaliseAmount } from "@/app/swap/amount";

describe("swap amount input", () => {
  it("reads one separator as the decimal point", () => {
    expect(normaliseAmount("1,5")).toBe("1.5");
    expect(normaliseAmount("1.5")).toBe("1.5");
    expect(normaliseAmount("12")).toBe("12");
  });
  it("reads the last of several separators as the decimal point", () => {
    expect(normaliseAmount("1,000.50")).toBe("1000.50");
    expect(normaliseAmount("1.000,50")).toBe("1000.50");
    expect(normaliseAmount("1,000,000")).toBe("1000000");
    expect(normaliseAmount("1.000.000")).toBe("1000000");
  });
  it("keeps a trailing separator while typing and drops other characters", () => {
    expect(normaliseAmount("1,000.")).toBe("1000.");
    expect(normaliseAmount("$ 2,5 USDC")).toBe("2.5");
  });
});
