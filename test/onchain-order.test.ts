import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { PAY_TO, USDC, PAYER, STRANGER, TX, state } = vi.hoisted(() => {
  const PAY_TO = "0x973a31858f4d2125f48c880542da11a2796f12d6";
  const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  const PAYER = "0x1111111111111111111111111111111111111111";
  const STRANGER = "0x2222222222222222222222222222222222222222";
  const TX = `0x${"ef".repeat(32)}`;
  return {
    PAY_TO,
    USDC,
    PAYER,
    STRANGER,
    TX,
    state: {
      store: new Map<string, string>(),
      paidMicro: 30_000n,
      sender: PAYER,
      to: USDC,
      blockAgeSec: 0,
      handler: vi.fn(async () => ({ verdict: "SAFE", address: PAYER })),
      txLockSpy: vi.fn(),
    },
  };
});

vi.mock("viem", async () => {
  const real = await vi.importActual<typeof import("viem")>("viem");
  const { encodeAbiParameters, pad } = real;
  return {
    ...real,
    createPublicClient: () => ({
      waitForTransactionReceipt: async () => ({
        status: "success",
        blockNumber: 10n,
        to: state.to,
        logs: [
          {
            address: USDC,
            topics: [
              "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
              pad(state.sender as `0x${string}`),
              pad(PAY_TO as `0x${string}`),
            ],
            data: encodeAbiParameters([{ type: "uint256" }], [state.paidMicro]),
          },
        ],
      }),
      getBlock: async () => ({ timestamp: BigInt(Math.floor(Date.now() / 1000) - state.blockAgeSec) }),
      verifyMessage: vi.fn(async () => false),
    }),
  };
});
vi.mock("@/lib/base-transport", () => ({ baseTransport: () => ({}) }));
vi.mock("@/lib/kv", () => ({
  kvConfigured: () => true,
  kvGet: async (k: string) => state.store.get(k) ?? null,
  kvGetResult: async (k: string) => ({ ok: true as const, value: state.store.get(k) ?? null }),
  kvSetNxResult: async (k: string) => {
    if (k.startsWith("onchain:tx:")) state.txLockSpy(k);
    if (state.store.has(k)) return "held" as const;
    state.store.set(k, "1");
    return "acquired" as const;
  },
  kvSetChecked: async (k: string, v: string) => {
    state.store.set(k, v);
    return { ok: true as const };
  },
  kvDel: async (k: string) => {
    state.store.delete(k);
  },
}));
vi.mock("@/lib/rate-limit", () => ({ clientIp: () => "1.2.3.4", rateLimitKv: async () => ({ ok: true, retryAfterMs: 0 }) }));
vi.mock("@/lib/usage", () => ({ logUsage: async () => {}, srcHash: (s: string) => s }));
vi.mock("@/lib/sample-cache", () => ({ saveSample: async () => {} }));
vi.mock("@/lib/settlement-log", () => ({ recordSettlement: async () => {} }));
vi.mock("@/lib/effective-price", () => ({ effectivePriceFor: async () => "$0.03", paramsFrom: () => ({ address: PAYER }) }));
vi.mock("@/lib/services", () => ({
  getService: (id: string) =>
    id === "token-verdict" || id === "safe-swap"
      ? { id, name: id, price: "$0.03", handler: state.handler }
      : null,
}));
vi.mock("@/lib/config", async () => {
  const real = await vi.importActual<typeof import("@/lib/config")>("@/lib/config");
  return { ...real, getSiteUrl: () => "https://402.com.tr", getConfig: () => ({ ...real.getConfig(), payTo: PAY_TO, appBuilderCode: "bc_test" }) };
});

import { POST as createOrder } from "@/app/api/onchain/order/route";
import { POST as redeemOnchain } from "@/app/api/onchain/[service]/route";

