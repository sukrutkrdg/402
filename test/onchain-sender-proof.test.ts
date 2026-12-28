import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * The on-chain rail serves a report for a USDC transfer's txHash. The hash is
 * public once broadcast and payTo is published, so a watcher could redeem a
 * stranger's payment first. Only a redemption signed by the Transfer's sender
 * is served; anything else is refused WITHOUT consuming the payment, so the
 * real payer can still redeem it.
 */

const PAY_TO = "0x973a31858f4d2125f48c880542da11a2796f12d6";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const PAYER = "0x1111111111111111111111111111111111111111";
const TX = `0x${"ab".repeat(32)}`;
const SIG = `0x${"cd".repeat(65)}`;

const h = vi.hoisted(() => ({
  verifyMessage: vi.fn(),
  kvDel: vi.fn(),
  kvSet: vi.fn(async () => ({ ok: true })),
  handler: vi.fn(),
  txTo: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" as string,
}));

vi.mock("viem", async () => {
  const real = await vi.importActual<typeof import("viem")>("viem");
  const { encodeAbiParameters, pad } = real;
  return {
    ...real,
    createPublicClient: () => ({
      waitForTransactionReceipt: async () => ({
        status: "success",
        blockNumber: 1n,
        to: h.txTo,
        logs: [
          {
            address: USDC,
            topics: [
              "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
              pad(PAYER as `0x${string}`),
              pad(PAY_TO as `0x${string}`),
            ],
            data: encodeAbiParameters([{ type: "uint256" }], [1_000_000n]),
          },
        ],
      }),
      getBlock: async () => ({ timestamp: BigInt(Math.floor(Date.now() / 1000)) }),
      verifyMessage: h.verifyMessage,
    }),
  };
});
vi.mock("@/lib/base-transport", () => ({ baseTransport: () => ({}) }));
vi.mock("@/lib/kv", () => ({ kvSetNx: async () => true, kvSetNxResult: async () => "acquired", kvDel: h.kvDel, kvSetChecked: h.kvSet }));
vi.mock("@/lib/rate-limit", () => ({ clientIp: () => "1.2.3.4", rateLimitKv: async () => ({ ok: true }) }));
vi.mock("@/lib/usage", () => ({ logUsage: async () => {}, srcHash: (s: string) => s }));
vi.mock("@/lib/sample-cache", () => ({ saveSample: async () => {} }));
vi.mock("@/lib/effective-price", () => ({ effectivePriceFor: async () => "$0.01", paramsFrom: () => ({}) }));
vi.mock("@/lib/services", () => ({ getService: () => ({ id: "token-verdict", handler: h.handler }) }));
vi.mock("@/lib/config", async () => {
  const real = await vi.importActual<typeof import("@/lib/config")>("@/lib/config");
  return { ...real, getConfig: () => ({ ...real.getConfig(), payTo: PAY_TO, appBuilderCode: "bc_test" }) };
});

import { POST } from "@/app/api/onchain/[service]/route";
import { onchainRedeemMessage } from "@/lib/onchain-proof";

const call = (headers: Record<string, string> = {}) =>
  POST(new NextRequest(`https://402.com.tr/api/onchain/token-verdict?address=${PAYER}&txHash=${TX}`, { method: "POST", headers }), {
    params: Promise.resolve({ service: "token-verdict" }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  h.handler.mockResolvedValue({ verdict: "SAFE" });
  h.txTo = USDC;
});

describe("on-chain rail: only the payer may redeem", () => {
  it("refuses a redemption with no signature, and does not consume the payment", async () => {
    const res = await call();
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.message).toBe(onchainRedeemMessage(TX));
    expect(h.handler).not.toHaveBeenCalled();
    expect(h.kvDel).toHaveBeenCalledWith(`onchain:tx:${TX}`);
  });

  it("refuses a signature that is not the payer's", async () => {
    h.verifyMessage.mockResolvedValue(false);
    const res = await call({ "x-payer-signature": SIG });
    expect(res.status).toBe(401);
    expect(h.handler).not.toHaveBeenCalled();
    expect(h.kvDel).toHaveBeenCalled();
  });

  it("serves the payer, checking the signature against the Transfer's sender", async () => {
    h.verifyMessage.mockResolvedValue(true);
    const res = await call({ "x-payer-signature": SIG });
    expect(res.status).toBe(200);
    // delivered: the short reservation is extended to 30 days
    expect(h.kvSet).toHaveBeenCalledWith(expect.stringMatching(/^onchain:tx:/), "1", 60 * 60 * 24 * 30);
    expect(h.handler).toHaveBeenCalledTimes(1);
    expect(h.verifyMessage).toHaveBeenCalledWith({ address: PAYER, message: onchainRedeemMessage(TX), signature: SIG });
    expect(h.kvDel).not.toHaveBeenCalled();
  });

  it("refuses an x402 Permit2 settlement, even signed by its payer (audit 2026-12-23)", async () => {
    h.verifyMessage.mockResolvedValue(true);
    h.txTo = "0x402085c248EeA27D92E8b30b2C58ed07f9E20001"; // x402 exact Permit2 proxy
    const res = await call({ "x-payer-signature": SIG });
    expect(res.status).toBe(400);
    expect(h.handler).not.toHaveBeenCalled();
    expect(h.kvDel).toHaveBeenCalledWith(`onchain:tx:${TX}`);
  });
});
