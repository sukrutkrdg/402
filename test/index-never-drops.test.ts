import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * No listing may leave Coinbase's index because nobody bought it.
 *
 * A listing leaves 30 days after its last payment. On 2027-01-01 the live index
 * held 285 of ours, and 202 of them had been paid for on the same day. This runs
 * the real nightly job, with the real catalogue and prices, over the nights that
 * follow and counts what leaves. KV answers nothing at all: that is what an
 * empty quota looks like, and the job must not depend on it.
 */
const DAY = 86_400_000;
const m = vi.hoisted(() => ({ index: new Map<string, number>(), stale: new Set<string>(), mispriced: new Set<string>(), dead: new Set<string>(), cents: 0, usdc: 50 }));

vi.mock("@/lib/kv", () => ({ kvGet: async () => null, kvGetMany: async (k: string[]) => k.map(() => null), kvSet: async () => {} }));
vi.mock("@/lib/config", async (orig) => ({ ...(await orig<object>()), getConfig: () => ({ enableBuyer: true, payTo: "0xA" }) }));
vi.mock("@/lib/x402-client", () => ({
  getPayingFetch: () => async (u: string) => {
    const url = new URL(u);
    const id = url.pathname.split("/").pop()!;
    if (m.dead.has(id)) return { ok: false, status: 502 };
    m.index.set(id, Date.now());
    m.stale.delete(id);
    m.mispriced.delete(id);
    const tier = url.searchParams.get("tier");
    m.cents += priceCents(tier ? `$${tier}` : SERVICES.find((s) => s.id === id)!.price);
    return { ok: true, status: 200 };
  },
}));
vi.mock("@/lib/index-health", () => ({
  EVICTION_DAYS: 30,
  checkIndexHealth: async () => ({
    degraded: false,
    missing: SERVICES.filter((s) => !s.hidden && !m.index.has(s.id)).map((s) => ({ id: s.id })),
    outdated: [...m.stale].filter((id) => m.index.has(id)).map((id) => ({ id })),
    stalePrice: [...m.mispriced].filter((id) => m.index.has(id)).map((id) => ({ id })),
    settledAt: Object.fromEntries([...m.index].map(([id, t]) => [id, new Date(t).toISOString()])),
  }),
}));
vi.mock("@/lib/ai-probe", () => ({ probeAi: async () => ({ ok: true }) }));
vi.mock("@/lib/alert-owner", () => ({ alertOwner: async () => ({}), clearAlert: async () => ({}) }));
vi.mock("@/lib/surface-check", () => ({ checkSurfaces: async () => [], edgeClientCheck: async () => ({ ok: true }) }));
vi.mock("@/lib/keepalive-economics", () => ({ recordKeepaliveSpend: async () => {} }));
vi.mock("@/lib/repeat-buyers", () => ({ checkRepeatBuyers: async () => null, repeatBuyerMessage: () => "" }));
vi.mock("@/lib/buyer-funds", () => ({ checkBuyerFunds: async () => ({ usdc: m.usdc, low: false, address: "0xB", reason: "" }) }));

import { GET } from "@/app/api/cron/index-all/route";
import { GET as CATCHUP } from "@/app/api/cron/index-catchup/route";
import { SERVICES } from "@/lib/services";
import { priceCents } from "@/lib/price";

const kept = SERVICES.filter((s) => !s.hidden);
const START = Date.parse("2027-01-02T03:00:00Z");

/** One extra round, as vercel.json starts it. */
async function catchup(at: number) {
  vi.setSystemTime(at);
  m.cents = 0;
  const res = await CATCHUP(new Request("https://402.com.tr/api/cron/index-catchup", { headers: { authorization: "Bearer s" } }) as never);
  return { cents: m.cents, body: (await res.json()) as { skipped?: string } };
}

