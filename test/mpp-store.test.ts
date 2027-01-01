import { beforeEach, describe, expect, it, vi } from "vitest";

/** The library's replay records on our KV, with the real Lua scripts. */

const h = vi.hoisted(() => ({ redis: null as unknown as import("./helpers/lua-redis").LuaRedis, down: false }));
vi.mock("@/lib/kv", async () => {
  const { LuaRedis, kvBackedBy } = await import("./helpers/lua-redis");
  h.redis = new LuaRedis();
  const kv = kvBackedBy(h.redis);
  return {
    ...kv,
    kvConfigured: () => true,
    kvGetResult: async (k: string) => (h.down ? { ok: false } : { ok: true, value: await kv.kvGet(k) }),
    kvSetChecked: async (k: string, v: string, t?: number) => (h.down ? { ok: false } : kv.kvSetChecked(k, v, t)),
    kvEval: async (s: string, k: string[], a: (string | number)[]) => (h.down ? null : kv.kvEval(s, k, a)),
  };
});

import { Store } from "mppx/server";
import { kvStore } from "@/lib/mpp-pay";

let n = 0;
let key = "";
beforeEach(() => {
  h.down = false;
  key = `mppx:charge:0x${++n}`;
});
const soon = () => Date.now() + 60_000;

describe("MPP replay store", () => {
  it("lets one caller claim a transfer, under our own prefix", async () => {
    const won = await Promise.all(["a", "b", "c"].map((o) => Store.tryClaim(kvStore, key, soon(), o)));
    expect(won.filter(Boolean)).toHaveLength(1);
    expect(h.redis.log.some((c) => c.join(" ").includes(`mpp:${key}`))).toBe(true);
    expect(await kvStore.get(key)).toMatchObject({ type: "mppx:replay" });
  });

  it("frees a claim only for its owner", async () => {
    expect(await Store.tryClaim(kvStore, key, soon(), "a")).toBe(true);
    await Store.releaseClaim(kvStore, key, "b");
    expect(await Store.tryClaim(kvStore, key, soon(), "b")).toBe(false);
    await Store.releaseClaim(kvStore, key, "a");
    expect(await Store.tryClaim(kvStore, key, soon(), "b")).toBe(true);
    expect(await Store.tryClaim(kvStore, `${key}x`, Date.now() - 1, "a")).toBe(false);
  });

  it("keeps, changes and drops a record", async () => {
    await kvStore.put(key, { n: 1 }, { ttlMs: 5_000 });
    expect(await kvStore.get(key)).toEqual({ n: 1 });
    const add = () => kvStore.update(key, (v) => ({ op: "set", value: { n: ((v as { n: number } | null)?.n ?? 0) + 1 }, result: "ok" }));
    expect(await Promise.all([add(), add()])).toEqual(["ok", "ok"]);
    expect(await kvStore.get(key)).toEqual({ n: 3 });
    await kvStore.update(key, () => ({ op: "delete", result: null }));
    expect(await kvStore.get(key)).toBeNull();
  });

  it("fails loudly when KV is down, so no payment is taken without a record", async () => {
    h.down = true;
    await expect(kvStore.get(key)).rejects.toThrow("KV");
    await expect(kvStore.put(key, 1)).rejects.toThrow("KV");
    await expect(Promise.resolve(Store.tryClaim(kvStore, key, soon(), "a"))).rejects.toThrow("KV");
  });
});

describe("MPP payment header", () => {
  it("calls an unreadable payment malformed, not our failure", async () => {
    const { checkMppPayment, paymentProblem } = await import("@/lib/mpp-pay");
    const req = new Request("https://402.com.tr/api/mpp/token-verdict", { headers: { authorization: "Payment abc" } });
    const err = await checkMppPayment(req, { secretKey: "k".repeat(40), realm: "402.com.tr", serviceId: "token-verdict", price: "$0.03", title: "t" }).catch((e) => e);
    expect(paymentProblem(err)?.type).toContain("malformed-credential");
  });
});
