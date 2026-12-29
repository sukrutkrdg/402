import { describe, it, expect, vi, beforeEach } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

vi.mock("server-only", () => ({}));

/**
 * In-memory Redis simulator for testing BURN_FOR_REFUND_LUA, recoverCredits
 * principal conservation, Fleet child protection, and POST/GET /api/credits/refund.
 */
const { store, sets, lists, hashes, kvMock, chainMock, rlMock } = vi.hoisted(() => {
  const store = new Map<string, string>();
  const sets = new Map<string, Set<string>>();
  const lists = new Map<string, string[]>();
  const hashes = new Map<string, Map<string, string>>();

  const kvMock = {
    kvConfigured: vi.fn(() => true),
    kvGet: vi.fn(async (k: string) => store.get(k) ?? null),
    kvGetResult: vi.fn(async (k: string) => ({ ok: true as const, value: store.get(k) ?? null })),
    kvGetNumber: vi.fn(async (k: string) => parseInt(store.get(k) ?? "0", 10) || 0),
    kvSet: vi.fn(async (k: string, v: string) => {
      store.set(k, v);
    }),
    kvSetChecked: vi.fn(async (k: string, v: string) => {
      store.set(k, v);
      return { ok: true as const };
    }),
    kvSetNxResult: vi.fn(async (k: string) => {
      if (store.has(k)) return "held" as const;
      store.set(k, "1");
      return "acquired" as const;
    }),
    kvDel: vi.fn(async (k: string) => {
      store.delete(k);
    }),
    kvIncrBy: vi.fn(async (k: string, by: number): Promise<number | null> => {
      const next = (parseInt(store.get(k) ?? "0", 10) || 0) + by;
      store.set(k, String(next));
      return next;
    }),
    kvDecrBy: vi.fn(async (k: string, by: number) => {
      const next = (parseInt(store.get(k) ?? "0", 10) || 0) - by;
      store.set(k, String(next));
      return next;
    }),
    kvIncrByOnce: vi.fn(),
    kvLPush: vi.fn(async (k: string, v: string) => {
      const arr = lists.get(k) ?? [];
      arr.unshift(v);
      lists.set(k, arr);
    }),
    kvLRange: vi.fn(async (k: string, start: number, stop: number) => (lists.get(k) ?? []).slice(start, stop + 1)),
    kvSAdd: vi.fn(async (k: string, member: string) => {
      const s = sets.get(k) ?? new Set<string>();
      s.add(member);
      sets.set(k, s);
      return 1;
    }),
    kvSRem: vi.fn(async (k: string, member: string) => {
      sets.get(k)?.delete(member);
      return 1;
    }),
    kvSMembers: vi.fn(async (k: string) => [...(sets.get(k) ?? [])]),
    kvExpire: vi.fn(async () => {}),
    kvPipeline: vi.fn(async () => [86400]),
    kvEval: vi.fn(async (script: string, keys: string[], argv: (string | number)[]) => {
      // 1. assertNotChildToken: HGET fleet:child:<handle> parent
      if (script.includes("HGET") && script.includes("'parent'")) {
        return hashes.get(keys[0])?.get("parent") ?? null;
      }
      // 2. READ_LIVE_BALANCE_LUA
      if (script.includes("return {bal - math.ceil(frac / 10), frac}")) {
        const raw = store.get(keys[0]);
        if (raw === undefined) return [-1, 0];
        const bal = parseInt(raw, 10) || 0;
        const frac = parseInt(store.get(keys[1]) ?? "0", 10) || 0;
        return [bal - Math.ceil(frac / 10), frac];
      }
      // 3. BURN_FOR_REFUND_LUA
      if (script.includes("local minRefund = tonumber(ARGV[3])")) {
        const raw = store.get(keys[0]);
        if (raw === undefined) return [-2, 0, 0];
        const bal = parseInt(raw, 10) || 0;
        const frac = parseInt(store.get(keys[1]) ?? "0", 10) || 0;
        const spendable = bal - Math.ceil(frac / 10);
        if (spendable <= 0) return [-2, 0, 0];
        const paid = Number(argv[0]) || 0;
        const minted = Math.max(paid, Number(argv[1]) || 0);
        const minRefund = Number(argv[2]) || 10;
        const spent = Math.max(0, minted - spendable);
        const refundable = Math.min(spendable, Math.max(0, paid - spent));
        if (refundable < minRefund) return [-1, spendable, refundable];
        store.delete(keys[0]);
        store.delete(keys[1]);
        store.delete(keys[2]);
        sets.get(keys[3])?.delete(keys[0]);
        store.set(keys[4], String((parseInt(store.get(keys[4]) ?? "0", 10) || 0) - refundable));
        store.set(keys[5], String((parseInt(store.get(keys[5]) ?? "0", 10) || 0) - spendable));
        store.set(keys[6], `${argv[3]},"refundedCents":${refundable},"burnedCreditCents":${spendable},"spentCreditCents":${spent}}`);
        sets.set(keys[7], (sets.get(keys[7]) ?? new Set<string>()).add(String(argv[5])));
        return [refundable, spendable, spent];
      }
      // 4. recoverCredits scripts
      if (script === "return redis.call('SMEMBERS', KEYS[1])") return [...(sets.get(keys[0]) ?? [])];
      if (script === "return redis.call('GET', KEYS[1]) or '0'") return store.get(keys[0]) ?? "0";
      if (script.startsWith("local out = {}")) return keys.map((k) => store.get(k) ?? "");
      if (script.includes("local total, merged, principal")) {
        // RECOVER_LUA itself runs in credit-recovery.test.ts; this keeps its result for the refund quote.
        let [total, merged, principal] = [0, 0, 0];
        for (let i = 0; i < (keys.length - 3) / 2; i++) {
          const [k, meta] = [keys[3 + i * 2], keys[4 + i * 2]];
          const bal = parseInt(store.get(k) ?? "0", 10) || 0;
          if (bal > 0) {
            const [paid, minted] = [Number(argv[2 + i * 2]), Number(argv[3 + i * 2])];
            total += bal;
            merged++;
            if (paid > 0) principal += Math.min(bal, Math.max(0, paid - Math.max(0, minted - bal)));
            store.delete(k);
            store.delete(meta);
          }
          sets.get(keys[0])?.delete(k);
        }
        if (total <= 0) return [0, 0];
        store.set(keys[1], String(total));
        sets.get(keys[0])?.add(keys[1]);
        if (principal > 0) store.set(keys[2], `${argv[1]},"paidCents":${principal},"mintedCents":${total}}`);
        return [total, merged];
      }
      if (script.includes("SMEMBERS")) return [...(sets.get(keys[0]) ?? [])];
      if (script.includes("DEL")) {
        store.delete(keys[0]);
        return 1;
      }
      return null;
    }),
  };

  const chainMock = { chain: null as unknown as import("./helpers/fake-refund-chain").FakeRefundChain };
  const rlMock = vi.fn(async () => ({ ok: true, retryAfterMs: 0 }));

  return { store, sets, lists, hashes, kvMock, chainMock, rlMock };
});

