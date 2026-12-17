import { describe, it, expect } from "vitest";
import { quoteDecision } from "@/lib/stock-quote-check";

describe("stock-quote-check decision", () => {
  it("OK within 1% while the market is open", () => {
    expect(quoteDecision(53, false).decision).toBe("OK");
    expect(quoteDecision(-100, false).decision).toBe("OK");
  });
  it("CAUTION between 1% and 3%, STOP beyond", () => {
    expect(quoteDecision(150, false).decision).toBe("CAUTION");
    expect(quoteDecision(301, false).decision).toBe("STOP");
    expect(quoteDecision(90000, false).decision).toBe("STOP"); // the absurd-quote case
  });
  it("a far-below price is not OK either", () => {
    expect(quoteDecision(-450, false).decision).toBe("STOP");
  });
  it("wider bands while the reference is frozen", () => {
    expect(quoteDecision(180, true).decision).toBe("OK");
    expect(quoteDecision(450, true).decision).toBe("CAUTION");
    expect(quoteDecision(501, true).decision).toBe("STOP");
  });
});
