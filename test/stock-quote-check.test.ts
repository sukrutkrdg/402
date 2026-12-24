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

import { corporateActionCheck } from "@/lib/stock-quote-check";

describe("corporate-action freeze (Base B20 guide: never settle against a frozen feed)", () => {
  const live = { referenceFrozen: false, referenceStale: false, reference: { ageHours: 1 }, pausedFeatures: [], pendingCorporateAction: null };
  it("a live reference passes", () => {
    expect(corporateActionCheck(live).ok).toBe(true);
  });
  it("issuer-paused features STOP (mint/redeem paused while the action is processed)", () => {
    const c = corporateActionCheck({ ...live, pausedFeatures: ["mint", "redeem"] });
    expect(c.ok).toBe(false);
    expect(c.detail).toMatch(/mint, redeem/);
  });
  it("a reference past its 24 h heartbeat in an open session STOPs", () => {
    expect(corporateActionCheck({ ...live, referenceStale: true, reference: { ageHours: 30 } }).ok).toBe(false);
  });
  it("an announced action with a reference stuck > 6 h of an open session STOPs", () => {
    const pending = { description: "Stock Split" };
    expect(corporateActionCheck({ ...live, pendingCorporateAction: pending, reference: { ageHours: 7 } }).ok).toBe(false);
    expect(corporateActionCheck({ ...live, pendingCorporateAction: pending, reference: { ageHours: 2 } }).ok).toBe(true);
  });
  it("the overnight/weekend market freeze alone is not a corporate-action freeze", () => {
    expect(corporateActionCheck({ ...live, referenceFrozen: true, reference: { ageHours: 60 }, pendingCorporateAction: { description: "Cash Dividend" } }).ok).toBe(true);
  });
});