vi.mock("@/lib/kv", () => kvMock);
vi.mock("@/lib/rate-limit", () => ({ clientIp: () => "1.2.3.4", rateLimitKv: rlMock }));
vi.mock("@/lib/config", async (orig) => ({
  ...(await orig<typeof import("@/lib/config")>()),
  USDC_BASE: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  getSiteUrl: () => "https://402.com.tr",
}));
vi.mock("viem", async (orig) => {
  const real = await orig<typeof import("viem")>();
  return {
    ...real,
    createPublicClient: () => ({
      ...chainMock.chain.client(),
      verifyMessage: (a: Parameters<typeof real.verifyMessage>[0]) => real.verifyMessage(a),
    }),
  };
});

import { FakeRefundChain } from "./helpers/fake-refund-chain";
import { listPendingRefunds } from "@/lib/refund-payout";
import {
  computeRefundQuote,
  creditRefundMessage,
  recordCreditPurchaseMeta,
  quoteTokenRefund,
} from "@/lib/credit-refund";
import { creditHandle, debitCredit, linkCreditOwner, mintCredits, recoverCredits } from "@/lib/credits";

describe("computeRefundQuote — bonus conservation math", () => {
  it("never refunds promotional bonus or signature-free +1c tag bonus as cash", () => {
    // $1 pack (no bonus): 100c paid, 100c minted, 36c spent -> 64c refundable
    expect(computeRefundQuote({ paidCents: 100, mintedCents: 100, spendableCents: 64 })).toEqual({
      paidCents: 100,
      mintedCents: 100,
      spendableCents: 64,
      spentCreditCents: 36,
      refundableCents: 64,
      bonusCancelledCents: 0,
    });

    // $20 pack (+20% bonus): 2000c paid, 2400c minted
    // Unspent -> $20.00 refundable, $4.00 bonus cancelled
    expect(computeRefundQuote({ paidCents: 2000, mintedCents: 2400, spendableCents: 2400 })).toMatchObject({
      refundableCents: 2000,
      bonusCancelledCents: 400,
    });
    // Spent $6.00 of calls (1800c left) -> $14.00 refundable ($20 - $6)
    expect(computeRefundQuote({ paidCents: 2000, mintedCents: 2400, spendableCents: 1800 })).toMatchObject({
      spentCreditCents: 600,
      refundableCents: 1400,
      bonusCancelledCents: 400,
    });
    // Spent $21.00 of calls (300c bonus left) -> $0.00 refundable (already consumed >$20 paid)
    expect(computeRefundQuote({ paidCents: 2000, mintedCents: 2400, spendableCents: 300 })).toMatchObject({
      spentCreditCents: 2100,
      refundableCents: 0,
      bonusCancelledCents: 300,
    });

    // Signature-free pre-order: $5.004821 paid -> paidCents=500, mintedCents=551 -> max refundable is 500c ($5.00)
    expect(computeRefundQuote({ paidCents: 500, mintedCents: 551, spendableCents: 551 })).toMatchObject({
      refundableCents: 500,
      bonusCancelledCents: 51,
    });
  });
});

