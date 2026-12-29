import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { encodeFunctionData, type Hex } from "viem";

const securityMock = vi.fn();
const verdictMock = vi.fn();
vi.mock("@/lib/arbitrum/token-security", () => ({ arbTokenSecurity: (a: string) => securityMock(a), ARBITRUM_CHAIN_ID: "42161" }));
vi.mock("@/lib/arb-services", () => ({ arbTokenVerdict: (p: Record<string, string>) => verdictMock(p) }));

import { LCX_ROUTER_ABI } from "@/lib/base-swap-lcx";
import { arbOwnerView, arbSafeSwap, arbSwap } from "@/lib/arb-swap";
import { isRefundable } from "@/lib/envelope";
import type { ArbSecurity } from "@/lib/arbitrum/token-security";

const TAKER: Hex = "0x1111111111111111111111111111111111111111";
const FEE_TO: Hex = "0x973a31858f4d2125f48c880542da11a2796f12d6";
const ROUTER: Hex = "0x0000000000b1ae06c96aB73FF4360d7AeAaB56F0";
const AH = "0x0000000000001fF3684f28c67538d4D072C22734";
const USDC: Hex = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
const ZERO: Hex = "0x0000000000000000000000000000000000000000";
const TOKEN: Hex = "0x4444444444444444444444444444444444444444";
const LEGS = [{ amountIn: 10_000_000n, hops: [{ family: 1, pool: TOKEN, tokenIn: USDC, tokenOut: ZERO, aux: 0n }] }];
const soon = () => BigInt(Math.floor(Date.now() / 1000) + 300);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
beforeEach(() => {
  securityMock.mockReset();
  verdictMock.mockReset();
});

const SEC = (o: Partial<ArbSecurity> = {}): ArbSecurity => ({
  tokenName: "T",
  tokenSymbol: "T",
  isHoneypot: false,
  cannotSellAll: false,
  buyTaxPct: 0,
  sellTaxPct: 0,
  isMintable: false,
  ownerRenounced: false,
  canTakeBackOwnership: false,
  hiddenOwner: false,
  transferPausable: false,
  isBlacklisted: false,
  slippageModifiable: false,
  personalSlippageModifiable: false,
  antiWhaleModifiable: false,
  ownerChangeBalance: false,
  selfdestruct: false,
  isProxy: false,
  isOpenSource: true,
  holderCount: 1000,
  lpLockedPct: null,
  top10Pct: null,
  ...o,
});

describe("arbOwnerView", () => {
  it("unreadable GoPlus is unverified", () => expect(arbOwnerView(null)?.status).toBe("unverified"));
  it("no sell-blocking power is clean", () => expect(arbOwnerView(SEC())?.status).toBe("clean"));
  it("a live owner who can raise the tax or blacklist is flagged", () => {
    const v = arbOwnerView(SEC({ slippageModifiable: true, isBlacklisted: true }));
    expect(v?.status).toBe("flagged");
    expect(v?.saw?.powers).toEqual(["slippage_modifiable", "is_blacklisted"]);
  });
  it("blank fields and unverified source are not a clean read", () => {
    expect(arbOwnerView(SEC({ isOpenSource: false }))).toMatchObject({ status: "flagged", saw: { powers: ["not_open_source"] } });
    expect(arbOwnerView(SEC({ isOpenSource: false, ownerRenounced: true }))?.status).toBe("flagged");
    expect(arbOwnerView(SEC({ isOpenSource: null }))?.status).toBe("unverified");
    expect(arbOwnerView(SEC({ transferPausable: null }))?.status).toBe("unverified");
    expect(arbOwnerView(SEC({ cannotSellAll: null }))?.status).toBe("clean");
  });
  it("a proxy whose powers GoPlus leaves out passes only when widely held, and says so", () => {
    const blank = { isProxy: true, slippageModifiable: null, transferPausable: null, isBlacklisted: null, hiddenOwner: null };
    expect(arbOwnerView(SEC({ ...blank, holderCount: 50 }))?.status).toBe("unverified");
    const wide = arbOwnerView(SEC({ ...blank, holderCount: 250_000 }));
    expect(wide?.status).toBe("clean");
    expect(wide?.reason).toMatch(/not ruled out/);
  });
  it("a renounced owner cannot use the powers left in the code", () => expect(arbOwnerView(SEC({ ownerRenounced: true, transferPausable: true }))?.status).toBe("clean"));
  it("renounced but able to take ownership back is still flagged", () =>
    expect(arbOwnerView(SEC({ ownerRenounced: true, canTakeBackOwnership: true, transferPausable: true }))?.status).toBe("flagged"));
});

