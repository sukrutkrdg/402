import { describe, it, expect, vi, beforeEach } from "vitest";
vi.mock("server-only", () => ({}));

// 2026-12-23: the free KV hit its 500K/month cap again. Open /swap tabs spent
// 2 commands per quote/status call on rate limits alone. Day caps are now
// counted locally and added to KV once per 10 requests.
const h = vi.hoisted(() => ({ pipeline: vi.fn(), total: 0 }));
vi.mock("@/lib/kv", () => ({
  kvConfigured: () => true,
  kvIncr: async () => 1,
  kvPipeline: h.pipeline,
}));
import { globalCap } from "@/lib/rate-limit";

beforeEach(() => {
  h.total = 0;
  h.pipeline.mockReset();
  h.pipeline.mockImplementation(async (cmds: (string | number)[][]) => {
    h.total += Number(cmds[0][2]);
    return [h.total, 1];
  });
});

describe("globalCap", () => {
  it("talks to KV once per 10 requests, not once per request", async () => {
    for (let i = 0; i < 100; i++) await globalCap("t1:all", 1000, 86400);
    expect(h.pipeline.mock.calls.length).toBeLessThanOrEqual(11);
    expect(h.total).toBeGreaterThanOrEqual(91);
  });

  it("stops at the limit", async () => {
    let ok = 0;
    for (let i = 0; i < 50; i++) if ((await globalCap("t2:all", 20, 86400)).ok) ok++;
    expect(ok).toBe(20);
  });

  it("honours other instances' counts read back from KV", async () => {
    h.total = 995;
    let ok = 0;
    for (let i = 0; i < 20; i++) if ((await globalCap("t3:all", 1000, 86400)).ok) ok++;
    expect(ok).toBeLessThanOrEqual(5);
  });

  it("enforces the limit locally when KV is down", async () => {
    h.pipeline.mockImplementation(async () => null);
    let ok = 0;
    for (let i = 0; i < 30; i++) if ((await globalCap("t4:all", 10, 86400)).ok) ok++;
    expect(ok).toBe(10);
  });
});