describe("GET & POST /api/credits/refund", () => {
  const buyer = privateKeyToAccount(generatePrivateKey());

  beforeEach(() => {
    store.clear();
    sets.clear();
    lists.clear();
    hashes.clear();
    chainMock.chain = new FakeRefundChain();
    delete process.env.REFUND_WALLET_PRIVATE_KEY;
    vi.clearAllMocks();
    kvMock.kvConfigured.mockReturnValue(true);
    rlMock.mockResolvedValue({ ok: true, retryAfterMs: 0 });
  });

  async function seedPack(opts: {
    paidUsd: number;
    credits: number;
    network: "eip155:1" | "eip155:8453";
    asset?: "USDC" | "USDT";
    payer?: string;
  }) {
    const payer = (opts.payer ?? buyer.address).toLowerCase();
    const m = await mintCredits(opts.credits, opts.paidUsd);
    await linkCreditOwner(payer, m.creditToken);
    await recordCreditPurchaseMeta(m.creditToken, {
      paidCents: Math.round(opts.paidUsd * 100),
      mintedCents: opts.credits,
      payer,
      network: opts.network,
      asset: opts.asset ?? "USDC",
      verified: true,
    });
    return m.creditToken;
  }

  it("quotes non-destructively and burns + queues refund via parent x-credit-token (zero signature)", async () => {
    const token = await seedPack({ paidUsd: 5, credits: 550, network: "eip155:1", asset: "USDT" });
    await debitCredit(token, 120); // spent $1.20 -> 430c spendable, 380c ($3.80) refundable principal

    const { GET, POST } = await import("@/app/api/credits/refund/route");
    const { NextRequest } = await import("next/server");

    // 1. Public docs without token
    const docsRes = await GET(new NextRequest("https://402.com.tr/api/credits/refund"));
    expect(docsRes.status).toBe(200);
    expect((await docsRes.json()).fleetNote).toContain("100%");

    // 2. Non-destructive quote with x-credit-token
    const quoteRes = await GET(
      new NextRequest("https://402.com.tr/api/credits/refund", { headers: { "x-credit-token": token } }),
    );
    expect(quoteRes.status).toBe(200);
    const quote = await quoteRes.json();
    expect(quote).toMatchObject({
      eligible: true,
      recipient: buyer.address.toLowerCase(),
      originNetwork: "eip155:1",
      payoutNetwork: "eip155:1",
      asset: "USDT",
      paidUsd: 5,
      mintedCreditUsd: 5.5,
      spentCreditUsd: 1.2,
      spendableCreditUsd: 4.3,
      refundableUsd: 3.8,
      bonusNonCashUsd: 0.5,
    });

    // 3. Burn & queue refund (no REFUND_WALLET_PRIVATE_KEY set -> status: "queued")
    const postRes = await POST(
      new NextRequest("https://402.com.tr/api/credits/refund", {
        method: "POST",
        headers: { "x-credit-token": token },
      }),
    );
    expect(postRes.status).toBe(200);
    const refund = await postRes.json();
    expect(refund).toMatchObject({
      status: "queued",
      recipient: buyer.address.toLowerCase(),
      payoutNetwork: "eip155:1",
      asset: "USDT",
      refundedCents: 380,
      refundedUsd: 3.8,
    });

    // Token is now dead (cannot spend or double-refund)
    expect((await debitCredit(token, 4)).ok).toBe(false);
    const secondTry = await POST(
      new NextRequest("https://402.com.tr/api/credits/refund", {
        method: "POST",
        headers: { "x-credit-token": token },
      }),
    );
    expect(secondTry.status).toBe(404);

    // Liability ledger decremented by refundable principal (380c) and burned credit (430c)
    expect(store.get("credits:paid:cents")).toBe("120");
    expect(store.get("credits:minted:cents")).toBe("120");

    // Pending refunds list & GET ?refundId=...
    const pending = await listPendingRefunds();
    expect(pending.map((p) => p.refundId)).toContain(refund.refundId);
    const statusRes = await GET(new NextRequest(`https://402.com.tr/api/credits/refund?refundId=${refund.refundId}`));
    expect(statusRes.status).toBe(200);
    expect((await statusRes.json()).refundedUsd).toBe(3.8);
  }, 60_000);

  it("auto-sends on-chain ERC-20 transfer when REFUND_WALLET_PRIVATE_KEY is configured", async () => {
    process.env.REFUND_WALLET_PRIVATE_KEY = generatePrivateKey();
    const token = await seedPack({ paidUsd: 1, credits: 100, network: "eip155:8453" });
    await debitCredit(token, 20); // 80c left

    const { POST } = await import("@/app/api/credits/refund/route");
    const { NextRequest } = await import("next/server");
    const res = await POST(
      new NextRequest("https://402.com.tr/api/credits/refund", {
        method: "POST",
        headers: { "x-credit-token": token },
      }),
    );
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.status).toBe("sent");
    expect(j.txHash).toBe(chainMock.chain.mined[0].hash);
    expect(j).not.toHaveProperty("attempt");
    expect(chainMock.chain.paid).toEqual([
      {
        token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        to: buyer.address.toLowerCase(),
        amount: 800_000n,
      },
    ]);
  });

  it("authenticates by paying-wallet signature (even without ck_ token) and blocks signature replay", async () => {
    await seedPack({ paidUsd: 5, credits: 550, network: "eip155:8453" });
    const { POST } = await import("@/app/api/credits/refund/route");
    const { NextRequest } = await import("next/server");

    const issuedAt = new Date().toISOString();
    const stranger = privateKeyToAccount(generatePrivateKey());
    const badSig = await stranger.signMessage({ message: creditRefundMessage(buyer.address, issuedAt) });
    const badRes = await POST(
      new NextRequest("https://402.com.tr/api/credits/refund", {
        method: "POST",
        body: JSON.stringify({ address: buyer.address, issuedAt, signature: badSig }),
      }),
    );
    expect(badRes.status).toBe(401);

    const goodSig = await buyer.signMessage({ message: creditRefundMessage(buyer.address, issuedAt) });
    const okRes = await POST(
      new NextRequest("https://402.com.tr/api/credits/refund", {
        method: "POST",
        body: JSON.stringify({ address: buyer.address, issuedAt, signature: goodSig }),
      }),
    );
    expect(okRes.status).toBe(200);
    const j = await okRes.json();
    expect(j.totalRefundedUsd).toBe(5);
    expect(j.tokensRefunded).toBe(1);

    // Replaying the same signature returns 409
    const replayRes = await POST(
      new NextRequest("https://402.com.tr/api/credits/refund", {
        method: "POST",
        body: JSON.stringify({ address: buyer.address, issuedAt, signature: goodSig }),
      }),
    );
    expect(replayRes.status).toBe(409);
  });

  it("rejects Fleet child tokens with 403 and enforces cross-chain minimum rules without burning below-minimum balances", async () => {
    // 1. Fleet child token cannot burn parent balance
    const childToken = "ck_" + "c".repeat(36);
    hashes.set(`fleet:child:${creditHandle(childToken)}`, new Map([["parent", "deadbeef".repeat(3)]]));
    const { POST } = await import("@/app/api/credits/refund/route");
    const { NextRequest } = await import("next/server");
    const childRes = await POST(
      new NextRequest("https://402.com.tr/api/credits/refund", {
        method: "POST",
        headers: { "x-credit-token": childToken },
      }),
    );
    expect(childRes.status).toBe(403);

    // 2. Ethereum purchase with $0.60 remaining (< $1.00 L1 minimum): preserved on eip155:1, refundable on Base to same 0x wallet
    const ethToken = await seedPack({ paidUsd: 1, credits: 100, network: "eip155:1" });
    await debitCredit(ethToken, 40); // 60c left
    const tooSmallEth = await POST(
      new NextRequest("https://402.com.tr/api/credits/refund", {
        method: "POST",
        headers: { "x-credit-token": ethToken },
      }),
    );
    expect(tooSmallEth.status).toBe(400);
    // Token is STILL alive and spendable!
    expect((await quoteTokenRefund(ethToken)).spendableCreditUsd).toBe(0.6);

    // Opting into Base USDC payout for the same 0x wallet succeeds down to $0.10
    const baseOptIn = await POST(
      new NextRequest("https://402.com.tr/api/credits/refund", {
        method: "POST",
        headers: { "x-credit-token": ethToken },
        body: JSON.stringify({ payoutNetwork: "eip155:8453" }),
      }),
    );
    expect(baseOptIn.status).toBe(200);
    expect((await baseOptIn.json()).payoutNetwork).toBe("eip155:8453");

    // 3. Base purchase cannot demand Ethereum L1 payout
    const baseToken = await seedPack({ paidUsd: 5, credits: 550, network: "eip155:8453" });
    const crossUpgrade = await POST(
      new NextRequest("https://402.com.tr/api/credits/refund", {
        method: "POST",
        headers: { "x-credit-token": baseToken },
        body: JSON.stringify({ payoutNetwork: "eip155:1" }),
      }),
    );
    expect(crossUpgrade.status).toBe(400);
  });

  it("conserves paid principal across recoverCredits (never lets a $250 pack recover into a $375 cash refund)", async () => {
    const orig = await seedPack({ paidUsd: 250, credits: 37500, network: "eip155:1" });
    await debitCredit(orig, 1000); // spent $10 -> 36500c ($365) credit left, 24000c ($240) principal left

    const rec = await recoverCredits(buyer.address);
    expect(rec.recoveredCents).toBe(36500);
    const newToken = rec.minted!.creditToken;

    const quote = await quoteTokenRefund(newToken);
    expect(quote.spendableCreditUsd).toBe(365);
    expect(quote.refundableUsd).toBe(240); // $250 - $10 = $240, NEVER $365!
    expect(quote.bonusNonCashUsd).toBe(125);
  });

  it("preserves the balance and purchase metadata if recovery cannot reach storage", async () => {
    const orig = await seedPack({ paidUsd: 20, credits: 2400, network: "eip155:1" });
    const origHandle = creditHandle(orig);
    kvMock.kvEval.mockImplementationOnce(async () => null);

    await expect(recoverCredits(buyer.address)).rejects.toThrow(/retry/i);

    // Original token still has both its balance and its refund metadata intact
    const quote = await quoteTokenRefund(orig);
    expect(quote.spendableCreditUsd).toBe(24);
    expect(quote.refundableUsd).toBe(20);
    expect(store.has(`credit:${origHandle}:meta`)).toBe(true);
  });
});
