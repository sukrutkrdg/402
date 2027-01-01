import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { NextRequest } from "next/server";

/**
 * With KV down the payment lock lives in this instance's memory: a paying
 * customer is still served, and copies of one payment do not each get a run.
 */
const h = vi.hoisted(() => ({ runs: 0, settled: 0, settleOk: true, big: false, kvDown: true, fail: false, kvWait: null as Promise<void> | null }));

vi.mock("@/lib/kv", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { LuaRedis, kvBackedBy } = await import("./helpers/lua-redis");
  const store = new LuaRedis();
  return {
    ...actual,
    ...kvBackedBy(store),
    kvSetNxResult: async (k: string, ttl: number) => h.kvWait ? (await h.kvWait, "error") : h.kvDown ? "error" : (store.command(["SET", k, "1", "NX", "EX", ttl]) !== null ? "acquired" : "held"),
    __store: store,
  };
});
vi.mock("@x402/next", () => ({
  withX402: (handler: (r: NextRequest) => Promise<Response>) => async (req: NextRequest) => {
    if (!req.headers.get("payment-signature")) return new Response("{}", { status: 402 });
    const res = await handler(req);
    if (res.status >= 400) return res;
    if (!h.settleOk) return new Response("{}", { status: 402 });
    h.settled++;
    const headers = new Headers(res.headers);
    headers.set("payment-response", Buffer.from(JSON.stringify({ success: true, transaction: "0xabc", network: "eip155:8453", payer: "0x" + "cd".repeat(20) })).toString("base64"));
    return new Response(await res.text(), { status: res.status, headers });
  },
}));
vi.mock("@/lib/x402-server", () => ({ getResourceServer: async () => ({}), facilitatorSupportsSolana: async () => false }));
vi.mock("@/lib/keepalive-economics", async (o) => ({ ...(await o<Record<string, unknown>>()), isOwnPayer: () => true, recordExternalRevenue: async () => {} }));
vi.mock("@/lib/services", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/services")>();
  return {
    ...actual,
    getService: (id: string) => {
      const svc = actual.getService(id);
      return svc && { ...svc, handler: async (p: Record<string, string>) => { await new Promise((r) => setTimeout(r, 20)); ++h.runs; if (h.fail) throw new Error("upstream down"); return ({ run: h.runs, input: p.input ?? null, pad: h.big ? "x".repeat(300_000) : "" }); } };
    },
  };
});

import { GET, POST } from "@/app/api/x402/[service]/route";
import { claimLocally, goOnWithoutKv, lockReachedKv, refuseAfterOutage, releaseLocally } from "@/lib/local-payment-lock";
import { paymentReplayId } from "@/lib/payer";
import * as kvModule from "@/lib/kv";
const store = (kvModule as unknown as { __store: { reset(): void } }).__store;

const pay = (n: number, indent?: number) =>
  Buffer.from(JSON.stringify({ x402Version: 2, accepted: { scheme: "exact", network: "eip155:8453" }, payload: { signature: "0x99", authorization: { from: "0x" + "cd".repeat(20), nonce: "0x" + String(n).padStart(64, "0") } } }, null, indent)).toString("base64");
const forgetLocal = (payment: string) =>
  releaseLocally(`x402:auth:${createHash("sha256").update(paymentReplayId(new Headers({ "payment-signature": payment }))!).digest("hex").slice(0, 32)}`);
const ctx = (service: string) => ({ params: Promise.resolve({ service }) });
const call = (service: string, qs: string, payment: string) =>
  GET(new NextRequest(`https://402.test/api/x402/${service}?${qs}`, { headers: { "payment-signature": payment, "x-real-ip": "198.51.100.9" } }), ctx(service));

beforeEach(() => {
  store.reset();
  Object.assign(h, { runs: 0, settled: 0, settleOk: true, big: false, kvDown: true, fail: false, kvWait: null });
  vi.useRealTimers();
});

