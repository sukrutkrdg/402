import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

/** What may be claimed on /accuracy: no collapse from missing data, nothing measured late, no outage published. */
const h = vi.hoisted(() => ({ store: new Map<string, { v: string; ttl?: number }>(), list: [] as string[], down: false, lists: 0 }));
vi.mock("@/lib/kv", () => ({
  kvLRangeResult: async () => (h.lists++, h.down ? { ok: false } : { ok: true, value: h.list }),
  kvGetManyResult: async (ks: string[]) => (h.down ? { ok: false } : { ok: true, value: ks.map((k) => h.store.get(k)?.v ?? null) }),
  kvGetMany: async (ks: string[]) => ks.map((k) => h.store.get(k)?.v ?? null),
  kvGet: async (k: string) => h.store.get(k)?.v ?? null,
  kvSet: async (k: string, v: string, ttl?: number) => void h.store.set(k, { v, ttl }),
  kvConfigured: () => true,
}));
import { collapsed, dexSnapshot, measureDue, parseOutcome, __test } from "@/lib/verdict-ledger";

const A = "0x1111111111111111111111111111111111111111";
const NOW = new Date("2026-12-29T04:30:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();
const row = (id: string, address: string, age: number, over = {}) =>
  JSON.stringify({ id, at: daysAgo(age), service: "token-verdict", chain: "base", address, verdict: "SAFE", t0: { priceUsd: 1, liquidityUsd: 50_000 }, ...over });
const dex = (pairs: unknown) => vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => pairs })));

beforeEach(() => {
  h.store.clear();
  h.list = [];
  h.down = false;
  h.lists = 0;
});

describe("what counts as a collapse", () => {
  it("ignores liquidity that was zero or unknown at verdict time, or is not reported later", () => {
    expect(collapsed({ priceUsd: 1, liquidityUsd: 0 }, { priceUsd: 1, liquidityUsd: 0 })).toBe(false);
    expect(collapsed({ priceUsd: 1, liquidityUsd: null }, { priceUsd: 1, liquidityUsd: 5 })).toBe(false);
    expect(collapsed({ priceUsd: 1, liquidityUsd: 50_000 }, { priceUsd: 1, liquidityUsd: null })).toBe(false);
  });
  it("still counts a drained pool and a price crash", () => {
    expect(collapsed({ priceUsd: 1, liquidityUsd: 50_000 }, { priceUsd: 1, liquidityUsd: 0 })).toBe(true);
    expect(collapsed({ priceUsd: 1, liquidityUsd: 0 }, { priceUsd: 0.1, liquidityUsd: 0 })).toBe(true);
  });
  it("stores a missing figure as unknown, and reads an old row's zero the same way", async () => {
    dex([{ baseToken: { address: A }, priceUsd: "2" }]);
    expect(await dexSnapshot("base", A)).toEqual({ priceUsd: 2, liquidityUsd: null });
    dex([{ baseToken: { address: A }, priceUsd: "2" }, { baseToken: { address: A }, priceUsd: "3", liquidity: { usd: 0 } }]);
    expect(await dexSnapshot("base", A)).toEqual({ priceUsd: 3, liquidityUsd: 0 });
    expect(parseOutcome('{"at":"x","snap":{"priceUsd":1,"liquidityUsd":0}}')?.snap?.liquidityUsd).toBeNull();
    expect(parseOutcome('{"at":"x","v":2,"snap":{"priceUsd":1,"liquidityUsd":0}}')?.snap?.liquidityUsd).toBe(0);
  });
});

describe("measureDue", () => {
  it("measures a due horizon, keeps it for good, and leaves a missed one empty", async () => {
    h.list = [row("fresh1", A, 1.2), row("missed", "0x2222222222222222222222222222222222222222", 5)];
    dex([{ baseToken: { address: A }, priceUsd: "1", liquidity: { usd: 50_000 } }]);
    expect((await measureDue(NOW)).measured).toBe(1);
    const saved = h.store.get(__test.outcomeKey("fresh1", 1))!;
    expect(JSON.parse(saved.v).v).toBe(2);
    expect(saved.ttl).toBeUndefined();
    expect(h.store.has(__test.outcomeKey("missed", 1))).toBe(false);
  });
  it("removes the expiry from an older row without measuring it again", async () => {
    h.list = [row("older1", A, 2)];
    h.store.set(__test.outcomeKey("older1", 1), { v: '{"at":"x","snap":{"priceUsd":1,"liquidityUsd":0}}', ttl: 99 });
    const r = await measureDue(NOW);
    expect(r.measured).toBe(0);
    expect(h.store.get(__test.outcomeKey("older1", 1))!.ttl).toBeUndefined();
    expect(r.summary.classes[0].horizons["1d"]).toMatchObject({ measured: 1, collapsed: 0 });
  });
  it("publishes nothing when the store cannot be read", async () => {
    h.store.set("verdicts:summary", { v: "good" });
    h.down = true;
    await expect(measureDue(NOW)).rejects.toThrow("unreadable");
    expect(h.store.get("verdicts:summary")!.v).toBe("good");
  });
});

describe("/api/accuracy/proof", () => {
  it("refuses junk without reading the store, then reads the list once for many lookups", async () => {
    const { GET } = await import("@/app/api/accuracy/proof/route");
    const get = (q: string) => GET(new NextRequest(`https://402.com.tr/api/accuracy/proof?${q}`));
    expect((await get("id=../../x")).status).toBe(400);
    expect((await get("address=hello")).status).toBe(400);
    expect(h.lists).toBe(0);
    h.list = [row("proof1", A, 1)];
    expect((await get("id=proof1")).status).toBe(200);
    expect((await get(`address=${A}`)).status).toBe(200);
    expect((await get("id=nobody1")).status).toBe(404);
    expect(h.lists).toBe(1);
    let last = 200;
    for (let i = 0; i < 40; i++) last = (await get("id=proof1")).status;
    expect(last).toBe(429);
  });
});