async function nights(n: number, skip: (night: number) => boolean = () => false, catchups = false) {
  const left = new Set<string>();
  const perNight: number[] = [];
  for (let d = 0; d < n; d++) {
    vi.setSystemTime(START + d * DAY);
    for (const [id, t] of m.index) if (Date.now() - t > 30 * DAY) { m.index.delete(id); left.add(id); }
    if (skip(d)) continue;
    m.cents = 0;
    await GET(new Request("https://402.com.tr/api/cron/index-all", { headers: { authorization: "Bearer s" } }) as never);
    perNight.push(m.cents);
    if (catchups) for (const h of [6, 12, 18]) await catchup(START + d * DAY + (h / 24) * DAY);
  }
  return { left: [...left], perNight };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  vi.stubEnv("CRON_SECRET", "s");
  m.index.clear(); m.stale.clear(); m.mispriced.clear(); m.dead.clear(); m.usdc = 50;
  // The live spread of 2027-01-01: most on one day, the rest over the week after it.
  kept.forEach((s, i) => m.index.set(s.id, START - (i % 10 < 7 ? 7.4 : (i % 10) - 6.5) * DAY));
  for (const s of kept) m.stale.add(s.id);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe("the nightly refresh", () => {
  it("lets no listing leave in 75 nights, with nobody buying and KV silent", async () => {
    const r = await nights(75);
    expect(r.left).toEqual([]);
    expect(Math.max(...r.perNight), "60 cents plus the one purchase above it").toBeLessThanOrEqual(135);
  });

  it("still loses none when it does not run for five nights in a row", async () => {
    const r = await nights(75, (d) => (d >= 17 && d < 22) || (d >= 40 && d < 45));
    expect(r.left).toEqual([]);
  });

  it("loses only the services that cannot answer, however many they are", async () => {
    for (const s of kept.slice(0, 15)) m.dead.add(s.id);
    const r = await nights(75);
    expect(r.left.filter((id) => !m.dead.has(id))).toEqual([]);
  });

  it("shows a changed price within two nights, before listings that only lack an example", async () => {
    // Every listing is out of date. The ones with a wrong price are the youngest, so age alone puts them last.
    const cut = kept.filter((s) => priceCents(s.price) <= 1 && s.id !== "buy-credits").slice(-30);
    expect(cut).toHaveLength(30);
    for (const s of cut) { m.mispriced.add(s.id); m.index.set(s.id, START - 3.5 * DAY); }
    await nights(1);
    expect(m.mispriced.size).toBe(10);
    await nights(2, (d) => d === 0);
    expect(m.mispriced.size).toBe(0);
  });

  it("does not pay again every night while the index still shows the old price", async () => {
    const s = kept.find((x) => priceCents(x.price) <= 1)!;
    m.stale.clear();
    for (const k of kept) m.index.set(k.id, START);
    m.stale.add(s.id); m.mispriced.add(s.id);
    const r = await nights(3);
    expect(r.perNight).toEqual([0, 0, 0]);
  });

  it("starts early when many listings were paid for within a few days", async () => {
    // The state the catch-up leaves behind: everything new, and all of it due at once.
    m.stale.clear();
    kept.forEach((s, i) => m.index.set(s.id, START - (i % 4) * DAY));
    const r = await nights(75);
    expect(r.left).toEqual([]);
    expect(r.perNight[0], "nothing to do on the first night").toBe(0);
  });

  it("costs cents a night once every listing is up to date", async () => {
    const r = await nights(75);
    const late = r.perNight.slice(40);
    expect(late.reduce((a, b) => a + b, 0) / late.length).toBeLessThan(60);
  });
});

describe("the catch-up of January 2027", () => {
  // KV is silent here, and then a listing paid for within the last week is left alone. The
  // live job knows from KV that its text changed, so here every payment is a week old.
  beforeEach(() => { for (const s of kept) m.index.set(s.id, START - 7.4 * DAY); });

  it("brings every listing up to date within five days, and none leaves afterwards", async () => {
    const first = await nights(5, () => false, true);
    expect(m.stale.size).toBe(0);
    expect(Math.max(...first.perNight)).toBeLessThanOrEqual(135);
    const r = await nights(75, (d) => d < 5);
    expect([...first.left, ...r.left]).toEqual([]);
  });

  it("loses none either when the nightly round then misses five nights in a row", async () => {
    await nights(5, () => false, true);
    const r = await nights(75, (d) => d < 5 || (d >= 20 && d < 25));
    expect(r.left).toEqual([]);
  });

  it("pays for nothing that is up to date", async () => {
    m.stale.clear();
    expect((await catchup(START + 6 * 3_600_000)).cents).toBe(0);
  });

  it("leaves the last money to the nightly round", async () => {
    m.usdc = 1.1;
    const r = await catchup(START + 6 * 3_600_000);
    expect(r.cents).toBe(0);
    expect(r.body.skipped).toMatch(/nightly/);
  });

  it("is over on 8 January", async () => {
    expect((await catchup(Date.parse("2027-01-07T21:00:00Z"))).cents).toBeGreaterThan(0);
    const r = await catchup(Date.parse("2027-01-08T09:00:00Z"));
    expect(r.cents).toBe(0);
    expect(r.body.skipped).toMatch(/over/);
  });

  it("needs the cron secret like the nightly round", async () => {
    vi.stubEnv("CRON_SECRET", "other");
    expect((await catchup(START)).cents).toBe(0);
  });
});
