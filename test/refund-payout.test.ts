import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { generatePrivateKey } from "viem/accounts";

/**
 * Refund payouts against the REAL burn script (fengari) and a small fake chain.
 * The credit is burned before the money moves, so a refund may be neither
 * forgotten nor paid twice, whatever fails in between.
 */
const h = vi.hoisted(() => ({
  redis: null as any,
  chain: null as any,
  alerts: [] as string[],
  cleared: 0,
  saveFails: false,
  evalReplyLost: false,
}));
vi.mock("@/lib/kv", async () => {
  const { LuaRedis, kvBackedBy } = await import("./helpers/lua-redis");
  h.redis = new LuaRedis();
  const kv = kvBackedBy(h.redis);
  return {
    ...kv,
    kvGetResult: async (k: string) => ({ ok: true, value: await kv.kvGet(k) }),
    kvSetNxResult: async (k: string, ttl: number) => ((await kv.kvSetNx(k, ttl)) ? "acquired" : "held"),
    kvSetChecked: async (k: string, v: string, ttl?: number) => (h.saveFails ? { ok: false } : kv.kvSetChecked(k, v, ttl)),
    kvEval: async (s: string, k: string[], a: (string | number)[]) => {
      const r = await kv.kvEval(s, k, a);
      return h.evalReplyLost && s.includes("minRefund") ? null : r;
    },
  };
});
vi.mock("@/lib/alert-owner", () => ({
  alertOwner: async (_k: string, t: string) => void h.alerts.push(t),
  clearAlert: async () => void h.cleared++,
}));
vi.mock("viem", async (orig) => ({ ...(await orig<typeof import("viem")>()), createPublicClient: () => h.chain.client() }));

import { FakeRefundChain } from "./helpers/fake-refund-chain";
import { refundByToken, recordCreditPurchaseMeta, getRefundStatus } from "@/lib/credit-refund";
import { mintCredits } from "@/lib/credits";
import { LEGACY_PENDING_LIST, PENDING_REFUNDS_SET, processRefund, publicRefund, refundKey, sweepRefunds } from "@/lib/refund-payout";

const PAYER = "0x" + "ab".repeat(20);
const MIN = 60_000;
let chain: FakeRefundChain;

async function pack(usd = 5) {
  const m = await mintCredits(usd * 100, usd);
  await recordCreditPurchaseMeta(m.creditToken, { paidCents: usd * 100, mintedCents: usd * 100, payer: PAYER, network: "eip155:8453", asset: "USDC", verified: true });
  return m.creditToken;
}
const unpaid = () => h.redis.command(["SMEMBERS", PENDING_REFUNDS_SET]) as string[];
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  h.redis.reset();
  h.chain = chain = new FakeRefundChain();
  h.alerts = [];
  h.cleared = 0;
  h.saveFails = h.evalReplyLost = false;
  process.env.REFUND_WALLET_PRIVATE_KEY = generatePrivateKey();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  delete process.env.REFUND_WALLET_PRIVATE_KEY;
});