describe("Base signature-free onchain pre-order & redemption", () => {
  it("an order cannot claim a transfer older than itself, or a swap's fee transfer", async () => {
    const order = await (
      await createOrder(new NextRequest("https://402.com.tr/api/onchain/order", { method: "POST", body: JSON.stringify({ service: "token-verdict", sender: PAYER }) }))
    ).json();
    state.paidMicro = BigInt(order.exactAmountBaseUnits);
    const redeem = () =>
      redeemOnchain(
        new NextRequest(`https://402.com.tr/api/onchain/token-verdict?txHash=${TX}`, { method: "POST", headers: { "x-order-id": order.orderId, "x-order-secret": order.orderSecret } }),
        { params: Promise.resolve({ service: "token-verdict" }) },
      );
    state.blockAgeSec = 60;
    expect((await redeem()).status).toBe(401);
    state.blockAgeSec = 0;
    state.to = "0x0000000000001fF3684f28c67538d4D072C22734";
    expect((await redeem()).status).toBe(401);
    expect(state.handler).not.toHaveBeenCalled();
    state.to = USDC;
    expect((await redeem()).status).toBe(200); // neither refusal consumed the payment
  });

  it("knows every contract our swaps go through", { timeout: 30_000 }, async () => {
    const { SWAP_CONTRACTS } = await import("@/lib/settlement-guards");
    const { SWAP_TARGETS } = await import("@/lib/safe-swap");
    expect([...SWAP_CONTRACTS].sort()).toEqual([...SWAP_TARGETS].sort());
  });

  beforeEach(() => {
    state.store.clear();
    state.sender = PAYER;
    state.paidMicro = 30_000n;
    state.to = USDC;
    state.blockAgeSec = 0;
    state.handler.mockClear();
    state.txLockSpy.mockClear();
  });

  it("registers a pre-order, blocks bad orderSecret probes BEFORE touching onchain:tx:<hash>, and redeems without personal_sign", async () => {
    // 1. Register pre-order for token-verdict ($0.03 = 30,000 micro + 1..999 tag)
    const orderRes = await createOrder(
      new NextRequest("https://402.com.tr/api/onchain/order", {
        method: "POST",
        body: JSON.stringify({ service: "token-verdict", sender: PAYER, params: { address: PAYER } }),
      }),
    );
    expect(orderRes.status).toBe(200);
    const order = await orderRes.json();
    expect(order.orderId).toMatch(/^[0-9a-f]{24}$/);
    expect(order.orderSecret).toMatch(/^oos_[0-9a-f]{48}$/);
    const exactMicro = BigInt(order.exactAmountBaseUnits);
    expect(exactMicro).toBeGreaterThan(30_000n);
    expect(exactMicro).toBeLessThan(31_000n);

    // 2. Probing wrong secret returns 401 WITHOUT acquiring onchain:tx:<TX>
    const probeRes = await redeemOnchain(
      new NextRequest(`https://402.com.tr/api/onchain/token-verdict?txHash=${TX}`, {
        method: "POST",
        headers: { "x-order-id": order.orderId, "x-order-secret": "oos_" + "f".repeat(48) },
      }),
      { params: Promise.resolve({ service: "token-verdict" }) },
    );
    expect(probeRes.status).toBe(401);
    expect(state.txLockSpy).not.toHaveBeenCalled();

    // 3. Wrong service returns 400 WITHOUT acquiring onchain:tx:<TX>
    const wrongSvc = await redeemOnchain(
      new NextRequest(`https://402.com.tr/api/onchain/safe-swap?txHash=${TX}`, {
        method: "POST",
        headers: { "x-order-id": order.orderId, "x-order-secret": order.orderSecret },
      }),
      { params: Promise.resolve({ service: "safe-swap" }) },
    );
    expect(wrongSvc.status).toBe(400);
    expect(state.txLockSpy).not.toHaveBeenCalled();

    // 4. Transfer from different sender -> 401 and releases lock
    state.sender = STRANGER;
    state.paidMicro = exactMicro;
    const wrongSender = await redeemOnchain(
      new NextRequest(`https://402.com.tr/api/onchain/token-verdict?txHash=${TX}`, {
        method: "POST",
        headers: { "x-order-id": order.orderId, "x-order-secret": order.orderSecret },
      }),
      { params: Promise.resolve({ service: "token-verdict" }) },
    );
    expect(wrongSender.status).toBe(401);

    // 5. Exact transfer from registered sender -> 200 with zero personal_sign!
    state.sender = PAYER;
    state.paidMicro = exactMicro;
    const okRes = await redeemOnchain(
      new NextRequest(`https://402.com.tr/api/onchain/token-verdict?txHash=${TX}`, {
        method: "POST",
        headers: { "x-order-id": order.orderId, "x-order-secret": order.orderSecret },
      }),
      { params: Promise.resolve({ service: "token-verdict" }) },
    );
    expect(okRes.status).toBe(200);
    const body = await okRes.json();
    expect(body.paidVia).toBe("onchain");
    expect(body.data.verdict).toBe("SAFE");

    // 6. Order is single-use
    const reuse = await redeemOnchain(
      new NextRequest(`https://402.com.tr/api/onchain/token-verdict?txHash=0x${"12".repeat(32)}`, {
        method: "POST",
        headers: { "x-order-id": order.orderId, "x-order-secret": order.orderSecret },
      }),
      { params: Promise.resolve({ service: "token-verdict" }) },
    );
    expect(reuse.status).toBe(404);
  });
});
