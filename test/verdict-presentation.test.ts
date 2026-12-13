import { describe, expect, it } from "vitest";
import { verdictPresentation } from "@/components/ui/verdict";

describe("verdict presentation", () => {
  it("keeps the API's actual verdict value", () => {
    expect(verdictPresentation({ verdict: "SAFE" })).toMatchObject({ label: "SAFE", tone: "safe" });
    expect(verdictPresentation({ verdict: "CAUTION" })).toMatchObject({ label: "CAUTION", tone: "caution" });
    expect(verdictPresentation({ verdict: "AVOID" })).toMatchObject({ label: "AVOID", tone: "danger" });
    expect(verdictPresentation({ decision: "STOP" })).toMatchObject({ label: "STOP", tone: "danger" });
    expect(verdictPresentation({ verdict: "UNKNOWN" })).toMatchObject({ label: "UNKNOWN", tone: "unknown" });
  });

  it("uses the structured field from each service shape", () => {
    expect(verdictPresentation({ gate: "HOLD" })).toMatchObject({ label: "HOLD", tone: "caution" });
    expect(verdictPresentation({ receipt: { decision: "GO" } })).toMatchObject({ label: "GO", tone: "safe" });
    expect(verdictPresentation({ canSell: false })).toMatchObject({ label: "CANNOT SELL", tone: "danger" });
    expect(verdictPresentation({ canSell: true })).toMatchObject({ label: "SELLABLE", tone: "safe" });
  });

  it("never shows a degraded or unmatched result as safe", () => {
    expect(verdictPresentation({ verdict: "SAFE", degraded: true })).toMatchObject({ label: "UNKNOWN", tone: "unknown" });
    expect(verdictPresentation({ verdict: "FUTURE_VALUE" })).toMatchObject({ label: "UNKNOWN", tone: "unknown" });
    expect(verdictPresentation({})).toMatchObject({ label: "UNKNOWN", tone: "unknown" });
  });
});