describe("payments while KV is down", () => {
  it("serves one payment, and runs ten copies of it once", async () => {
    const r = await Promise.all(Array.from({ length: 10 }, () => call("hash", "input=a", pay(101))));
    expect(r.filter((x) => x.status === 200)).toHaveLength(1);
    expect(r.filter((x) => x.status === 409)).toHaveLength(9);
    expect([h.runs, h.settled]).toEqual([1, 1]);
  });

  it("does not hold up different payments", async () => {
    const r = await Promise.all([102, 103, 104].map((n) => call("hash", "input=a", pay(n))));
    expect(r.map((x) => x.status)).toEqual([200, 200, 200]);
  });

  it("lets the buyer retry after a failed settlement or a failed service", async () => {
    h.settleOk = false;
    expect((await call("hash", "input=a", pay(105))).status).toBe(402);
    h.settleOk = true;
    h.fail = true;
    expect((await call("hash", "input=a", pay(105))).status).toBeGreaterThanOrEqual(400);
    h.fail = false;
    expect((await call("hash", "input=a", pay(105))).status).toBe(200);
    expect(h.settled).toBe(1);
  });

  it("knows a payment that was taken just before the outage", async () => {
    h.kvDown = false;
    expect((await call("hash", "input=a", pay(106))).status).toBe(200);
    h.kvDown = true;
    expect((await call("hash", "input=b", pay(106))).status).toBe(409);
    expect(h.runs).toBe(1);
  });

  it("still refuses a payment served in the outage once KV is back, here and on other servers", async () => {
    expect((await call("hash", "input=a", pay(107))).status).toBe(200);
    h.kvDown = false;
    expect((await call("hash", "input=a", pay(107))).status).toBe(409);
    forgetLocal(pay(107)); // what another server knows: only KV
    expect((await call("hash", "input=b", pay(107))).status).toBe(409);
    expect([h.runs, h.settled]).toEqual([1, 1]);
  });

  it("KV back while the first call runs: the copy is refused and the buyer can fetch the answer again", async () => {
    const first = call("hash", "input=a", pay(111));
    await new Promise((r) => setTimeout(r, 5));
    h.kvDown = false;
    expect((await call("hash", "input=a", pay(111))).status).toBe(409);
    expect((await first).status).toBe(200);
    const again = await call("hash", "input=a", pay(111));
    expect([again.status, again.headers.get("x-replayed")]).toEqual([200, "true"]);
    expect([h.runs, h.settled]).toEqual([1, 1]);
  });

  it("KV back while a call that then fails runs: the buyer can retry", async () => {
    h.fail = true;
    const first = call("hash", "input=a", pay(112));
    await new Promise((r) => setTimeout(r, 5));
    h.kvDown = false;
    expect((await call("hash", "input=a", pay(112))).status).toBe(409);
    expect((await first).status).toBeGreaterThanOrEqual(400);
    h.fail = false;
    expect((await call("hash", "input=a", pay(112))).status).toBe(200);
  });

  it("a copy that gets the KV lock while the first call still waits for KV is the only one to run", async () => {
    let giveUp = () => {};
    h.kvWait = new Promise<void>((r) => (giveUp = r));
    const first = call("hash", "input=a", pay(113));
    await new Promise((r) => setTimeout(r, 5));
    h.kvWait = null;
    h.kvDown = false;
    const copy = call("hash", "input=a", pay(113));
    await new Promise((r) => setTimeout(r, 5));
    giveUp();
    expect((await copy).status).toBe(200);
    expect((await first).status).toBe(409);
    expect([h.runs, h.settled]).toEqual([1, 1]);
  });

  it("with KV up, serves a payment once and gives its answer again", async () => {
    h.kvDown = false;
    const r = await Promise.all(Array.from({ length: 5 }, () => call("hash", "input=a", pay(114))));
    expect(r.filter((x) => x.status === 200)).toHaveLength(1);
    expect((await call("hash", "input=a", pay(114))).headers.get("x-replayed")).toBe("true");
    expect(h.runs).toBe(1);
  });

  it("still refuses to sell credits, every time", async () => {
    expect((await call("buy-credits", "tier=1", pay(108))).status).toBe(503);
    expect((await call("buy-credits", "tier=1", pay(108))).status).toBe(503);
    expect(h.settled).toBe(0);
  });
});

describe("claimLocally", () => {
  it("forgets an outage together with the claim it belonged to", () => {
    expect(claimLocally("o", 10, 1000)).toBe(true);
    expect(goOnWithoutKv("o")).toBe(true);
    expect(refuseAfterOutage("o", 1000)).toBe(true);
    expect(lockReachedKv("o")).toBe(true);
    expect(refuseAfterOutage("o", 11_000)).toBe(false); // expired
    expect(claimLocally("o", 10, 11_000)).toBe(true);
    expect(refuseAfterOutage("o", 11_000)).toBe(false); // a new claim, no outage
  });

  it("expires, can be released, and stays bounded", () => {
    expect(claimLocally("k", 10, 1000)).toBe(true);
    expect(claimLocally("k", 10, 10_999)).toBe(false);
    expect(claimLocally("k", 10, 11_000)).toBe(true);
    releaseLocally("k");
    expect(claimLocally("k", 10, 11_000)).toBe(true);
    const later = Date.now() + 10_000_000;
    for (let i = 0; i < 5001; i++) claimLocally(`n${i}`, 10, later);
    expect(claimLocally("n0", 10, later)).toBe(true); // the oldest made room
    expect(claimLocally("n5000", 10, later)).toBe(false);
  });
});
