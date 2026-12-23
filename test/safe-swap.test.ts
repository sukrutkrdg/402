import { describe, it, expect, vi, beforeEach } from "vitest";

const verdictMock = vi.fn();
const swapMock = vi.fn();
const settlersMock = vi.fn(async (): Promise<Set<string> | null> => new Set(["0x5555555555555555555555555555555555555555"]));

vi.mock("@/lib/zeroex-settler", () => ({ zeroExSettlers: () => settlersMock() }));
// The independent market-price check calls DexScreener; its own behaviour is in
// market-price-check.test.ts. Here it passes, so these tests stay offline.
vi.mock("@/lib/market-price-check", () => ({
  priceImpactCheck: async () => ({ rule: "price within 10% of the market (independent of the router)", ok: true, detail: "mocked" }),
}));
vi.mock("@/lib/token-verdict", () => ({ tokenVerdict: (p: Record<string, string>) => verdictMock(p) }));
vi.mock("@/lib/base-swap", async () => {
  const real = await vi.importActual<typeof import("@/lib/base-swap")>("@/lib/base-swap");
  return { ...real, baseSwap: (p: Record<string, string>) => swapMock(p) };
});

import { encodeFunctionData } from "viem";
import { safeSwap, SETTLER_ABI } from "@/lib/safe-swap";
import { zeroExCalldata } from "./fixtures/zero-ex-calldata";

const OWNER_CLEAN = { detail: { checks: { ownerPowers: { status: "clean", reason: "ownership renounced" } } } };
const TAKER = "0x973a31858f4d2125f48c880542da11a2796f12d6";
const AH = "0x0000000000001ff3684f28c67538d4d072c22734";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const TOKEN = "0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed";

interface Sides {
  sell: { address: string; amountBaseUnits: string };
  buy: { address: string; minAmountBaseUnits: string };
}
/** A 0x quote whose calldata (AllowanceHolder.exec → Settler.execute) matches its sell and buy sides. */
const quote = (over: Record<string, unknown> = {}) => {
  const q = {
    router: "0x Swap API (AllowanceHolder)",
    sell: { symbol: "USDC", address: USDC, amount: "100", amountBaseUnits: "100000000" },
    buy: { symbol: "X", address: TOKEN, amount: "5", minAmount: "4.95", amountBaseUnits: "5000000000000000000", minAmountBaseUnits: "4950000000000000000" },
    needsApproval: null,
    insufficientBalance: false,
    slippageBps: 100,
    ...over,
  } as Record<string, unknown> & Sides;
  const data = zeroExCalldata({ sellToken: q.sell.address, sellAmount: BigInt(q.sell.amountBaseUnits), buyToken: q.buy.address, recipient: TAKER, minOut: BigInt(q.buy.minAmountBaseUnits) });
  return { transaction: { chainId: 8453, from: TAKER, to: AH, data, value: "0", gas: null }, ...q };
};

beforeEach(() => {
  verdictMock.mockReset();
  swapMock.mockReset();
});

