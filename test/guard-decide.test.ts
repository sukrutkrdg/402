import { describe, expect, it } from "vitest";
import { encodeFunctionData, erc20Abi, parseAbi } from "viem";
import { decide } from "../guard/src/decide.mjs";
import { loadPolicy, PRICE_SCALE } from "../guard/src/policy.mjs";

const AGENT = "0x00000000000000000000000000000000000a9e17";
const SHOP = "0x3333000000000000000000000000000000004444";
const STRANGER = "0x5555000000000000000000000000000000006666";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const WETH = "0x4200000000000000000000000000000000000006";
const ROUTER = "0x2626664c2603336e57b271c5c0b26f421741e481";
const NOW = 1_800_000_000;
const RAW = {
  chainId: 8453, nativeUsd: 3000, wrappedNative: WETH,
  tokens: [{ symbol: "USDC", address: USDC, decimals: 6, usd: 1, trusted: true }, { symbol: "WETH", address: WETH, decimals: 18, usd: 3000 }],
  payees: [SHOP], payments: { maxUsd: 50, dailyUsd: 100 },
  x402: { token: USDC, maxUsd: 0.5, dailyUsd: 5 },
  approvals: { spenders: [ROUTER], maxUsd: 100 },
  swaps: { router: ROUTER, maxSlippageBps: 100, maxUsd: 100, dailyUsd: 500 },
  signIn: { domains: ["app.example.com"] },
};
const none = { payments: 0n, x402: 0n, swaps: 0n };
const ctx = (spent = {}) => ({
  policy: loadPolicy(RAW), agent: AGENT, now: NOW, nativePrice: 3000n * PRICE_SCALE,
  prices: new Map([[USDC, PRICE_SCALE], [WETH, 3000n * PRICE_SCALE]]), spent: { ...none, ...spent },
});
const run = (method: string, params: unknown[], spent = {}) => decide({ method, params }, ctx(spent));
const send = (tx: object, spent = {}) => run("eth_sendTransaction", [{ from: AGENT, ...tx }], spent);
const erc20 = (functionName: "transfer" | "approve", to: string, amount: bigint) => encodeFunctionData({ abi: erc20Abi, functionName, args: [to as `0x${string}`, amount] });
const usd = (n: number) => BigInt(n * 1e6);

describe("402 Guard: payments and approvals", () => {
  it("pays listed payees, holds above a limit, refuses strangers", () => {
    expect(send({ to: USDC, data: erc20("transfer", SHOP, usd(50)) }).action).toBe("allow");
    expect(send({ to: USDC, data: erc20("transfer", SHOP, usd(51)) }).action).toBe("hold");
    expect(send({ to: USDC, data: erc20("transfer", SHOP, usd(20)) }, { payments: 90n * PRICE_SCALE }).action).toBe("hold");
    expect(send({ to: USDC, data: erc20("transfer", STRANGER, 1n) }).action).toBe("refuse");
    expect(send({ to: "0x3333aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa4444", value: "0x1" }).reason).toMatch(/looks like/);
  });

  it("caps approvals, and always lets one be removed", () => {
    expect(send({ to: USDC, data: erc20("approve", ROUTER, usd(100)) }).action).toBe("allow");
    expect(send({ to: USDC, data: erc20("approve", ROUTER, 2n ** 256n - 1n) }).action).toBe("refuse");
    expect(send({ to: USDC, data: erc20("approve", STRANGER, 1n) }).action).toBe("refuse");
    expect(send({ to: USDC, data: erc20("approve", STRANGER, 0n) }).action).toBe("allow");
  });

  it("refuses anything it cannot fully account for", () => {
    const pay = { to: USDC, data: erc20("transfer", SHOP, 1n) };
    expect(send({ ...pay, data: `${pay.data}00` }).action).toBe("refuse");
    expect(send({ ...pay, input: "0x" }).reason).toMatch(/differ/);
    expect(send({ ...pay, authorizationList: [] }).action).toBe("refuse");
    expect(send({ ...pay, chainId: 1 }).action).toBe("refuse");
    expect(send({ ...pay, gas: "0x5208", maxFeePerGas: "0xffffffffffff" }).reason).toMatch(/gas/);
    expect(send({ data: "0x00" }).action).toBe("refuse");
    for (const m of ["eth_sign", "eth_signTransaction", "wallet_sendCalls"]) expect(run(m, [AGENT, "0x00"]).action).toBe("refuse");
    expect(decide(null, ctx()).action).toBe("refuse");
  });
});

