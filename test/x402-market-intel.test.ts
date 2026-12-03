import { describe, it, expect, vi, afterEach } from "vitest";
import { x402MarketIntel } from "@/lib/x402-market-intel";

afterEach(() => vi.restoreAllMocks());

describe("x402-market-intel", () => {
  it("asks the index for at most 20 results (its maximum; 200 is refused with a 400)", async () => {
    const spy = vi.spyOn(global, "fetch").mockResolvedValue({ ok: true, json: async () => ({ resources: [] }) } as Response);
    await x402MarketIntel({ query: "token safety" });
    expect(String(spy.mock.calls[0][0])).toMatch(/[?&]limit=20(&|$)/);
  });

  it("refuses, not charged, when the index cannot be read — unknown is not an answer", async () => {
    vi.spyOn(global, "fetch").mockResolvedValue({ ok: false, status: 400, json: async () => ({}) } as Response);
    await expect(x402MarketIntel({ query: "token safety" })).rejects.toThrow(/not charged/);
  });

  it("snapshot mode sweeps every capability query and dedupes resources across them", async () => {
    const resource = {
      resource: "https://x.test/a",
      description: "d",
      accepts: [{ amount: "20000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", network: "eip155:8453", payTo: "0xabc" }],
      quality: { l30DaysTotalCalls: 5, l30DaysUniquePayers: 3 },
    };
    const spy = vi.spyOn(global, "fetch").mockResolvedValue({ ok: true, json: async () => ({ resources: [resource] }) } as Response);
    const r = (await x402MarketIntel({ snapshot: "1" })) as { mode: string; servicesSeen: number; queriesRun: number; demand30d: { totalCalls: number } };
    expect(spy.mock.calls.length).toBeGreaterThanOrEqual(10); // one read per swept capability
    expect(r.mode).toBe("snapshot");
    expect(r.servicesSeen).toBe(1); // same resource returned for every query → counted once
    expect(r.queriesRun).toBe(spy.mock.calls.length);
    expect(r.demand30d.totalCalls).toBe(5);
  });

  it("snapshot refuses (not charged) when every capability query fails", async () => {
    vi.spyOn(global, "fetch").mockResolvedValue({ ok: false, status: 500, json: async () => ({}) } as Response);
    await expect(x402MarketIntel({ snapshot: "1" })).rejects.toThrow(/not charged/);
  });
});