// ---------------------------------------------------------------- the swap on 42161

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

const QUOTE_0X = {
  liquidityAvailable: true,
  buyAmount: "3000000000000000",
  minBuyAmount: "2970000000000000",
  sellAmount: "10000000",
  transaction: { to: AH, data: `0x2213bc0b${"0".repeat(24)}${TAKER.slice(2)}`, value: "0", gas: "300000" },
  issues: { allowance: null, balance: null },
  fees: { integratorFee: null, zeroExFee: null },
  route: { fills: [{ source: "Uniswap_V3", proportionBps: "10000" }] },
};

function lcxAnswer(chainId = 42161, out = "3100000000000000") {
  const min = "3069000000000000";
  const data = encodeFunctionData({ abi: LCX_ROUTER_ABI, functionName: "swapSplit", args: [USDC, ZERO, 10_000_000n, BigInt(min), TAKER, soon(), LEGS] });
  return {
    success: true,
    data: {
      quote: {
        chainId,
        input: { amount: "10000000", token: USDC },
        output: { amount: out, minimumAmount: min, token: ZERO },
        fee: { bps: 0, amount: "0", token: ZERO, integrator: ZERO },
        spender: ROUTER,
        routes: [{ amountIn: "10000000", hops: [{ dex: "uniswap-v3" }] }],
      },
      transaction: { to: ROUTER, data, value: "0", gas: "300000", chainId, routerDeployed: true, minAmountOut: min },
    },
  };
}

function stub(lcx: unknown) {
  const calls: { url: string; body?: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (u: string, init?: RequestInit) => {
      const url = String(u);
      calls.push({ url, body: init?.body ? String(init.body) : undefined });
      if (url.startsWith("https://api.0x.org/")) return json(QUOTE_0X);
      if (url.startsWith("https://swap-api.lcx.com/v1/swap")) return json(lcx);
      if (url.startsWith("https://swap-api.lcx.com/v1/allowance")) return json({ success: true, data: { required: false, allowance: "0", spender: ROUTER } });
      const rpc = JSON.parse(String(init?.body)) as { id: number };
      return json({ jsonrpc: "2.0", id: rpc.id, result: `0x${(10n ** 24n).toString(16).padStart(64, "0")}` });
    }),
  );
  return calls;
}

function best() {
  vi.stubEnv("ZEROX_API_KEY", "k");
  vi.stubEnv("LCX_API_KEY", "lk");
  vi.stubEnv("BASE_SWAP_PROVIDER", "best");
  vi.stubEnv("BASE_SWAP_FEE_BPS", "30");
  vi.stubEnv("BASE_SWAP_FEE_RECIPIENT", FEE_TO);
}

