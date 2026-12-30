import { beforeEach, describe, expect, it, vi } from "vitest";
import { errorStatus } from "@/lib/health";
import { applyReportFloor } from "@/lib/report-floor";

const m = vi.hoisted(() => ({ risk: vi.fn(), holders: vi.fn(), price: vi.fn(), sanctions: vi.fn(), exit: vi.fn(), create: vi.fn() }));
vi.mock("@/lib/onchain", () => ({ tokenRisk: m.risk }));
vi.mock("@/lib/holders", () => ({ holderDistribution: m.holders }));
vi.mock("@/lib/onchain-extra", () => ({ tokenPrice: m.price, txDecode: vi.fn() }));
vi.mock("@/lib/compliance", () => ({ sanctionsCheck: m.sanctions }));
vi.mock("@/lib/liquidity", () => ({ exitLiquidity: m.exit }));
vi.mock("@anthropic-ai/sdk", () => ({ default: class { messages = { create: m.create }; } }));

import { aiDeepDueDiligence, aiTokenReport } from "@/lib/ai-report";

const address = "0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed";
const answer = (over = {}) => ({
  stop_reason: "end_turn",
  content: [{ type: "text", text: JSON.stringify({ verdict: "favorable", safetyScore: 90, confidence: "high", summary: "s", factors: [], risks: [], positives: [], ...over }) }],
});

beforeEach(() => {
  vi.stubEnv("ANTHROPIC_API_KEY", "test");
  for (const f of Object.values(m)) f.mockReset();
  m.risk.mockResolvedValue({ isContract: true, securityChecked: true, riskLevel: "low", flags: [] });
  m.holders.mockResolvedValue({ holderCount: 5 });
  m.price.mockResolvedValue({ priceUsd: "1" });
  m.sanctions.mockResolvedValue({ sanctioned: false });
  m.exit.mockResolvedValue({ canExit: true });
  m.create.mockResolvedValue(answer());
});

describe("deep-dd", () => {
  it("leaves a clean report alone", async () => {
    m.create.mockResolvedValue(answer({ tradeability: { canBuy: true, canSell: true, note: "ok" }, recommendation: "fine" }));
    const r = await aiDeepDueDiligence({ address });
    expect(r).toMatchObject({ verdict: "favorable", safetyScore: 90, recommendation: "fine", degraded: false, tradeability: { canSell: true } });
  });
  it("says a honeypot cannot be sold, whatever the model wrote", async () => {
    m.risk.mockResolvedValue({ isContract: true, securityChecked: true, riskLevel: "high", flags: ["honeypot"] });
    m.create.mockResolvedValue(answer({ tradeability: { canBuy: true, canSell: true, note: "ok" }, recommendation: "buy" }));
    const r = await aiDeepDueDiligence({ address });
    expect(r).toMatchObject({ verdict: "avoid", safetyScore: 10, recommendation: "Do not trade this token.", tradeability: { canBuy: true, canSell: false } });
  });
});

describe.each([["ai-token-report", aiTokenReport], ["deep-dd", aiDeepDueDiligence]] as const)("%s", (_id, report) => {
  it("returns the model's report unchanged when every source answered", async () => {
    const r = await report({ address });
    expect(r).toMatchObject({ verdict: "favorable", safetyScore: 90, confidence: "high", degraded: false });
    expect(r).not.toHaveProperty("limitedBy");
    expect(r).not.toHaveProperty("unavailableSources");
  });

  it("names a failed read to the model and to the buyer", async () => {
    m.sanctions.mockRejectedValue(new Error("down"));
    const r = await report({ address });
    expect(r).toMatchObject({ verdict: "neutral", confidence: "medium", degraded: true, unavailableSources: ["sanctions"] });
    expect(m.create.mock.calls[0][0].messages[0].content).toContain('"unavailable":["sanctions"]');
  });

  it.each([
    ["the security feed is down", () => m.risk.mockResolvedValue({ isContract: true, securityChecked: false, riskLevel: "unknown", flags: [] })],
    ["the risk read fails", () => m.risk.mockRejectedValue(new Error("rpc"))],
  ])("sells nothing when %s", async (_n, arrange) => {
    arrange();
    const e = await report({ address }).catch((x: Error) => x);
    expect(e).toBeInstanceOf(Error);
    expect(errorStatus((e as Error).message)).toBe(502); // >= 400: never settled
    expect(m.create).not.toHaveBeenCalled();
  });

  it("refuses a wallet address as the caller's input", async () => {
    m.risk.mockResolvedValue({ isContract: false, riskLevel: "high", flags: ["not_a_contract"] });
    const e = await report({ address }).catch((x: Error) => x);
    expect(errorStatus((e as Error).message)).toBe(400);
    expect(m.create).not.toHaveBeenCalled();
  });

  it("never lets the model call a honeypot safe", async () => {
    m.risk.mockResolvedValue({ isContract: true, securityChecked: true, riskLevel: "high", flags: ["honeypot"] });
    const r = await report({ address });
    expect(r).toMatchObject({ verdict: "avoid", safetyScore: 10 });
    expect((r as { limitedBy: string[] }).limitedBy[0]).toMatch(/honeypot/);
  });
});

describe("applyReportFloor", () => {
  it("never makes a report more favourable", () => {
    const r = applyReportFloor({ verdict: "avoid", safetyScore: 2, confidence: "low" }, { flags: ["honeypot"], riskLevel: "high" });
    expect(r).toEqual({ verdict: "avoid", safetyScore: 2, confidence: "low" });
  });
  it("caps a high measured risk and a sanctioned address", () => {
    expect(applyReportFloor({ verdict: "neutral", safetyScore: 60 }, { riskLevel: "high" })).toMatchObject({ verdict: "high_caution", safetyScore: 30 });
    expect(applyReportFloor({ verdict: "favorable", safetyScore: 95 }, { sanctioned: true })).toMatchObject({ verdict: "avoid", safetyScore: 10 });
  });
  it("keeps the score inside 0-100 and an unknown verdict careful", () => {
    expect(applyReportFloor({ verdict: "great", safetyScore: 400 }, {})).toMatchObject({ verdict: "caution", safetyScore: 100 });
  });
});
