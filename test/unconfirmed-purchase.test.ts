import { describe, it, expect, vi, beforeEach } from "vitest";
import { encodeAbiParameters, pad } from "viem";

/** Real scripts (fengari), fake chain: was the USDC paid although the settlement "failed"? */
const PAY_TO = "0x973a31858f4d2125f48c880542da11a2796f12d6";
const PAYER = "0x" + "ab".repeat(20);
const NONCE = "0x" + "07".repeat(32);
const TX = "0x" + "cd".repeat(32);
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const h = vi.hoisted(() => ({
  redis: null as any,
  used: false,
  headTs: 0,
  logs: true,
  paidMicro: 5_000_000n,
  rpcDown: false,
  alerts: [] as string[],
  settled: [] as { tx: string }[],
}));
vi.mock("@/lib/kv", async () => {
  const { LuaRedis, kvBackedBy } = await import("./helpers/lua-redis");
  h.redis = new LuaRedis();
  const kv = kvBackedBy(h.redis);
  return { ...kv, kvGetResult: async (k: string) => ({ ok: true, value: await kv.kvGet(k) }) };
});
vi.mock("@/lib/config", async (o) => ({ ...(await o<typeof import("@/lib/config")>()), getConfig: () => ({ payTo: PAY_TO, ownWallets: [] }) }));
vi.mock("@/lib/alert-owner", () => ({ alertOwner: async (_k: string, t: string) => void h.alerts.push(t), clearAlert: async () => {} }));
vi.mock("@/lib/settlement-log", () => ({ recordSettlement: async (s: { tx: string }) => void h.settled.push(s) }));
vi.mock("viem", async (o) => ({
  ...(await o<typeof import("viem")>()),
  createPublicClient: () => ({
    getBlock: async () => {
      if (h.rpcDown) throw new Error("rpc down");
      return { number: 50_000_000n, timestamp: BigInt(h.headTs) };
    },
    readContract: async () => h.used,
    getLogs: async () => (h.logs ? [{ transactionHash: TX }] : []),
    getTransactionReceipt: async () => ({
      status: "success",
      logs: [{ address: USDC, topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", pad(PAYER as `0x${string}`), pad(PAY_TO as `0x${string}`)], data: encodeAbiParameters([{ type: "uint256" }], [h.paidMicro]) }],
    }),
  }),
}));

import { closePurchase, holdUnconfirmed, purchaseFromHeaders, reconcilePurchases } from "@/lib/unconfirmed-purchase";
import { recoverCredits } from "@/lib/credits";

const now = () => Math.floor(Date.now() / 1000);
const headers = (over: Record<string, unknown> = {}, accepted: Record<string, unknown> = {}) =>
  new Headers({
    "payment-signature": Buffer.from(
      JSON.stringify({ x402Version: 2, accepted: { network: "eip155:8453", asset: USDC, ...accepted }, payload: { authorization: { from: PAYER, to: PAY_TO, value: "5000000", nonce: NONCE, validBefore: String(now() + 300) }, ...over } }),
    ).toString("base64"),
  });
const hold = async () => {
  const p = purchaseFromHeaders(headers(), "5", PAYER)!;
  expect(await holdUnconfirmed(p)).toBe(true);
  return p.id;
};

beforeEach(() => {
  h.redis.reset();
  Object.assign(h, { used: false, headTs: now(), logs: true, paidMicro: 5_000_000n, rpcDown: false, alerts: [], settled: [] });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("unconfirmed credit purchases", () => {
  it("grants the pack once when the USDC did move, and the paying wallet can recover it", async () => {
    const id = await hold();
    h.used = true;
    const runs = await Promise.all([reconcilePurchases(), reconcilePurchases()]);
    expect(runs.flatMap((r) => r.granted)).toEqual([id]);
    expect((await reconcilePurchases()).granted).toEqual([]);
    expect(h.settled).toHaveLength(1);
    expect((await recoverCredits(PAYER)).recoveredCents).toBe(550);
    // The same payment reported as failed again is not granted twice.
    await hold();
    expect((await reconcilePurchases()).granted).toEqual([]);
    expect((await recoverCredits(PAYER)).recoveredCents).toBe(550);
  });

  it("waits while the authorization can still land, then drops it once expired unused", async () => {
    await hold();
    expect(await reconcilePurchases()).toMatchObject({ open: 1, dropped: 0 });
    h.headTs = now() + 300 + 121;
    expect(await reconcilePurchases()).toMatchObject({ open: 0, dropped: 1, granted: [] });
    expect((await recoverCredits(PAYER)).recoveredCents).toBe(0);
  });

  it("grants nothing for a payment that settled normally", async () => {
    const id = await hold();
    h.used = true;
    await closePurchase(id);
    expect((await reconcilePurchases()).granted).toEqual([]);
    h.redis.reset();
    await hold();
    h.redis.command(["SET", `settlement:tx:${TX}`, "buy-credits"]);
    expect(await reconcilePurchases()).toMatchObject({ granted: [], dropped: 1 });
  });

  it("grants nothing when the transfer was smaller than the pack's price", async () => {
    await hold();
    h.used = true;
    h.paidMicro = 250_000n;
    expect(await reconcilePurchases()).toMatchObject({ granted: [], dropped: 1 });
  });

  it("keeps the record when the chain cannot be read", async () => {
    const id = await hold();
    h.used = h.rpcDown = true;
    expect(await reconcilePurchases()).toMatchObject({ ok: false, open: 1, granted: [] });
    h.rpcDown = false;
    expect((await reconcilePurchases()).granted).toEqual([id]);
  });

  it("asks a person about a spent nonce with no payment, and about other payment types", async () => {
    await hold();
    h.used = true;
    h.logs = false;
    expect((await reconcilePurchases()).manual).toHaveLength(1);
    for (const p of [purchaseFromHeaders(headers({ permit2Authorization: { from: PAYER, nonce: "9" } }), "5", PAYER)!, purchaseFromHeaders(headers({}, { network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp" }), "5", PAYER)!]) {
      expect(p.auth).toBeNull();
      await holdUnconfirmed(p);
    }
    const r = await reconcilePurchases();
    expect(r.manual).toHaveLength(3);
    expect(r.granted).toEqual([]);
    expect(h.alerts.at(-1)).toContain("checked by hand");
  });
});

describe("the cron route", () => {
  it("needs the cron secret and reports what it did", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    const { GET } = await import("@/app/api/cron/unconfirmed-credits/route");
    const { NextRequest } = await import("next/server");
    const call = (auth: string) => GET(new NextRequest("http://x/api/cron/unconfirmed-credits", { headers: { authorization: auth } }));
    expect((await call("Bearer nope")).status).toBe(401);
    const id = await hold();
    h.used = true;
    const res = await call("Bearer s3cret");
    expect(res.status).toBe(200);
    expect((await res.json()).granted).toEqual([id]);
    vi.unstubAllEnvs();
  });
});