describe("refund payout", () => {
  it("is 'sent' only once the receipt confirms it", async () => {
    chain.autoMine = false;
    const token = await pack();
    vi.useRealTimers(); // the confirmation wait needs a moving clock
    const { burnHandleForRefund } = await import("@/lib/credit-refund");
    const { creditHandle } = await import("@/lib/credits");
    const rec = await burnHandleForRefund(creditHandle(token), null, 0);
    expect(rec.status).toBe("submitted");
    expect(unpaid()).toEqual([rec.refundId]);

    chain.mine();
    const r = await sweepRefunds();
    expect(r).toMatchObject({ ok: true, paid: 1, pending: 0, stuck: [] });
    expect((await getRefundStatus(rec.refundId))!.status).toBe("sent");
    expect(unpaid()).toEqual([]);
    expect(chain.paid).toEqual([{ token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", to: PAYER, amount: 5_000_000n }]);
    expect(h.cleared).toBe(1);
  });

  it("retries a refund that found the wallet empty, once it is funded", async () => {
    chain.balance = 0n;
    const rec = await refundByToken(await pack());
    expect(rec.status).toBe("queued");
    chain.balance = 100_000_000n;
    await sweepRefunds();
    await sweepRefunds();
    expect(chain.paid).toHaveLength(1);
  });

  it("does not pay twice when the broadcast landed but the reply was lost", async () => {
    chain.mode = "lost-reply";
    const rec = await refundByToken(await pack());
    expect(rec.status).toBe("submitted");
    chain.mode = "ok";
    await sweepRefunds();
    await sweepRefunds();
    expect(chain.paid).toHaveLength(1);
    expect((await getRefundStatus(rec.refundId))!.status).toBe("sent");
  });

  it("sends the same signed bytes again when the first broadcast was dropped", async () => {
    chain.mode = "drop";
    await refundByToken(await pack());
    chain.mode = "ok";
    await sweepRefunds();
    expect(new Set(chain.broadcasts).size).toBe(1);
    expect(chain.paid).toHaveLength(1);
  });

  it("bumps the fee on the same nonce when it stays unmined, so only one can land", async () => {
    chain.autoMine = false;
    const { burnHandleForRefund } = await import("@/lib/credit-refund");
    const { creditHandle } = await import("@/lib/credits");
    const rec = await burnHandleForRefund(creditHandle(await pack()), null, 0);
    later(21 * MIN);
    await processRefund(rec.refundId);
    expect(new Set(chain.broadcasts).size).toBe(2);
    expect(chain.mempool).toHaveLength(1);
    chain.mine();
    await processRefund(rec.refundId);
    expect(chain.paid).toHaveLength(1);
    expect((await getRefundStatus(rec.refundId))!.status).toBe("sent");
  });

  it("uses a new nonce only after another transaction has held the old one for a while", async () => {
    chain.mode = "drop";
    const rec = await refundByToken(await pack());
    chain.mode = "ok";
    chain.baseNonce = 1; // something else from the refund wallet took nonce 0
    await processRefund(rec.refundId);
    await processRefund(rec.refundId);
    expect(chain.paid).toHaveLength(0);
    later(11 * MIN);
    await processRefund(rec.refundId, 1);
    expect(chain.paid).toHaveLength(1);
  });

  it("never signs again while the old attempt's receipt cannot be read", async () => {
    chain.mode = "lost-reply";
    const rec = await refundByToken(await pack());
    chain.mode = "ok";
    chain.receiptError = true;
    later(60 * MIN);
    await processRefund(rec.refundId);
    expect(chain.broadcasts).toHaveLength(1);
  });

  it("never broadcasts a transfer it could not save first", async () => {
    const token = await pack();
    h.saveFails = true;
    await refundByToken(token);
    expect(chain.broadcasts).toHaveLength(0);
    h.saveFails = false;
    await sweepRefunds();
    expect(chain.paid).toHaveLength(1);
  });

  it("stops after repeated reverts and tells the owner", async () => {
    chain.nextStatus = "reverted";
    const rec = await refundByToken(await pack(), null);
    for (let i = 0; i < 8; i++) await processRefund(rec.refundId);
    expect(chain.mined).toHaveLength(3);
    await sweepRefunds();
    expect(h.alerts[0]).toContain(rec.refundId);
  });

  it("pays concurrent refunds once each", async () => {
    const tokens = [await pack(1), await pack(2), await pack(3)];
    await Promise.all(tokens.map((t) => refundByToken(t)));
    await Promise.all([sweepRefunds(), sweepRefunds()]);
    await sweepRefunds();
    expect(chain.paid.map((p) => p.amount).sort()).toEqual([1_000_000n, 2_000_000n, 3_000_000n]);
    expect(unpaid()).toEqual([]);
  });

  it("still pays when the burn ran but its reply was lost", async () => {
    h.evalReplyLost = true;
    const rec = await refundByToken(await pack());
    expect(rec).toMatchObject({ status: "sent", refundedCents: 500, refundedUsd: 5 });
    expect(chain.paid).toHaveLength(1);
  });

  it("alerts when a refund is unpaid for over an hour, also with no wallet key", async () => {
    delete process.env.REFUND_WALLET_PRIVATE_KEY;
    const rec = await refundByToken(await pack());
    await sweepRefunds();
    expect(h.alerts).toHaveLength(0);
    later(61 * MIN);
    expect((await sweepRefunds()).stuck).toEqual([rec.refundId]);
    expect(h.alerts[0]).toContain("REFUND_WALLET_PRIVATE_KEY not set");
  });

  it("never auto-pays an old queued record, which may hide a broadcast; it alerts instead", async () => {
    const id = "crf_" + "1".repeat(24);
    const old = { refundId: id, status: "queued", recipient: PAYER, originNetwork: "eip155:8453", payoutNetwork: "eip155:8453", asset: "USDC", refundedCents: 100, txHash: null, createdAt: new Date().toISOString() };
    h.redis.command(["SET", refundKey(id), JSON.stringify(old)]);
    h.redis.command(["LPUSH", LEGACY_PENDING_LIST, id]);
    expect((await sweepRefunds()).stuck).toEqual([id]);
    expect(chain.broadcasts).toHaveLength(0);
    expect(h.alerts[0]).toContain("by hand");
  });

  it("does not expose the signed transaction to callers", async () => {
    chain.mode = "drop";
    const rec = await refundByToken(await pack());
    expect(rec.attempt?.raw).toBeTruthy();
    expect(JSON.stringify(publicRefund(rec))).not.toContain(rec.attempt!.raw);
    expect(publicRefund(rec)).not.toHaveProperty("lastError");
  });
});
