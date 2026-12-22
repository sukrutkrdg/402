import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * Two revenue holes in the x402 gateway, exercised through the real route with
 * a fake facilitator (withX402 runs the handler and "settles" a < 400 answer).
 *
 * A — the AI-report coupon: concurrent calls each signed at the coupon price.
 *     The first claimed it; the rest re-read KV, saw no coupon, took the
 *     full-price branch, ran the report and settled at $0.05. Now the handler
 *     uses the price the payment was verified against, and a coupon-priced call
 *     that cannot claim the coupon is refused (409) and not settled.
 *
 * B — the replay lock hashed the raw header, so a re-serialised copy of one
 *     signed payment (or the same one under the other header name) got its own
 *     lock and ran the handler again.
 */

const h = vi.hoisted(() => ({
  settled: [] as { service: string; price: string }[],
  handlerRuns: 0,
  revenue: [] as number[],
  /** When set, withX402 holds each call until both were priced, then runs them one after the other. */
  serialise: null as null | { arrived: number; bothPriced: Promise<void>; release: () => void; turn: Promise<void> },
}));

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
  withX402:
    (handler: (r: NextRequest) => Promise<Response>, config: { accepts: { price: string }[] }) =>
    async (req: NextRequest) => {
      // withX402 reads only the v2 header name.
      if (!req.headers.get("payment-signature")) return new Response(JSON.stringify({ x402Version: 2, accepts: config.accepts }), { status: 402 });
      const run = async () => {
        const res = await handler(req);
        if (res.status < 400) h.settled.push({ service: new URL(req.url).pathname, price: config.accepts[0].price });
        return res;
      };
      const s = h.serialise;
      if (!s) return run();
      // Both challenges are priced (coupon still there) before either handler
      // runs; then the first finishes completely before the second starts — the
      // interleaving in which the second used to re-read "no coupon".
      if (++s.arrived === 2) s.release();
      await s.bothPriced;
      const prev = s.turn;
      let done!: () => void;
      s.turn = new Promise<void>((r) => (done = r));
      await prev;
      try {
        return await run();
      } finally {
        done();
      }
    },
}));

vi.mock("@/lib/x402-server", () => ({
  getResourceServer: async () => ({}),
  facilitatorSupportsSolana: async () => false,
}));

vi.mock("@/lib/keepalive-economics", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    isOwnPayer: () => false,
    recordExternalRevenue: async (mills: number) => void h.revenue.push(mills),
  };
});

vi.mock("@/lib/services", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/services")>();
  return {
    ...actual,
    getService: (id: string) => {
      const svc = actual.getService(id);
      if (!svc) return svc;
      return {
        ...svc,
        handler: async (p: Record<string, string>) => {
          h.handlerRuns++;
          await new Promise((r) => setTimeout(r, 20));
          return { address: p.address, verdict: "neutral", score: 50 };
        },
      };
    },
  };
});

import * as kvModule from "@/lib/kv";
import type { LuaRedis } from "./helpers/lua-redis";
import { GET } from "@/app/api/x402/[service]/route";
import { srcHash } from "@/lib/usage";
import { clientIp } from "@/lib/rate-limit";
import { paymentReplayId } from "@/lib/payer";

const store = (kvModule as unknown as { __store: LuaRedis }).__store;
const TOKEN = "0x" + "ab".repeat(20);
const PAYER = "0x" + "cd".repeat(20);
const IP = "198.51.100.7";

function payment(nonce: string, opts: { indent?: number; reorder?: boolean } = {}) {
  const auth = { from: PAYER, to: "0x" + "11".repeat(20), value: "50000", validAfter: "0", validBefore: "9999999999", nonce };
  const body = opts.reorder
    ? { payload: { authorization: { nonce: auth.nonce, from: auth.from.toUpperCase().replace("0X", "0x"), to: auth.to, value: auth.value, validAfter: auth.validAfter, validBefore: auth.validBefore }, signature: "0x" + "99".repeat(65) }, accepted: { network: "eip155:8453", scheme: "exact" }, x402Version: 2 }
    : { x402Version: 2, accepted: { scheme: "exact", network: "eip155:8453" }, payload: { signature: "0x" + "99".repeat(65), authorization: auth } };
  return Buffer.from(JSON.stringify(body, null, opts.indent)).toString("base64");
}

function req(service: string, qs: string, headers: Record<string, string>) {
  return new NextRequest(`https://402.test/api/x402/${service}?${qs}`, {
    headers: { "x-forwarded-for": IP, "x-real-ip": IP, "user-agent": "vitest", ...headers },
  });
}
const call = (service: string, qs: string, headers: Record<string, string>) =>
  GET(req(service, qs, headers), { params: Promise.resolve({ service }) });

beforeEach(() => {
  store.reset();
  h.settled.length = 0;
  h.handlerRuns = 0;
  h.revenue.length = 0;
  h.serialise = null;
});

