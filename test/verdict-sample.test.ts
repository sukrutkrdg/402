import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({ mode: "normal", known: [] as unknown[] | null, verdict: vi.fn(), record: vi.fn() }));
vi.mock("@/lib/kv-budget", async (o) => ({ ...(await o<typeof import("@/lib/kv-budget")>()), kvMode: () => m.mode }));
vi.mock("@/lib/token-verdict", () => ({ tokenVerdict: m.verdict }));
vi.mock("@/lib/verdict-ledger", async (o) => ({ ...(await o<typeof import("@/lib/verdict-ledger")>()), listVerdictsChecked: async () => m.known, recordVerdict: m.record }));

import { sampleVerdicts } from "@/lib/verdict-sample";
import { summarize, type VerdictEntry } from "@/lib/verdict-ledger";
import { GET } from "@/app/api/cron/verdict-sample/route";

const addr = (n: number) => "0x" + n.toString(16).padStart(40, "0");
const pool = (n: number, usd = 50_000) => ({ attributes: { reserve_in_usd: String(usd) }, relationships: { base_token: { data: { id: `base_${addr(n)}` } } } });
const feeds = (fresh: object[], trending: object[]) =>
  vi.stubGlobal("fetch", async (u: string) => Response.json({ data: u.includes("trending") ? trending : u.endsWith("page=1") ? fresh : [] }));
const recorded = () => m.record.mock.calls.map((c) => parseInt(c[0].address, 16));

describe("daily verdict sample", () => {
  beforeEach(() => {
    m.mode = "normal";
    m.known = [];
    m.record.mockReset();
    m.verdict.mockReset().mockImplementation(async ({ address }) => ({ address, verdict: "CAUTION", confidence: "high", reasons: ["r"] }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("takes both feeds in their own order, liquid and unseen tokens only", async () => {
    m.known = [{ chain: "base", address: addr(2) }, { chain: "arbitrum", address: addr(3) }];
    feeds([pool(1), pool(2), pool(3), pool(4, 10), pool(1)], [pool(21), pool(1), pool(22)]);
    expect(await sampleVerdicts()).toMatchObject({ picked: 4, recorded: 4 });
    expect(recorded()).toEqual([1, 3, 21, 22]);
    expect(m.record.mock.calls[0][0]).toMatchObject({ source: "sample", service: "token-verdict", chain: "base", verdict: "CAUTION" });
  });

  it("stops at six per feed", async () => {
    feeds(Array.from({ length: 20 }, (_, i) => pool(100 + i)), Array.from({ length: 20 }, (_, i) => pool(200 + i)));
    expect((await sampleVerdicts()).recorded).toBe(12);
  });

  it("records every verdict but UNKNOWN, and one failure does not stop the rest", async () => {
    feeds([pool(1), pool(2), pool(3), pool(4), pool(5)], []);
    const say = ["SAFE", "UNKNOWN", null, "AVOID", "CAUTION"];
    m.verdict.mockImplementation(async ({ address }) => {
      const v = say.shift();
      if (!v) throw new Error("down");
      return { address, verdict: v, confidence: "high", reasons: [] };
    });
    expect(await sampleVerdicts()).toEqual({ picked: 5, recorded: 3, unknown: 1, failed: 1 });
    expect(m.record.mock.calls.map((c) => c[0].verdict)).toEqual(["SAFE", "AVOID", "CAUTION"]);
  });

  it("lets the next token take the place of an UNKNOWN", async () => {
    feeds(Array.from({ length: 20 }, (_, i) => pool(1 + i)), []);
    let n = 0;
    m.verdict.mockImplementation(async ({ address }) => ({ address, verdict: n++ < 4 ? "UNKNOWN" : "SAFE", confidence: "high", reasons: [] }));
    expect(await sampleVerdicts()).toMatchObject({ picked: 10, unknown: 4, recorded: 6 });
  });

  it("does nothing while database quota is short or the record cannot be read", async () => {
    feeds([pool(1)], []);
    m.mode = "shed";
    expect(await sampleVerdicts()).toMatchObject({ recorded: 0, skipped: expect.any(String) });
    m.mode = "normal";
    m.known = null;
    expect(await sampleVerdicts()).toMatchObject({ recorded: 0, skipped: expect.any(String) });
    expect(m.verdict).not.toHaveBeenCalled();
  });

  it("is counted apart from paid verdicts", () => {
    const e = (n: number, source?: "sample"): VerdictEntry => ({ id: `e${n}`, at: `2026-12-3${n}T00:00:00Z`, service: "token-verdict", chain: "base", address: addr(n), verdict: "SAFE", source, t0: { priceUsd: 1, liquidityUsd: 1 } });
    expect(summarize([e(0), e(1, "sample")], new Map())).toMatchObject({ tokens: 2, paidTokens: 1, sampleTokens: 1, scoutTokens: 0 });
  });

  it("needs the cron secret", async () => {
    vi.stubEnv("CRON_SECRET", "s");
    expect((await GET(new NextRequest("https://x/api/cron/verdict-sample"))).status).toBe(401);
    expect(m.verdict).not.toHaveBeenCalled();
  });
});
