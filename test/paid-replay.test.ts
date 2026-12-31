import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * A buyer whose payment settled and whose connection then dropped used to get a
 * 409 for 15 minutes. The same payment for the same request now gets the same
 * bytes again. Run through the real route with a fake facilitator.
 */
const h = vi.hoisted(() => ({ runs: 0, settled: 0, settleOk: true, big: false }));

vi.mock("@/lib/kv", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { LuaRedis, kvBackedBy } = await import("./helpers/lua-redis");
  const store = new LuaRedis();
  return {
    ...actual,
    ...kvBackedBy(store),
    kvSetNxResult: async (k: string, ttl: number) => (store.command(["SET", k, "1", "NX", "EX", ttl]) !== null ? "acquired" : "held"),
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
      return svc && { ...svc, handler: async (p: Record<string, string>) => ({ run: ++h.runs, input: p.input ?? null, pad: h.big ? "x".repeat(300_000) : "" }) };
    },
  };
});

import { GET, POST } from "@/app/api/x402/[service]/route";
import { replayWindow } from "@/lib/paid-replay";
import * as kvModule from "@/lib/kv";
const store = (kvModule as unknown as { __store: { reset(): void } }).__store;

const pay = (n: number, indent?: number) =>
  Buffer.from(JSON.stringify({ x402Version: 2, accepted: { scheme: "exact", network: "eip155:8453" }, payload: { signature: "0x99", authorization: { from: "0x" + "cd".repeat(20), nonce: "0x" + String(n).padStart(64, "0") } } }, null, indent)).toString("base64");
const ctx = (service: string) => ({ params: Promise.resolve({ service }) });
const call = (service: string, qs: string, payment: string) =>
  GET(new NextRequest(`https://402.test/api/x402/${service}?${qs}`, { headers: { "payment-signature": payment, "x-real-ip": "198.51.100.9" } }), ctx(service));

beforeEach(() => {
  store.reset();
  Object.assign(h, { runs: 0, settled: 0, settleOk: true, big: false });
  vi.useRealTimers();
});

describe("a settled answer that got lost", () => {
  it("is given again: same bytes, one run, one charge, with the settlement header", async () => {
    const first = await call("hash", "input=a&algo=sha256", pay(1));
    const again = await call("hash", "algo=sha256&input=a", pay(1));
    expect([first.status, again.status]).toEqual([200, 200]);
    expect(await again.text()).toBe(await first.text());
    expect(again.headers.get("payment-response")).toBe(first.headers.get("payment-response"));
    expect(first.headers.get("x-replayed")).toBeNull();
    expect(again.headers.get("x-replayed")).toBe("true");
    expect([h.runs, h.settled]).toEqual([1, 1]);
  });

  it("works for a POST body too", async () => {
    const post = () => POST(new NextRequest("https://402.test/api/x402/hash", { method: "POST", body: JSON.stringify({ input: "a" }), headers: { "payment-signature": pay(2), "x-real-ip": "198.51.100.9" } }), ctx("hash"));
    const first = await post();
    const again = await post();
    expect(again.status).toBe(200);
    expect(await again.text()).toBe(await first.text());
    expect(h.runs).toBe(1);
  });

  it("does not buy a second question, another service, or a rebuilt payment header", async () => {
    expect((await call("hash", "input=a", pay(3))).status).toBe(200);
    expect((await call("hash", "input=b", pay(3))).status).toBe(409);
    expect((await call("token-info", "input=a", pay(3))).status).toBe(409);
    expect((await call("hash", "input=a", pay(3, 2))).status).toBe(409);
    expect([h.runs, h.settled]).toEqual([1, 1]);
  });

  it("is not kept when the payment did not settle: the retry is a new, charged run", async () => {
    h.settleOk = false;
    expect((await call("hash", "input=a", pay(4))).status).toBe(402);
    h.settleOk = true;
    const retry = await call("hash", "input=a", pay(4));
    expect(retry.status).toBe(200);
    expect(retry.headers.get("x-replayed")).toBeNull();
    expect([h.runs, h.settled]).toEqual([2, 1]);
  });

  it("two at the same time: one runs, the other waits outside", async () => {
    const r = await Promise.all([call("hash", "input=a", pay(5)), call("hash", "input=a", pay(5))]);
    expect(h.runs).toBe(1);
    expect(h.settled).toBe(1);
    expect(r.map((x) => x.status)).toContain(200);
  });

  it("answers that are a credential are never kept", async () => {
    expect(["buy-credits", "secure-token", "file-slot"].map(replayWindow)).toEqual([0, 0, 0]);
    expect((await call("secure-token", "count=1", pay(6))).status).toBe(200);
    expect((await call("secure-token", "count=1", pay(6))).status).toBe(409);
  });

  it("a swap quote is only given again for a minute", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_800_000_000_000);
    expect((await call("safe-swap", "input=a", pay(7))).status).toBe(200);
    vi.setSystemTime(1_800_000_030_000);
    expect((await call("safe-swap", "input=a", pay(7))).status).toBe(200);
    vi.setSystemTime(1_800_000_061_000);
    expect((await call("safe-swap", "input=a", pay(7))).status).toBe(409);
    expect(h.runs).toBe(1);
  });

  it("an answer too large to keep falls back to the 409", async () => {
    h.big = true;
    expect((await call("hash", "input=a", pay(8))).status).toBe(200);
    expect((await call("hash", "input=a", pay(8))).status).toBe(409);
  });
});
