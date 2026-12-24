import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { refusalView } from "@/lib/preview";

describe("a refusal never carries the paid answer (audit 2026-12-24)", () => {
  const refusal = {
    verdict: "UNKNOWN",
    confidence: "low",
    reasons: ["holders unreadable", "owner powers unreadable"],
    card: "0xabc… → UNKNOWN",
    cardUrl: "/brand/verdict?v=UNKNOWN",
    observedRisks: ["mint function present"],
    receipt: { refundable: true, missing: ["holders"], confidenceBasis: "partial read, not billed" },
  };
  it("keeps the receipt (what could not be read) and drops the decision and detail", () => {
    const v = refusalView(refusal);
    expect(v.receipt).toEqual(refusal.receipt);
    for (const k of ["verdict", "confidence", "card", "cardUrl", "reasons", "observedRisks"]) expect(v).not.toHaveProperty(k);
    expect(v.reasonsCount).toBe(2);
    expect(v.withheld).toMatch(/billed call/);
  });
});

describe("pre-trade-bundle bills a STOP even on a partial read", () => {
  it("refundable is tied to a non-STOP decision", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../src/lib/pre-trade-bundle.ts", import.meta.url), "utf8");
    expect(src).toMatch(/const refundable = degraded && decision !== "STOP";/);
    expect(src).toMatch(/degraded: refundable,/);
  });
});

describe("shop-window samples drop who/what was looked up", () => {
  it("uses the teaser and strips addresses", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../src/lib/sample-cache.ts", import.meta.url), "utf8");
    expect(src).toMatch(/headline\(sanitize\(toTeaser\(data\)\)\)/);
    expect(src).toMatch(/IDENTITY\.test\(v\)/);
  });
});
