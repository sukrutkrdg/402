import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const DAY = 86_400_000;
const m = vi.hoisted(() => ({ index: null as null | Record<string, unknown>, usdc: 20 as number | null }));
vi.mock("@/lib/index-health", () => ({
  EVICTION_DAYS: 30,
  EXPIRING_ALERT_DAYS: 5,
  checkIndexHealth: async () => { if (!m.index) throw new Error("429"); return m.index; },
}));
vi.mock("@/lib/buyer-funds", async (orig) => ({
  ...(await orig<object>()),
  checkBuyerFunds: async () => (m.usdc === null ? null : { usdc: m.usdc, address: "0xSecret" }),
}));
vi.mock("@/lib/config", async (orig) => ({ ...(await orig<object>()), getConfig: () => ({ payTo: "0xA" }) }));

import { GET } from "@/app/api/health/listings/route";
import { NIGHTLY_BUDGET_USD } from "@/lib/buyer-funds";

const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const body = async () => (await GET()).json();
beforeEach(() => {
  m.index = { degraded: false, missingCount: 2, catalog: 288, indexedSeen: 285, settledAt: { hash: ago(8), weather: ago(20.5) } };
  m.usdc = 20;
});

describe("/api/health/listings", () => {
  it("is ok when every listing has time left and the wallet can pay", async () => {
    expect(await body()).toMatchObject({ ok: true, problems: [], services: 288, listed: 285, soonestDaysLeft: 9 });
  });

  it("reports a listing about to leave", async () => {
    (m.index!.settledAt as Record<string, string>).hash = ago(26);
    const b = await body();
    expect(b.ok).toBe(false);
    expect(b.problems[0]).toMatch(/1 listing\(s\) leave within 5 days/);
  });

  it("reports an index it cannot read instead of staying silent", async () => {
    m.index = null;
    expect((await body()).ok).toBe(false);
    m.index = { degraded: true, missingCount: 0, settledAt: {} };
    expect((await body()).ok).toBe(false);
  });

  it("warns five nights before the wallet is empty, and never prints its address", async () => {
    m.usdc = 2.9;
    const b = await body();
    expect(b.problems).toEqual([expect.stringMatching(/lasts 4 more day/)]);
    expect(JSON.stringify(b)).not.toContain("0xSecret");
    m.usdc = 3;
    expect((await body()).ok).toBe(true);
  });

  it("does not raise an alarm from a balance it could not read", async () => {
    m.usdc = null;
    expect((await body()).ok).toBe(true);
  });

  it("uses the budget the nightly job really has, and is watched from outside", () => {
    const cron = readFileSync("src/app/api/cron/index-all/route.ts", "utf8");
    expect(Number(cron.match(/const MAX_SPEND_CENTS = (\d+)/)![1]) / 100).toBe(NIGHTLY_BUDGET_USD);
    expect(readFileSync(".github/workflows/site-watch.yml", "utf8")).toContain("/api/health/listings");
  });
});
