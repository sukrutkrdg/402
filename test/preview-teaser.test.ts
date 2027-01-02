import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { toTeaser } from "@/lib/preview";
import { CAPTURED_EXAMPLES } from "@/lib/output-examples";
import { staticOutputExample, staticOutputExampleIds } from "@/lib/discovery-examples";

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

  const SELL = ["canSell", "sellable", "honeypot", "cannotSellAll", "riskLevel", "priceImpactPct"];

  it("withholds the answer of every sellability service (2027-01-02)", () => {
    const ids = staticOutputExampleIds().filter((id) => id.endsWith("sellability"));
    expect(ids).toEqual(expect.arrayContaining(["sellability", "sol-sellability", "arb-sellability"]));
    for (const id of ids) {
      const t = toTeaser(staticOutputExample(id));
      for (const k of SELL) expect(t, id).not.toHaveProperty(k);
      expect(t.verdictLocked, id).toBe(true);
      // Something is left to see: which token, and its tax where we know it.
      expect(t.address ?? t.mint, id).toBeTruthy();
    }
  });

  it("gives the same preview for a token that can be sold and one that cannot", () => {
    const sol = (sellable: boolean) => ({ mint: "So1", chain: "solana", sellable, honeypot: !sellable, priceImpactPct: sellable ? 0.4 : null, headline: "x" });
    expect(toTeaser(sol(true))).toEqual(toTeaser(sol(false)));
    const base = (canSell: boolean | null) => ({ address: "0xabc", canSell, riskLevel: canSell ? "low" : "high", honeypot: !canSell, cannotSellAll: !canSell, sellTaxPct: 0, verdict: "x" });
    expect(toTeaser(base(true))).toEqual(toTeaser(base(false)));
    expect(toTeaser(base(null))).toEqual(toTeaser(base(true)));
  });

  it("strips a sellability preview cached before the rule, and a second pass changes nothing", () => {
    const t = toTeaser({ address: "0xabc", canSell: false, riskLevel: "high", honeypot: true, sellTaxPct: 100, reasonsCount: 2, verdictLocked: true });
    expect(t).toEqual({ address: "0xabc", sellTaxPct: 100, reasonsCount: 2, verdictLocked: true });
    expect(toTeaser(t)).toEqual(t);
  });

  it("leaves riskLevel and priceImpactPct to the services that do not sell a sell check", () => {
    expect(toTeaser({ address: "0xabc", riskLevel: "high", priceImpactPct: 1.2 })).toEqual({ address: "0xabc", riskLevel: "high", priceImpactPct: 1.2 });
  });

  const EXPLANATIONS = ["reason", "guidance", "detail"];

  it("withholds the text that explains a hidden decision", () => {
    const ids = staticOutputExampleIds();
    expect(ids).toEqual(expect.arrayContaining(["safe-swap", "sol-safe-swap", "stablecoin-accept-check", "counterparty-check"]));
    let checked = 0;
    for (const id of ids) {
      const answer = staticOutputExample(id) as Record<string, unknown>;
      const t = toTeaser(answer);
      if (!t.verdictLocked) continue;
      for (const k of EXPLANATIONS) {
        if (typeof answer[k] !== "string") continue;
        checked++;
        expect(t, `${id}: ${k}`).not.toHaveProperty(k);
      }
    }
    expect(checked).toBeGreaterThanOrEqual(20);
  });

  it("gives the same swap preview whichever decision was made", () => {
    const base = { chain: "base", sell: "USDC", buy: "ETH", amount: "10", reasons: ["a"] };
    expect(toTeaser({ ...base, decision: "GO", reason: "every check passed" })).toEqual(
      toTeaser({ ...base, decision: "STOP", reason: "token check failed" }),
    );
  });

  it("strips explanations from previews cached before this rule, and keeps other previews unchanged", () => {
    const old = { chain: "base", reason: "every check passed", guidance: "Do not send money.", detail: "No event found.", verdictLocked: true };
    const t = toTeaser(old);
    expect(t).toEqual({ chain: "base", verdictLocked: true });
    expect(toTeaser(t)).toEqual(t);
    expect(toTeaser({ valid: false, reason: null, guidance: "text", detail: "x" })).toEqual({ valid: false, reason: null, guidance: "text", detail: "x" });
    expect(toTeaser({ decision: "GO", detail: ["a", "b"] })).toEqual({ detailCount: 2, verdictLocked: true });
  });
});
