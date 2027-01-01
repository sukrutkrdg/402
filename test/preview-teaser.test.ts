import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { toTeaser } from "@/lib/preview";
import { CAPTURED_EXAMPLES } from "@/lib/output-examples";

/**
 * After the daily free call, a preview used to carry the verdict itself, which
 * gave the whole token-verdict answer away on every input. Owner's decision
 * (2026-12-23): the preview withholds the decision and keeps the counts.
 */
describe("toTeaser", () => {
  const full = {
    address: "0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed",
    verdict: "CAUTION",
    confidence: "high",
    headline: "Tradeable, but with real risks — size down and stay exit-ready.",
    reasons: ["a", "b", "c"],
    recommendedMaxSizeUsd: 3170,
    detail: { decision: "HOLD" },
  };

  it("withholds verdict, confidence, headline and max size", () => {
    const t = toTeaser(full);
    for (const k of ["verdict", "confidence", "headline", "recommendedMaxSizeUsd", "decision"]) expect(t).not.toHaveProperty(k);
    expect(t.verdictLocked).toBe(true);
  });

  it("keeps the address and how many reasons there are", () => {
    const t = toTeaser(full);
    expect(t.address).toBe(full.address);
    expect(t.reasonsCount).toBe(3);
  });

  it("also strips a cached preview written before the rule", () => {
    const old = { address: full.address, verdict: "SAFE", reasonsCount: 0 };
    const t = toTeaser(old);
    expect(t).not.toHaveProperty("verdict");
    expect(t.reasonsCount).toBe(0);
  });

  it("leaves non-verdict services' previews as they were", () => {
    const t = toTeaser({ symbol: "ABC", score: 42, level: "MEDIUM", flags: [1] });
    expect(t).toEqual({ symbol: "ABC", score: 42, level: "MEDIUM", flagsCount: 1 });
  });

  it("never leaks the verdict through card or cardUrl (audit 2026-12-23)", () => {
    const t = toTeaser({
      ...full,
      card: "0x4ed4…efed → CAUTION (high confidence). a",
      cardUrl: "https://402.com.tr/brand/verdict?v=CAUTION&addr=0x4ed4&sig=x",
    });
    expect(t).not.toHaveProperty("card");
    expect(t).not.toHaveProperty("cardUrl");
    expect(JSON.stringify(t)).not.toMatch(/SAFE|CAUTION|AVOID|UNKNOWN/);
  });

  it("withholds the decision under every name it has in a real answer", () => {
    const WORDS = /^(GO|HOLD|STOP|SAFE|CAUTION|AVOID|UNKNOWN|REVIEW|ALLOW|DENY|BLOCK|PASS|FAIL|ACCEPT|REJECT)$/i;
    let decisions = 0;
    for (const [id, answer] of Object.entries(CAPTURED_EXAMPLES)) {
      const t = toTeaser(answer);
      if (!t.verdictLocked) continue;
      decisions++;
      const left = Object.entries(t).filter(([, v]) => typeof v === "string" && WORDS.test(v));
      expect(left, id).toEqual([]);
    }
    expect(decisions).toBeGreaterThan(50);
    expect(toTeaser(CAPTURED_EXAMPLES["sol-pre-trade-gate"])).not.toHaveProperty("gate");
  });
});