describe("A: the AI-report coupon buys one report", () => {
  it("two concurrent coupon-priced calls: one served and settled at $0.05, the other 409 and not settled", async () => {
    const probe = req("ai-token-report", `address=${TOKEN}`, {});
    store.command(["SET", `coupon:${srcHash(clientIp(probe))}:${TOKEN}`, "1", "EX", 3600]);
    let release!: () => void;
    const bothPriced = new Promise<void>((r) => (release = r));
    h.serialise = { arrived: 0, bothPriced, release, turn: Promise.resolve() };

    const [a, b] = await Promise.all([
      call("ai-token-report", `address=${TOKEN}`, { "payment-signature": payment("0x" + "01".repeat(32)) }),
      call("ai-token-report", `address=${TOKEN}`, { "payment-signature": payment("0x" + "02".repeat(32)) }),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 409]);
    const refused = a.status === 409 ? a : b;
    expect(((await refused.json()) as { error: string }).error).toMatch(/discount was already used/);

    expect(h.handlerRuns).toBe(1);
    expect(h.settled).toHaveLength(1);
    expect(h.settled[0].price).toBe("$0.05");
    // The books record what was actually paid, not the list price.
    expect(h.revenue).toEqual([50]);
  });

  it("a call priced in full does not need (or touch) a coupon", async () => {
    const res = await call("ai-token-report", `address=${TOKEN}`, { "payment-signature": payment("0x" + "03".repeat(32)) });
    expect(res.status).toBe(200);
    expect(h.settled).toEqual([{ service: "/api/x402/ai-token-report", price: "$0.12" }]);
    expect(h.revenue).toEqual([120]);
  });
});

describe("B: one signed payment, one handler run", () => {
  const nonce = "0x" + "aa".repeat(32);

  it("a re-serialised copy of the same payment hits the same lock", async () => {
    const [a, b] = await Promise.all([
      call("ai-token-report", `address=${TOKEN}`, { "payment-signature": payment(nonce) }),
      call("ai-token-report", `address=${TOKEN}`, { "payment-signature": payment(nonce.toUpperCase().replace("0X", "0x"), { indent: 2, reorder: true }) }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(h.handlerRuns).toBe(1);
  });

  it("the same payment under x-payment and payment-signature has one identity", () => {
    const p = payment(nonce);
    const a = paymentReplayId(new Headers({ "payment-signature": p }));
    const b = paymentReplayId(new Headers({ "x-payment": payment(nonce, { indent: 1, reorder: true }) }));
    expect(a).toBe(`evm:eip155:8453:${PAYER}:${nonce}`);
    expect(b).toBe(a);
  });

  it("a Permit2 payment keeps one identity whatever dummy EIP-3009 authorization rides along", () => {
    const permit2 = (dummyNonce: string) =>
      Buffer.from(JSON.stringify({
        x402Version: 2,
        accepted: { scheme: "exact", network: "eip155:8453" },
        payload: {
          signature: "0x" + "99".repeat(65),
          permit2Authorization: { from: PAYER, nonce: "12345", deadline: "9999999999" },
          authorization: { from: "0x" + dummyNonce.slice(2, 42).padEnd(40, "0"), nonce: dummyNonce },
        },
      })).toString("base64");
    const a = paymentReplayId(new Headers({ "payment-signature": permit2("0x" + "ab".repeat(32)) }));
    const b = paymentReplayId(new Headers({ "payment-signature": permit2("0x" + "cd".repeat(32)) }));
    expect(a).toBe(`evm:eip155:8453:${PAYER.toLowerCase()}:12345`);
    expect(b).toBe(a);
  });

  it("an already-settled payment sent again under the v1 header name is refused", async () => {
    const first = await call("ai-token-report", `address=${TOKEN}`, { "payment-signature": payment(nonce) });
    expect(first.status).toBe(200);
    const again = await call("ai-token-report", `address=${TOKEN}`, {
      "x-payment": payment(nonce, { indent: 2 }),
      "payment-signature": payment(nonce, { reorder: true }),
    });
    expect(again.status).toBe(409);
    expect(h.handlerRuns).toBe(1);
  });

  it("different nonces are different payments", () => {
    expect(paymentReplayId(new Headers({ "payment-signature": payment("0x" + "01".repeat(32)) }))).not.toBe(
      paymentReplayId(new Headers({ "payment-signature": payment("0x" + "02".repeat(32)) })),
    );
  });

  it("Solana: the transaction bytes, not the JSON around them", () => {
    const tx = Buffer.from("a solana wire transaction").toString("base64");
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64");
    const a = paymentReplayId(new Headers({ "payment-signature": enc({ x402Version: 2, accepted: { network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp" }, payload: { transaction: tx } }) }));
    const b = paymentReplayId(new Headers({ "x-payment": enc({ payload: { transaction: ` ${tx}` }, accepted: { network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp" }, x402Version: 2 }) }));
    expect(a).toMatch(/^svm:solana:5eykt4usfv8p8njdtrepy1vzqkqzkvdp:[0-9a-f]{64}$/);
    expect(b).toBe(a);
  });

  it("an undecodable header has no structured identity (the route falls back to the raw bytes)", () => {
    expect(paymentReplayId(new Headers({ "payment-signature": "not base64 json!" }))).toBeNull();
    expect(paymentReplayId(new Headers({}))).toBeNull();
  });
});
