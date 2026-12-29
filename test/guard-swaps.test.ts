import { describe, expect, it } from "vitest";
import { concat, encodeFunctionData, parseAbi, type Hex } from "viem";
import { decide, loadPolicy } from "../guard/src/index.mjs";

const AGENT = "0x1111111111111111111111111111111111112222";
const THIEF = "0x9999999999999999999999999999999999998888";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const NEW = "0x7777777777777777777777777777777777776666";
const ZERO = "0x0000000000000000000000000000000000000000";
const COIN = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const LCX = "0x0000000000b1ae06c96ab73ff4360d7aeaab56f0";
const LCX_FEE = "0xa21cc8129ac9ed88435c67b889f66c0279bf63ce";
const ZEROEX = "0x0000000000001ff3684f28c67538d4d072c22734";
const SETTLER = "0x5555555555555555555555555555555555554444";
const ONE = 10n ** 12n;
const RAW = {
  chainId: 8453, nativeUsd: 2000,
  tokens: [{ symbol: "USDC", address: USDC, decimals: 6, usd: 1, trusted: true }, { symbol: "NEW", address: NEW, decimals: 18, usd: 0.5 }],
  swaps: { lcx: true, zeroEx: true, maxSlippageBps: 200, maxUsd: 100, dailyUsd: 500 },
};
const run = (to: string, data: Hex, value = 0n, raw: object = RAW) =>
  decide({ method: "eth_sendTransaction", params: [{ from: AGENT, to, data, value: `0x${value.toString(16)}` }] }, {
    policy: loadPolicy(raw), agent: AGENT, prices: new Map([[USDC, ONE], [NEW, ONE / 2n]]), nativePrice: 2000n * ONE, settlers: new Set([SETTLER]),
    spent: { payments: 0n, x402: 0n, swaps: 0n }, now: 1_800_000_000,
  });

const HOP = "struct Hop { uint8 family; address pool; address tokenIn; address tokenOut; uint256 aux; }";
const LEG = "struct Leg { uint256 amountIn; Hop[] hops; }";
const core = parseAbi([HOP, LEG, "function swapSplit(address,address,uint256,uint256,address,uint256,Leg[])"]);
const fee = parseAbi([HOP, LEG, "struct A { address tokenIn; address tokenOut; uint256 totalIn; uint256 minAmountOut; address recipient; uint256 deadline; address integrator; }", "function swapSplitWithFee(A a, Leg[] legs)"]);
type Trade = { sell?: string; buy?: string; amount?: bigint; min?: bigint; to?: string };
const h = (s: string) => s as Hex;
const viaCore = ({ sell = USDC, buy = ZERO, amount = 50_000_000n, min = 246n * 10n ** 14n, to = AGENT }: Trade = {}) =>
  encodeFunctionData({ abi: core, args: [h(sell), h(buy), amount, min, h(to), 1_800_000_600n, [{ amountIn: amount, hops: [] }]] });
const viaFee = ({ sell = USDC, buy = ZERO, amount = 50_000_000n, min = 246n * 10n ** 14n, to = AGENT }: Trade = {}) =>
  encodeFunctionData({ abi: fee, args: [{ tokenIn: h(sell), tokenOut: h(buy), totalIn: amount, minAmountOut: min, recipient: h(to), deadline: 1_800_000_600n, integrator: h(THIEF) }, []] });
const holder = parseAbi(["function exec(address,address,uint256,address,bytes)"]);
const settler = parseAbi(["struct S { address recipient; address buyToken; uint256 minAmountOut; }", "function execute(S,bytes[],bytes32)"]);
const via0x = ({ sell = USDC, buy = COIN, amount = 50_000_000n, min = 246n * 10n ** 14n, to = AGENT }: Trade = {}, target = SETTLER, operator = target) =>
  encodeFunctionData({ abi: holder, args: [h(operator), h(sell), amount, h(target), encodeFunctionData({ abi: settler, args: [{ recipient: h(to), buyToken: h(buy), minAmountOut: min }, ["0x1234"], `0x${"0".repeat(64)}`] })] });

describe.each([["LCX router", LCX, viaCore, ZERO], ["LCX router with a fee", LCX, viaFee, ZERO], ["LCX fee contract", LCX_FEE, viaFee, ZERO], ["0x", ZEROEX, via0x, COIN]] as const)("402 Guard: swaps through %s", (_n, to, make, coin) => {
  it("allows a fair swap back to this wallet, also with an app label behind it", () => {
    expect(run(to, make())).toMatchObject({ action: "allow", spend: { bucket: "swaps", usd: 50n * ONE }, buys: [] });
    expect(run(to, concat([make(), "0xd6bb82cb865d8597"])).action).toBe("allow");
    expect(run(to, make({ sell: coin === COIN ? ZERO : coin, buy: USDC, amount: 10n ** 16n, min: 19_700_000n }), 10n ** 16n).action).toBe("allow");
  });

  it("refuses another recipient, a bad price, unlisted tokens and stray coins", () => {
    expect(run(to, make({ to: THIEF })).reason).toMatch(/another address/);
    expect(run(to, make({ min: 1n })).reason).toMatch(/below the market price/);
    expect(run(to, make({ buy: THIEF })).reason).toMatch(/not a listed token/);
    expect(run(to, make(), 1n).reason).toMatch(/coins sent/);
    expect(run(to, concat([make(), `0x${"00".repeat(200)}`])).action).toBe("refuse");
  });

  it("holds a swap over the limit and asks for a token check before a new token", () => {
    expect(run(to, make({ amount: 150_000_000n, min: 75n * 10n ** 15n })).action).toBe("hold");
    expect(run(to, make({ buy: NEW, min: 99n * 10n ** 18n }))).toMatchObject({ action: "allow", buys: [NEW] });
  });

  it("stays closed unless the policy switches it on", () => {
    const off = { ...RAW, swaps: { ...RAW.swaps, lcx: to === ZEROEX, zeroEx: to !== ZEROEX } };
    expect(run(to, make(), 0n, off).reason).toMatch(/not a contract the policy allows/);
  });
});

describe("402 Guard: swap contracts it must not trust", () => {
  it("reads an approval with an app label behind it", () => {
    const raw = { ...RAW, approvals: { spenders: [LCX], maxUsd: 100 } };
    const approve = (amount: bigint) => concat([encodeFunctionData({ abi: parseAbi(["function approve(address,uint256)"]), args: [h(LCX), amount] }), "0xd6bb82cb865d8597"]);
    expect(run(USDC, approve(50_000_000n), 0n, raw).action).toBe("allow");
    expect(run(USDC, approve(2n ** 256n - 1n), 0n, raw).action).toBe("refuse");
  });
  it("accepts only a Settler from 0x's registry", () => {
    expect(run(ZEROEX, via0x({}, THIEF)).reason).toMatch(/current 0x Settler/);
    expect(run(ZEROEX, via0x({}, SETTLER, THIEF)).reason).toMatch(/current 0x Settler/);
  });
  it("refuses LCX's market-maker call, whose code is not public", () => {
    expect(run(LCX, h(`0xa565fdcc${"0".repeat(640)}`)).reason).toMatch(/cannot be read/);
  });
});
