import { describe, it, expect, afterEach, vi } from "vitest";
import { baseSwap, baseSwapFee, swapOn, ETH_MAINNET_USDT, type SwapChain } from "@/lib/base-swap";
import { decodeFunctionData, erc20Abi, type PublicClient } from "viem";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const TAKER = "0x1111111111111111111111111111111111111111";
const QUOTE = {
  liquidityAvailable: true,
  buyAmount: "3000000000000000",
  minBuyAmount: "2970000000000000",
  sellAmount: "10000000",
  transaction: { to: "0xallowanceholder", data: "0xdeadbeef", value: "0", gas: "200000" },
  issues: { allowance: { actual: "0", spender: "0x0000000000001fF3684f28c67538d4D072C22734" }, balance: null },
  fees: { integratorFee: { amount: "20000", token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" }, zeroExFee: { amount: "15000", token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" } },
  totalNetworkFee: "2894596101887",
  route: { fills: [{ source: "Uniswap_V3", proportionBps: "7000" }, { source: "Aerodrome", proportionBps: "3000" }] },
};

function stub0x(answer: unknown, status = 200) {
  const urls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (u: string) => (urls.push(String(u)), new Response(JSON.stringify(answer), { status }))));
  return urls;
}

describe("baseSwap", () => {
  it("returns a signable transaction, the approval step, route and the integrator fee", async () => {
    vi.stubEnv("ZEROX_API_KEY", "k");
    vi.stubEnv("BASE_SWAP_FEE_BPS", "20");
    vi.stubEnv("PAY_TO_ADDRESS", "0x2222222222222222222222222222222222222222");
    const urls = stub0x(QUOTE);
    const r = await baseSwap({ sell: "USDC", buy: "ETH", amount: "10", taker: TAKER });
    const u = new URL(urls[0]);
    expect(u.pathname).toBe("/swap/allowance-holder/quote");
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      chainId: "8453",
      sellAmount: "10000000",
      taker: TAKER,
      swapFeeBps: "20",
      swapFeeRecipient: "0x2222222222222222222222222222222222222222",
      swapFeeToken: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    });
    expect(r).toMatchObject({
      buy: { symbol: "ETH", amount: "0.003", minAmount: "0.00297" },
      fees: { integratorFeeBps: 20, integratorFee: "0.02 USDC", zeroExFee: "0.015 USDC", networkFeeEth: "0.000002894596101887" },
      needsApproval: { spender: "0x0000000000001fF3684f28c67538d4D072C22734" },
      transaction: { chainId: 8453, to: "0xallowanceholder", data: "0xdeadbeef" + "62635f70613067716c76310b0080218021802180218021802180218021" },
      route: [{ source: "Uniswap_V3", sharePct: 70 }, { source: "Aerodrome", sharePct: 30 }],
    });
    expect(r.steps[0]).toMatch(/Approve once/);
  });

  it("no fee params when the fee is off", async () => {
    vi.stubEnv("ZEROX_API_KEY", "k");
    expect(baseSwapFee()).toBeNull();
    const urls = stub0x(QUOTE);
    await baseSwap({ sell: "USDC", buy: "ETH", amount: "10", taker: TAKER });
    expect(new URL(urls[0]).searchParams.has("swapFeeBps")).toBe(false);
  });

  it("no liquidity or no key is a not-charged error", async () => {
    await expect(baseSwap({ sell: "USDC", buy: "ETH", amount: "10", taker: TAKER })).rejects.toThrow(/ZEROX_API_KEY\) — not charged/);
    vi.stubEnv("ZEROX_API_KEY", "k");
    stub0x({ liquidityAvailable: false });
    await expect(baseSwap({ sell: "USDC", buy: "ETH", amount: "10", taker: TAKER })).rejects.toThrow(/No route.*not charged/);
  });

  it("requires a taker wallet", async () => {
    vi.stubEnv("ZEROX_API_KEY", "k");
    await expect(baseSwap({ sell: "USDC", buy: "ETH", amount: "10" })).rejects.toThrow(/taker/);
  });

  it("prepends an approve(spender, 0) reset step and calldata for Ethereum L1 USDT when current allowance > 0", async () => {
    vi.stubEnv("ZEROX_API_KEY", "k");
    const ethChain: SwapChain = {
      id: 1,
      name: "Ethereum",
      key: "ethereum",
      lcx: true,
      majors: {
        ETH: { address: "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE", decimals: 18 },
        USDT: { address: "0xdAC17F958D2ee523a2206206994597C13D831ec7", decimals: 6 },
      },
      examples: "ETH, USDT",
      client: () => ({}) as PublicClient,
      canSell: async () => ({ canSell: true, riskLevel: "low", reasons: [] }),
      book: false,
    };

    // Non-zero existing USDT allowance (2.5 USDT = 2_500_000) → must reset to 0 first
    stub0x({
      ...QUOTE,
      issues: {
        allowance: { actual: "2500000", spender: "0x0000000000001fF3684f28c67538d4D072C22734" },
        balance: null,
      },
    });
    const withReset = await swapOn(ethChain, { sell: "USDT", buy: "ETH", amount: "10", taker: TAKER });
    expect(withReset.sell.address.toLowerCase()).toBe(ETH_MAINNET_USDT);
    expect(withReset.needsApproval).toMatchObject({
      spender: "0x0000000000001fF3684f28c67538d4D072C22734",
      currentAllowance: "2500000",
      resetToZeroFirst: true,
    });
    expect(withReset.steps[0]).toMatch(/Reset USDT allowance to 0 first/);
    expect(withReset.steps[1]).toMatch(/Approve once/);
    const decodedReset = decodeFunctionData({
      abi: erc20Abi,
      data: withReset.needsApproval!.resetTransaction!.data as `0x${string}`,
    });
    expect(decodedReset).toEqual({
      functionName: "approve",
      args: ["0x0000000000001fF3684f28c67538d4D072C22734", 0n],
    });
    const decodedApprove = decodeFunctionData({
      abi: erc20Abi,
      data: withReset.needsApproval!.approveTransaction!.data as `0x${string}`,
    });
    expect(decodedApprove).toEqual({
      functionName: "approve",
      args: ["0x0000000000001fF3684f28c67538d4D072C22734", 10_000_000n],
    });

    // Zero existing USDT allowance → normal single-step approve (no reset needed)
    stub0x(QUOTE);
    const noReset = await swapOn(ethChain, { sell: "USDT", buy: "ETH", amount: "10", taker: TAKER });
    expect(noReset.needsApproval).not.toHaveProperty("resetToZeroFirst");
    expect(noReset.steps[0]).toMatch(/Approve once/);
  });
});
