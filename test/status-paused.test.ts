import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const m = vi.hoisted(() => ({ paused: true, health: vi.fn() }));
vi.mock("@/lib/kv", async (orig) => ({ ...(await orig<typeof import("@/lib/kv")>()), kvSoftBudgetExceeded: () => m.paused }));
vi.mock("@/lib/health", () => ({ readHealth: m.health, readFailures: async () => ({}) }));
vi.mock("@/lib/goplus-auth", () => ({ goPlusAuthState: async () => "ok" }));

import { GET } from "@/app/api/status/route";
import StatusPage from "@/app/status/page";
import { resetSnapshots } from "@/lib/snapshot";

const page = async () => renderToStaticMarkup(await StatusPage());
beforeEach(() => {
  resetSnapshots();
  m.paused = true;
  m.health.mockRejectedValue(new Error("no data"));
});

describe("status without health data", () => {
  it("says paused, not degraded, when statistics are switched off", async () => {
    const j = await (await GET()).json();
    expect(j).toMatchObject({ paused: true, overall: { calls: null, successPct: null }, services: [] });
    expect(j).not.toHaveProperty("degraded");
    expect(j).toHaveProperty("appBuilderCode");
    const html = await page();
    expect(html).toContain("paused to save database quota");
    expect(html).not.toContain("Not called this week");
  });

  it("still reports a failed read as degraded", async () => {
    m.paused = false;
    expect(await (await GET()).json()).toMatchObject({ degraded: true });
    const html = await page();
    expect(html).toContain("temporarily unavailable");
    expect(html).not.toContain("Not called this week");
  });

  it("shows the numbers when there are some", async () => {
    m.health.mockResolvedValue({ from: "2026-12-25", to: "2026-12-31", services: [{ service: "hash", calls: 4, ok: 4, input: 0, fail: 0, successPct: 100, p50: "<250ms", p90: "<250ms", lastDay: { calls: 1, fail: 0 } }] });
    expect(await (await GET()).json()).toMatchObject({ overall: { calls: 4, successPct: 100 } });
    const html = await page();
    expect(html).toContain("Not called this week");
    expect(html).not.toContain("paused");
  });
});
