import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * A fleet child token has no balance of its own, so the workflow route called
 * every one of them empty. Runs the real route, paid route and Lua.
 */
vi.mock("@/lib/kv", async () => {
  const { LuaRedis, kvBackedBy } = await import("./helpers/lua-redis");
  const store = new LuaRedis();
  return { ...kvBackedBy(store), __store: store };
});
const ran: string[] = [];
vi.mock("@/lib/services", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/services")>();
  const fake = (id: string) => {
    const s = actual.getService(id);
    return s && { ...s, handler: async () => (ran.push(id), { ok: true }) };
  };
  return { ...actual, getService: fake };
});

import * as kvModule from "@/lib/kv";
import type { LuaRedis } from "./helpers/lua-redis";
import { creditHandle, mintCredits } from "@/lib/credits";
import { authenticateParent, createChild, setChildStatus } from "@/lib/fleet";
import { getService } from "@/lib/services";
import { priceMills } from "@/lib/price";
import { POST } from "@/app/api/workflows/run/route";

const store = (kvModule as unknown as { __store: LuaRedis }).__store;
const ADDR = "0x" + "a".repeat(40);
const STEPS = ["token-risk", "sellability"].map((service) => ({ service, params: { address: ADDR } }));
const COST = STEPS.reduce((n, s) => n + priceMills(getService(s.service)!.price), 0); // mills
const cents = (token: string) => store.getNum(`credit:${creditHandle(token)}`);

let ip = 0;
async function run(token: string, extra: Record<string, unknown> = {}) {
  const res = await POST(
    new NextRequest("https://402.test/api/workflows/run", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": `10.1.0.${++ip}`, "x-credit-token": token },
      body: JSON.stringify({ steps: STEPS, ...extra }),
    }),
  );
  return { status: res.status, body: await res.json() };
}
async function family(parentCents = 100, limits: Record<string, unknown> = {}) {
  const parent = (await mintCredits(parentCents, parentCents / 100)).creditToken;
  const handle = await authenticateParent(parent);
  const made = await createChild(handle, { label: "agent", dailyCapUsd: 5, ...limits });
  return { parent, handle, child: made.childToken, id: made.child.id };
}

beforeEach(() => {
  store.reset();
  ran.length = 0;
});

describe("a workflow paid with a fleet child token", () => {
  it("runs, and the parent pays", async () => {
    const f = await family();
    const r = await run(f.child);
    expect(r.status).toBe(200);
    expect(r.body.completed).toBe(true);
    expect(ran).toEqual(["token-risk", "sellability"]);
    expect(cents(f.parent)).toBe(100 - COST / 10);
  });

  // One step would fit in each of these: the run must not start and charge it.
  it.each([
    ["the parent's balance", COST / 10 - 1, {}, 402, /too low for this workflow/],
    ["the daily cap", 100, { dailyCapUsd: (COST - 1) / 1000 }, 403, /more today/],
    ["the hourly cap", 100, { hourlyCapUsd: (COST - 1) / 1000 }, 403, /more this hour/],
    ["the per-call maximum", 100, { perCallMaxUsd: 0.04 }, 403, /sellability costs more than/],
    ["the allowlist", 100, { allow: ["token-risk"] }, 403, /not allowed to call sellability/],
  ])("is refused before the first step when %s does not cover it", async (_name, parentCents, limits, status, error) => {
    const f = await family(parentCents, limits);
    const r = await run(f.child);
    expect(r.status).toBe(status);
    expect(r.body.error).toMatch(error);
    expect(ran).toEqual([]);
    expect(cents(f.parent)).toBe(parentCents);
    expect((await run(f.child, { dryRun: true })).body).toMatchObject({ fleetChild: true, sufficient: false });
  });

  it("is refused when the child is paused", async () => {
    const f = await family();
    await setChildStatus(f.handle, f.id, "paused");
    const r = await run(f.child);
    expect(r.status).toBe(403);
    expect(r.body.error).toMatch(/paused/);
    expect(ran).toEqual([]);
  });

  it("dry run says it can pay, without the parent's balance", async () => {
    const f = await family(77);
    const { body } = await run(f.child, { dryRun: true });
    expect(body).toMatchObject({ dryRun: true, fleetChild: true, sufficient: true });
    expect(body.creditBalanceUsd).toBeUndefined();
    expect(cents(f.parent)).toBe(77);
  });

  it("leaves ordinary and unknown tokens as they were", async () => {
    const f = await family(100);
    expect((await run(f.parent)).body.completed).toBe(true);
    const unknown = await run("ck_" + "b".repeat(36));
    expect(unknown.status).toBe(402);
    expect(unknown.body.error).toMatch(/Insufficient credits for this workflow/);
  });
});