describe("402 Guard: swaps", () => {
  const abi = parseAbi([
    "struct S { address tokenIn; address tokenOut; uint24 fee; address recipient; uint256 amountIn; uint256 amountOutMinimum; uint160 sqrtPriceLimitX96; }",
    "function exactInputSingle(S params)", "function unwrapWETH9(uint256 min, address to)", "function multicall(bytes[] data)",
  ]);
  const swap = (o = {}) => encodeFunctionData({ abi, functionName: "exactInputSingle", args: [{ tokenIn: USDC, tokenOut: WETH, fee: 500, recipient: AGENT, amountIn: usd(30), amountOutMinimum: 99n * 10n ** 14n, sqrtPriceLimitX96: 0n, ...o } as never] });
  const batch = (...d: `0x${string}`[]) => encodeFunctionData({ abi, functionName: "multicall", args: [d] });
  const unwrap = (min: bigint, to: string) => encodeFunctionData({ abi, functionName: "unwrapWETH9", args: [min, to as `0x${string}`] });

  it("needs a fair floor and the output back in this wallet", () => {
    expect(send({ to: ROUTER, data: swap() })).toMatchObject({ action: "allow", buys: [WETH] });
    expect(send({ to: ROUTER, data: swap({ amountOutMinimum: 98n * 10n ** 14n }) }).reason).toMatch(/market price/);
    expect(send({ to: ROUTER, data: swap({ recipient: STRANGER }) }).action).toBe("refuse");
    expect(send({ to: ROUTER, data: swap({ amountIn: 0n }) }).action).toBe("refuse");
    expect(send({ to: ROUTER, data: swap({ tokenOut: STRANGER }) }).reason).toMatch(/not a listed token/);
    expect(send({ to: ROUTER, data: swap(), value: "0x1" }).action).toBe("refuse");
  });

  it("follows the output through the router", () => {
    const inside = swap({ recipient: "0x0000000000000000000000000000000000000002", amountOutMinimum: 0n });
    expect(send({ to: ROUTER, data: batch(inside, unwrap(99n * 10n ** 14n, AGENT)) }).action).toBe("allow");
    expect(send({ to: ROUTER, data: batch(inside, unwrap(99n * 10n ** 14n, STRANGER)) }).action).toBe("refuse");
    expect(send({ to: ROUTER, data: batch(inside, unwrap(1n, AGENT)) }).action).toBe("refuse");
    expect(send({ to: ROUTER, data: batch(inside) }).action).toBe("refuse");
    expect(send({ to: ROUTER, data: batch(batch(swap())) }).action).toBe("refuse");
  });
});

describe("402 Guard: signatures", () => {
  const types = { TransferWithAuthorization: [["from", "address"], ["to", "address"], ["value", "uint256"], ["validAfter", "uint256"], ["validBefore", "uint256"], ["nonce", "bytes32"]].map(([name, type]) => ({ name, type })) };
  const x402 = (message = {}, domain = {}, spent = {}) => run("eth_signTypedData_v4", [AGENT, {
    types, primaryType: "TransferWithAuthorization",
    domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC, ...domain },
    message: { from: AGENT, to: STRANGER, value: "400000", validAfter: "0", validBefore: String(NOW + 600), nonce: `0x${"1".repeat(64)}`, ...message },
  }], spent);

  it("pays unknown x402 services only small, short-lived amounts", () => {
    expect(x402()).toMatchObject({ action: "allow", spend: { bucket: "x402" } });
    expect(x402({ value: "25000000" }).action).toBe("hold");
    expect(x402({}, {}, { x402: 5n * PRICE_SCALE }).action).toBe("hold");
    expect(x402({ validBefore: String(NOW + 86_400) }).action).toBe("refuse");
    expect(x402({ value: "-1" }).action).toBe("refuse");
    expect(x402({ extra: 1 }).action).toBe("refuse");
    expect(x402({}, { chainId: 1 }).action).toBe("refuse");
    expect(x402({}, { verifyingContract: STRANGER }).action).toBe("refuse");
  });

  it("signs in only to listed sites", () => {
    const login = (domain: string, uri: string) => run("personal_sign", [`${domain} wants you to sign in with your Ethereum account:\n${AGENT}\n\nHello\n\nURI: ${uri}\nVersion: 1\nChain ID: 8453\nNonce: abcdefgh1\nIssued At: ${new Date(NOW * 1000).toISOString()}`, AGENT]).action;
    expect(login("app.example.com", "https://app.example.com/login")).toBe("allow");
    expect(login("app.example.com", "https://evil.example/login")).toBe("refuse");
    expect(login("evil.example", "https://evil.example")).toBe("refuse");
    expect(run("personal_sign", ["hello", AGENT]).action).toBe("refuse");
  });
});

describe("402 Guard: policy", () => {
  it("rejects typos instead of ignoring them", () => {
    expect(() => loadPolicy({ ...RAW, payment: {} })).toThrow(/unknown setting/);
    expect(() => loadPolicy({ ...RAW, payees: ["0x1"] })).toThrow(/not an address/);
    expect(() => loadPolicy({ ...RAW, swaps: { ...RAW.swaps, maxSlippageBps: 5000 } })).toThrow(/maxSlippageBps/);
  });
});
