import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const swapOn = vi.fn();
const safeSwapOn = vi.fn();
vi.mock("@/lib/base-swap", async (orig) => ({ ...(await orig<typeof import("@/lib/base-swap")>()), swapOn: (...a: unknown[]) => swapOn(...a) }));
// Majors go through guardedSwapOn (the guard itself is tested in guarded-swap.test.ts).
vi.mock("@/lib/safe-swap", async (orig) => ({
  ...(await orig<typeof import("@/lib/safe-swap")>()),
  safeSwapOn: (...a: unknown[]) => safeSwapOn(...a),
  guardedSwapOn: (...a: unknown[]) => swapOn(...a),
}));
vi.mock("@/lib/rate-limit", async (orig) => ({
  ...(await orig<typeof import("@/lib/rate-limit")>()),
  rateLimitKv: async () => ({ ok: true, retryAfterMs: 0 }),
}));

const { GET } = await import("@/app/api/swap/evm-quote/route");
const { EVM_CHAINS } = await import("@/lib/evm-chains");

const NATIVE = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
const ARB_USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
const TAKER = "0x" + "11".repeat(20);
const call = (q: string) => GET(new NextRequest(`https://402.com.tr/api/swap/evm-quote?${q}`));

beforeEach(() => {
  swapOn.mockReset().mockResolvedValue({ router: "0x", ok: true });
  safeSwapOn.mockReset().mockResolvedValue({ decision: "STOP", reason: "AVOID", verdict: { verdict: "AVOID" } });
});

describe("/api/swap/evm-quote", () => {
  it("quotes two Arbitrum majors with the plain guarded swap on Arbitrum", async () => {
    const r = await call(`chain=arbitrum&sell=${ARB_USDC}&buy=${NATIVE}&amount=1&taker=${TAKER}`);
    expect(r.status).toBe(200);
    expect(swapOn).toHaveBeenCalledOnce();
    expect(swapOn.mock.calls[0][0].id).toBe(42161);
    expect(safeSwapOn).not.toHaveBeenCalled();
  });

  it("sends any other token through safe-swap and passes STOP back with no transaction", async () => {
    const r = await call(`chain=arbitrum&sell=${ARB_USDC}&buy=0x${"ab".repeat(20)}&amount=1&taker=${TAKER}`);
    const j = await r.json();
    expect(safeSwapOn).toHaveBeenCalledOnce();
    expect(swapOn).not.toHaveBeenCalled();
    expect(j).toMatchObject({ blocked: true, decision: "STOP" });
    expect(j.transaction).toBeUndefined();
  });

  it("serves every listed table chain on its own chain id", async () => {
    for (const d of EVM_CHAINS.filter((c) => c.listed)) {
      swapOn.mockClear();
      const usd = d.majors[d.usdStables[0]].address;
      const r = await call(`chain=${d.key}&sell=${usd}&buy=${NATIVE}&amount=1&taker=${TAKER}`);
      expect(r.status, d.key).toBe(200);
      expect(swapOn.mock.calls[0][0].id, d.key).toBe(d.id);
    }
  });

  it("refuses an unknown chain, Base (it has its own route) and symbols", async () => {
    expect((await call(`chain=gnosis&sell=${ARB_USDC}&buy=${NATIVE}&amount=1`)).status).toBe(400);
    expect((await call(`chain=base&sell=${ARB_USDC}&buy=${NATIVE}&amount=1`)).status).toBe(400);
    expect((await call(`chain=arbitrum&sell=USDC&buy=ETH&amount=1`)).status).toBe(400);
    expect(swapOn).not.toHaveBeenCalled();
    expect(safeSwapOn).not.toHaveBeenCalled();
  });
});
