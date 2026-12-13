import { describe, expect, it } from "vitest";
import { UNKNOWN_VERDICT_STATUS, verdictStatusFromData } from "@/lib/verdict-status";

describe("mini-app structured verdict badge", () => {
  it("maps structured terminal values to DANGER", () => {
    expect(verdictStatusFromData({ verdict: "AVOID" }).label).toBe("DANGER");
    expect(verdictStatusFromData({ decision: "STOP" }).label).toBe("DANGER");
    expect(verdictStatusFromData({ canSell: false }).label).toBe("DANGER");
  });

  it("maps verified safe values to PASSED", () => {
    expect(verdictStatusFromData({ verdict: "SAFE" }).label).toBe("PASSED");
    expect(verdictStatusFromData({ decision: "GO" }).label).toBe("PASSED");
  });

  it("keeps UNKNOWN and unmatched payloads grey, never green", () => {
    for (const data of [{ verdict: "UNKNOWN" }, { verdict: "NEW_FUTURE_VALUE" }, {}, null, undefined]) {
      const status = verdictStatusFromData(data as Record<string, unknown> | null | undefined);
      expect(status.label).toBe("UNKNOWN");
      expect(status.style).toContain("gray");
    }
    expect(UNKNOWN_VERDICT_STATUS.style).toContain("gray");
  });

  it("does not let degraded data claim PASSED but preserves terminal danger", () => {
    expect(verdictStatusFromData({ verdict: "SAFE", degraded: true }).label).toBe("UNKNOWN");
    expect(verdictStatusFromData({ verdict: "AVOID", degraded: true }).label).toBe("DANGER");
  });
});