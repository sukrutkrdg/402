import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * The keepalive has to believe the index about what the index shows.
 *
 * On 2027-01-01 the index still showed an old description for 22 services and no
 * example answer for 207, and the nightly run settled four services: our own
 * record said everything else was fresh and had not changed.
 */
const m = vi.hoisted(() => ({ kv: new Map<string, string>(), paid: [] as string[] }));
vi.mock("@/lib/kv", () => ({
  kvGet: async (k: string) => m.kv.get(k) ?? null,
  kvGetMany: async (ks: string[]) => ks.map((k) => m.kv.get(k) ?? null),
  kvSet: async (k: string, v: string) => void m.kv.set(k, v),
}));
vi.mock("@/lib/config", () => ({ getConfig: () => ({ enableBuyer: true, payTo: "0xA" }) }));
vi.mock("@/lib/x402-client", () => ({
  getPayingFetch: () => async (u: string) => {
    m.paid.push(new URL(u).pathname.split("/").pop()!);
    return { ok: true, status: 200 };
  },
}));
vi.mock("@/lib/services", () => ({
  SERVICES: ["a", "b", "c", "d"].map((id) => ({ id, name: id, description: id, price: "$0.01", category: "Data", params: [] })),
}));
vi.mock("@/lib/ai-probe", () => ({ probeAi: async () => ({ ok: true }) }));
vi.mock("@/lib/alert-owner", () => ({ alertOwner: async () => ({}), clearAlert: async () => ({}) }));
vi.mock("@/lib/surface-check", () => ({ checkSurfaces: async () => [], edgeClientCheck: async () => ({ ok: true }) }));
vi.mock("@/lib/keepalive-economics", () => ({ recordKeepaliveSpend: async () => {} }));
vi.mock("@/lib/repeat-buyers", () => ({ checkRepeatBuyers: async () => null, repeatBuyerMessage: () => "" }));
vi.mock("@/lib/buyer-funds", () => ({ checkBuyerFunds: async () => null }));
// The night the index cannot be read: the run falls back to the lists index-gap wrote down.
vi.mock("@/lib/index-health", () => ({ EVICTION_DAYS: 30, checkIndexHealth: async () => { throw new Error("429"); } }));

import { GET } from "@/app/api/cron/index-all/route";

const DAY = 86400_000;
const settled = (id: string, daysAgo: number) => {
  m.kv.set(`idx:${id}`, "1");
  m.kv.set(`idx:seeded:${id}`, String(Date.now() - daysAgo * DAY));
};
const run = async () => {
  const r = await GET(new Request("https://402.com.tr/api/cron/index-all", { headers: { authorization: "Bearer s" } }) as never);
  return (await r.json()) as { refreshed: number };
};

beforeEach(() => {
  m.kv.clear();
  m.paid.length = 0;
  vi.stubEnv("CRON_SECRET", "s");
  for (const [id, days] of [["a", 9], ["b", 12], ["c", 9], ["d", 9]] as const) settled(id, days);
});
afterEach(() => vi.unstubAllEnvs());

describe("index-all and the list of outdated listings", () => {
  it("pays for nothing while every listing is fresh and current", async () => {
    expect((await run()).refreshed).toBe(0);
  });

  it("refreshes an outdated listing although our own record calls it fresh", async () => {
    m.kv.set("index:outdated", "a,b");
    await run();
    expect(m.paid, "the one settled longest ago goes first").toEqual(["b", "a"]);
  });

  it("puts a service the index does not have ahead of an outdated one", async () => {
    m.kv.set("index:outdated", "b");
    m.kv.set("index:missing", "d");
    await run();
    expect(m.paid).toEqual(["d", "b"]);
  });

  it("does not pay again within a week when the index keeps the old text", async () => {
    m.kv.set("index:outdated", "a");
    await run();
    await run();
    expect(m.paid).toEqual(["a"]);
  });
});
