import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * One Base USDC transfer buys one report. The hash is marked spent when the
 * report is ready and before it is handed over, so a failed write can neither
 * give a second report nor cost the payer the first.
 */

const PAY_TO = "0x973a31858f4d2125f48c880542da11a2796f12d6";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const PAYER = "0x1111111111111111111111111111111111111111";
const TX = `0x${"ab".repeat(32)}`;
const SIG = `0x${"cd".repeat(65)}`;

const h = vi.hoisted(() => ({
  verifyMessage: vi.fn(),
  kvDel: vi.fn(),
  kvSet: vi.fn(async (_k: string, _v: string, _ttl?: number) => ({ ok: true })),
  logUsage: vi.fn(async () => {}),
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
vi.mock("@/lib/usage", () => ({ logUsage: h.logUsage, srcHash: (s: string) => s }));
vi.mock("@/lib/sample-cache", () => ({ saveSample: async () => {} }));
vi.mock("@/lib/effective-price", () => ({ effectivePriceFor: async () => "$0.01", paramsFrom: () => ({}) }));
vi.mock("@/lib/services", () => ({ getService: () => ({ id: "token-verdict", handler: h.handler }) }));
vi.mock("@/lib/config", async () => {
  const real = await vi.importActual<typeof import("@/lib/config")>("@/lib/config");
  return { ...real, getConfig: () => ({ ...real.getConfig(), payTo: PAY_TO, appBuilderCode: "bc_test" }) };
});

import { POST } from "@/app/api/onchain/[service]/route";

const KEY = `onchain:tx:${TX}`;
const call = () =>
  POST(new NextRequest(`https://402.com.tr/api/onchain/token-verdict?address=${PAYER}&txHash=${TX}`, { method: "POST", headers: { "x-payer-signature": SIG } }), {
    params: Promise.resolve({ service: "token-verdict" }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  h.handler.mockResolvedValue({ verdict: "SAFE" });
  h.txTo = USDC;
  h.verifyMessage.mockResolvedValue(true);
  h.kvSet.mockResolvedValue({ ok: true });
  h.logUsage.mockResolvedValue(undefined);
});

describe("on-chain rail: one payment, one report", () => {
  it("marks the hash spent for 30 days, after the handler", async () => {
    expect((await call()).status).toBe(200);
    expect(h.kvSet.mock.calls).toEqual([[KEY, "1", 30 * 86400]]); // no long hold while the report is being made
    expect(h.kvSet.mock.invocationCallOrder[0]).toBeGreaterThan(h.handler.mock.invocationCallOrder[0]);
    expect(h.kvDel).not.toHaveBeenCalled();
  });

  it("hands over no report when the mark cannot be written, and lets the payer retry", async () => {
    h.kvSet.mockResolvedValue({ ok: false });
    const res = await call();
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("SAFE");
    expect(h.kvDel).toHaveBeenCalledWith(KEY);
    h.kvSet.mockResolvedValue({ ok: true });
    expect((await call()).status).toBe(200);
  });

  it("delivers when the second try of the mark lands", async () => {
    h.kvSet.mockResolvedValueOnce({ ok: false });
    expect((await call()).status).toBe(200);
    expect(h.kvDel).not.toHaveBeenCalled();
  });

  it("still delivers, and keeps the hash spent, when the bookkeeping fails", async () => {
    h.logUsage.mockRejectedValue(new Error("usage down"));
    const res = await call();
    expect(res.status).toBe(200);
    expect((await res.json()).data.verdict).toBe("SAFE");
    expect(h.kvDel).not.toHaveBeenCalled();
  });

  it("releases the hash when the handler fails", async () => {
    h.handler.mockRejectedValue(new Error("upstream unavailable"));
    expect((await call()).status).toBe(502);
    expect(h.kvSet).not.toHaveBeenCalled();
    expect(h.kvDel).toHaveBeenCalledWith(KEY);
  });
});