describe("arbSwap", () => {
  it("asks 0x and LCX on chain 42161 and serves the better output", async () => {
    best();
    const calls = stub(lcxAnswer());
    const r = await arbSwap({ sell: "USDC", buy: "ETH", amount: "10", taker: TAKER });
    expect(r.chain).toBe("arbitrum");
    expect(r.transaction.chainId).toBe(42161);
    expect(r.transaction.to).toBe(ROUTER);
    expect(r.router).toBe("LCX Liberty DEX router");
    expect(calls.find((c) => c.url.startsWith("https://api.0x.org/"))?.url).toContain("chainId=42161");
    expect(JSON.parse(calls.find((c) => c.url.startsWith("https://swap-api.lcx.com/v1/swap"))!.body!).chainId).toBe(42161);
    expect(calls.find((c) => c.url.startsWith("https://swap-api.lcx.com/v1/allowance"))?.url).toContain("chainId=42161");
    expect(r.steps.join(" ")).toContain("Arbitrum (chainId 42161)");
  });

  it("refuses an LCX transaction for another chain and serves 0x", async () => {
    best();
    stub(lcxAnswer(8453));
    const r = await arbSwap({ sell: "USDC", buy: "ETH", amount: "10", taker: TAKER });
    expect(r.transaction.to).toBe(AH);
    expect(r.transaction.chainId).toBe(42161);
  });
});

describe("arbSafeSwap", () => {
  it("GO on a major: guarded transaction on Arbitrum", async () => {
    best();
    stub(lcxAnswer());
    const r = await arbSafeSwap({ sell: "USDC", buy: "ETH", amount: "10", taker: TAKER });
    expect(r.decision).toBe("GO");
    expect(r.chain).toBe("arbitrum");
    expect(r.checks.find((c) => c.rule === "Arbitrum mainnet")?.ok).toBe(true);
    expect(verdictMock).not.toHaveBeenCalled();
  });

  it("STOP when the owner can still block selling, before any quote", async () => {
    best();
    const calls = stub(lcxAnswer());
    verdictMock.mockResolvedValue({ verdict: "CAUTION", confidence: "high", reasons: ["tax"], recommendedMaxSizeUsd: null });
    securityMock.mockResolvedValue(SEC({ slippageModifiable: true }));
    const r = await arbSafeSwap({ sell: "USDC", buy: TOKEN, amount: "10", taker: TAKER });
    expect(r.decision).toBe("STOP");
    expect(r.reason).toContain("slippage_modifiable");
    expect(calls.length).toBe(0);
  });

  it("STOP when GoPlus cannot be read (UNKNOWN is below the default CAUTION)", async () => {
    best();
    stub(lcxAnswer());
    verdictMock.mockResolvedValue({ verdict: "UNKNOWN", confidence: "low", reasons: ["unread"], recommendedMaxSizeUsd: null });
    securityMock.mockResolvedValue(null);
    const r = await arbSafeSwap({ sell: "USDC", buy: TOKEN, amount: "10", taker: TAKER });
    expect(r.decision).toBe("STOP");
    // Unreadable data is not billed: the gateway refunds refundable outputs.
    expect(isRefundable(r)).toBe(true);
  });

  it("a STOP on a rule the caller set (real data) is billed", async () => {
    best();
    const calls = stub(lcxAnswer());
    verdictMock.mockResolvedValue({ verdict: "CAUTION", confidence: "high", reasons: ["tax"], recommendedMaxSizeUsd: null });
    securityMock.mockResolvedValue(SEC({ slippageModifiable: true }));
    const r = await arbSafeSwap({ sell: "USDC", buy: TOKEN, amount: "10", taker: TAKER });
    expect(r.decision).toBe("STOP");
    expect(isRefundable(r)).toBe(false);
    expect(calls.length).toBe(0);
  });

  it("an amount with more decimals than the token is refused before any charge", async () => {
    best();
    stub(lcxAnswer());
    await expect(arbSafeSwap({ sell: "USDC", buy: "WETH", amount: "1.0000005", taker: TAKER })).rejects.toThrow(/more than 6 decimals/);
  });

  it("maxTradeUsd counts USDT as dollars", async () => {
    best();
    stub(lcxAnswer());
    const r = await arbSafeSwap({ sell: "USDT", buy: "ETH", amount: "600", taker: TAKER, maxTradeUsd: "500" });
    expect(r.decision).toBe("STOP");
    expect(r.reason).toContain("trade at most $500");
  });
});