describe("safe-swap", () => {
  it("STOP, not billed: 0x's Settler registry unreadable — no transaction to an unconfirmed contract", async () => {
    verdictMock.mockResolvedValue({ ...OWNER_CLEAN, verdict: "SAFE", confidence: "high", reasons: ["clean"], recommendedMaxSizeUsd: 5000 });
    swapMock.mockResolvedValue(quote());
    settlersMock.mockResolvedValueOnce(null);
    const r = await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER });
    expect(r.decision).toBe("STOP");
    expect(r.transaction).toBeNull();
    expect(r.reason).toMatch(/registry could not be read/);
    expect(r).toMatchObject({ charged: false, receipt: { refundable: true } });
  });

  it("STOP, billed: the quote names a Settler the registry does not list", async () => {
    verdictMock.mockResolvedValue({ ...OWNER_CLEAN, verdict: "SAFE", confidence: "high", reasons: ["clean"], recommendedMaxSizeUsd: 5000 });
    swapMock.mockResolvedValue(quote());
    settlersMock.mockResolvedValueOnce(new Set(["0x7130a552999c7e2cae6b38f9336e90c457abd47d"]));
    const r = await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER });
    expect(r.decision).toBe("STOP");
    expect(r.reason).toMatch(/not in 0x's registry/);
    expect(r).not.toHaveProperty("charged");
  });

  it("GO: a SAFE token within policy returns the transaction", async () => {
    verdictMock.mockResolvedValue({ ...OWNER_CLEAN, verdict: "SAFE", confidence: "high", reasons: ["clean"], recommendedMaxSizeUsd: 5000 });
    swapMock.mockResolvedValue(quote());
    const r = await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER, maxTradeUsd: "500" });
    expect(r.decision).toBe("GO");
    expect(r.transaction?.to).toBe(AH);
    expect(swapMock).toHaveBeenCalledWith(expect.not.objectContaining({ force: expect.anything() }));
  });

  it("STOP: an AVOID token never reaches the swap", async () => {
    verdictMock.mockResolvedValue({ verdict: "AVOID", confidence: "high", reasons: ["honeypot"], recommendedMaxSizeUsd: null });
    const r = await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER });
    expect(r.decision).toBe("STOP");
    expect(r.transaction).toBeNull();
    expect(swapMock).not.toHaveBeenCalled();
  });

  it("STOP: CAUTION fails minVerdict=SAFE", async () => {
    verdictMock.mockResolvedValue({ verdict: "CAUTION", confidence: "medium", reasons: ["owner can mint"], recommendedMaxSizeUsd: 1000 });
    const r = await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER, minVerdict: "SAFE" });
    expect(r.decision).toBe("STOP");
    expect(r.reason).toMatch(/verdict at least SAFE/);
  });

  it("STOP: trade above maxTradeUsd or the recommended max size", async () => {
    verdictMock.mockResolvedValue({ ...OWNER_CLEAN, verdict: "SAFE", confidence: "high", reasons: [], recommendedMaxSizeUsd: 50 });
    const a = await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER, maxTradeUsd: "60" });
    expect(a.decision).toBe("STOP");
    expect(a.reason).toMatch(/trade at most \$60/);
    expect(a.reason).toMatch(/recommended max/);
  });

  it("STOP: token outside the allowlist", async () => {
    const r = await safeSwap({ sell: "USDC", buy: "ETH", amount: "100", taker: TAKER, allowTokens: "USDC,WETH" });
    expect(r.decision).toBe("STOP");
    expect(swapMock).not.toHaveBeenCalled();
  });

  it("a Base major skips token-verdict", async () => {
    swapMock.mockResolvedValue(
      quote({
        buy: { symbol: "ETH", address: "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE", amount: "0.03", minAmount: "0.0297", amountBaseUnits: "30000000000000000", minAmountBaseUnits: "29700000000000000" },
      }),
    );
    const r = await safeSwap({ sell: "USDC", buy: "ETH", amount: "100", taker: TAKER });
    expect(verdictMock).not.toHaveBeenCalled();
    expect(r.decision).toBe("GO");
  });

  it("STOP: the guard refuses an unknown target, a wrong amount or a foreign approval", async () => {
    verdictMock.mockResolvedValue({ ...OWNER_CLEAN, verdict: "SAFE", confidence: "high", reasons: [], recommendedMaxSizeUsd: null });
    swapMock.mockResolvedValueOnce(quote({ transaction: { chainId: 8453, from: TAKER, to: "0x1111111111111111111111111111111111111111", data: "0x", value: "0", gas: null } }));
    expect((await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER })).reason).toMatch(/known swap contract/);

    swapMock.mockResolvedValueOnce(quote({ sell: { symbol: "USDC", address: USDC, amount: "101", amountBaseUnits: "101000000" } }));
    expect((await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER })).reason).toMatch(/exactly the amount/);

    swapMock.mockResolvedValueOnce(quote({ needsApproval: { token: USDC, spender: "0x2222222222222222222222222222222222222222" } }));
    expect((await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER })).reason).toMatch(/approval only/);
  });

  it("STOP: ERC-20 sell that sends ETH", async () => {
    verdictMock.mockResolvedValue({ ...OWNER_CLEAN, verdict: "SAFE", confidence: "high", reasons: [], recommendedMaxSizeUsd: null });
    swapMock.mockResolvedValue(quote({ transaction: { chainId: 8453, from: TAKER, to: AH, data: "0x", value: "5", gas: null } }));
    const r = await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER });
    expect(r.decision).toBe("STOP");
    expect(r.reason).toMatch(/ETH sent only/);
  });

  it("a non-stable sale is priced against the chain's stablecoin for maxTradeUsd", async () => {
    swapMock.mockResolvedValueOnce({ buy: { amount: "2900.5" } });
    const r = await safeSwap({ sell: "ETH", buy: "USDC", amount: "1", taker: TAKER, maxTradeUsd: "100" });
    expect(r.decision).toBe("STOP");
    expect(r.reason).toMatch(/trade at most \$100: \$2900\.5 \(priced against the chain's stablecoin\)/);
    expect(swapMock.mock.calls[0][0]).toMatchObject({ sell: "ETH", buy: "USDC", amount: "1" });
  });

  it("a non-stable sale that cannot be priced is a STOP, not a guess, and not billed", async () => {
    swapMock.mockRejectedValueOnce(new Error("0x down"));
    const r = await safeSwap({ sell: "ETH", buy: "USDC", amount: "1", taker: TAKER, maxTradeUsd: "100" });
    expect(r.decision).toBe("STOP");
    expect(r.reason).toMatch(/could not be priced/);
    expect(r).toMatchObject({ charged: false, receipt: { refundable: true } });
  });

  it("the verdict's size cap now applies when selling ETH for a non-major token", async () => {
    verdictMock.mockResolvedValue({ ...OWNER_CLEAN, verdict: "CAUTION", confidence: "high", reasons: [], recommendedMaxSizeUsd: 500 });
    swapMock.mockResolvedValueOnce({ buy: { amount: "14500" } });
    const r = await safeSwap({ sell: "ETH", buy: TOKEN, amount: "10", taker: TAKER });
    expect(r.decision).toBe("STOP");
    expect(r.reason).toMatch(/recommended max size: \$14500 \(priced against the chain's stablecoin\) vs recommended max \$500/);
    expect(verdictMock).toHaveBeenCalledWith(expect.objectContaining({ amountUsd: "14500" }));
  });

  it("selling ETH for a major with no maxTradeUsd needs no pricing call", async () => {
    swapMock.mockResolvedValue(quote({ sell: { symbol: "ETH", address: "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE", amount: "1", amountBaseUnits: "1000000000000000000" }, buy: { symbol: "USDC", address: USDC, amount: "2900", minAmount: "2871", amountBaseUnits: "2900000000", minAmountBaseUnits: "2871000000" } }));
    await safeSwap({ sell: "ETH", buy: "USDC", amount: "1", taker: TAKER });
    expect(swapMock).toHaveBeenCalledTimes(1);
  });

  it("rejects bad input", async () => {
    await expect(safeSwap({ sell: "USDC", buy: TOKEN, amount: "0", taker: TAKER })).rejects.toThrow(/amount/);
    await expect(safeSwap({ sell: "USDC", buy: TOKEN, amount: "1", taker: "nope" })).rejects.toThrow(/taker/);
  });
});

describe("safe-swap payout guard", () => {
  it("STOP: calldata that pays someone else is refused", async () => {
    verdictMock.mockResolvedValue({ ...OWNER_CLEAN, verdict: "SAFE", confidence: "high", reasons: [], recommendedMaxSizeUsd: null });
    // The taker's address still appears in the calldata (as the zid), but Settler pays someone else.
    const inner = encodeFunctionData({
      abi: SETTLER_ABI,
      functionName: "execute",
      args: [{ recipient: `0x${"ab".repeat(20)}`, buyToken: TOKEN, minAmountOut: 4_950_000_000_000_000_000n }, [], `0x${"0".repeat(24)}${TAKER.slice(2)}`],
    });
    const data = zeroExCalldata({ sellToken: USDC, sellAmount: 100_000_000n, buyToken: TOKEN, recipient: TAKER, minOut: 0n, inner });
    expect(data.toLowerCase()).toContain(TAKER.slice(2));
    swapMock.mockResolvedValueOnce(quote({ transaction: { chainId: 8453, from: TAKER, to: AH, data, value: "0", gas: null } }));
    const r = await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER });
    expect(r.decision).toBe("STOP");
    expect(r.reason).toMatch(/pays out to your wallet \(the calldata pays 0xabab/i);
  });
});

describe("safe-swap sell-switch guard", () => {
  const owner = (status: string, powers: string[] = []) => ({
    verdict: "CAUTION",
    confidence: "medium",
    reasons: ["mutable owner controls remain"],
    recommendedMaxSizeUsd: null,
    detail: { checks: { ownerPowers: { status, reason: "r", saw: { powers } } } },
  });

  it("STOP by default when the owner can raise the sell tax or pause", async () => {
    verdictMock.mockResolvedValue(owner("risk", ["slippage_modifiable (high)", "is_mintable (medium)"]));
    const r = await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER });
    expect(r.decision).toBe("STOP");
    expect(r.reason).toMatch(/owner can still: slippage_modifiable/);
    expect(swapMock).not.toHaveBeenCalled();
  });

  it("allowMutableSellControls=1 opts out", async () => {
    verdictMock.mockResolvedValue(owner("risk", ["transfer_pausable (high)"]));
    swapMock.mockResolvedValue(quote());
    const r = await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER, allowMutableSellControls: "1" });
    expect(r.decision).toBe("GO");
    expect(r.policy.blockMutableSellControls).toBe(false);
  });

  it("owner controls that cannot block a sell pass", async () => {
    verdictMock.mockResolvedValue(owner("risk", ["is_mintable (medium)", "is_proxy (medium)"]));
    swapMock.mockResolvedValue(quote());
    expect((await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER })).decision).toBe("GO");
  });

  it("unverified or missing owner data is a STOP, not a guess", async () => {
    verdictMock.mockResolvedValue(owner("unverified"));
    expect((await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER })).reason).toMatch(/not confirmed/);
    verdictMock.mockResolvedValue({ verdict: "SAFE", confidence: "high", reasons: [], recommendedMaxSizeUsd: null });
    expect((await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER })).reason).toMatch(/could not be read/);
  });
});
