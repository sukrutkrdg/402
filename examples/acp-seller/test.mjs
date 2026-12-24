import test from "node:test";
import assert from "node:assert/strict";
import { planRequest, CHAINS } from "./seller.mjs";

const O = "https://402.com.tr";
test("base by default", () => {
  const p = planRequest({ address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" }, O);
  assert.equal(p.url, `${O}/api/x402/token-verdict?address=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`);
});
test("solana uses mint param", () => {
  const p = planRequest({ chain: "SOL", address: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" }, O);
  assert.equal(p.url, `${O}/api/x402/sol-token-verdict?mint=DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263`);
});
test("aliases", () => {
  assert.equal(planRequest({ chain: "arb", address: "0x" + "1".repeat(40) }, O).chain, "arbitrum");
  assert.equal(planRequest({ chain: "world-chain", address: "0x" + "1".repeat(40) }, O).chain, "worldchain");
});
test("rejects bad input", () => {
  assert.ok(planRequest(null).error);
  assert.ok(planRequest({ address: "0x123" }).error);
  assert.ok(planRequest({ chain: "solana", address: "0x" + "1".repeat(40) }).error);
  assert.ok(planRequest({ chain: "dogechain", address: "0x" + "1".repeat(40) }).error);
});
test("no query injection", () => {
  assert.ok(planRequest({ address: "0x" + "1".repeat(40) + "&x=1" }).error);
});
test("14 chains", () => assert.equal(Object.keys(CHAINS).length, 14));

import { planSwap, offeringOf, SWAP_CHAINS } from "./seller.mjs";
const T = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
test("swap: base url with policy", () => {
  const p = planSwap({ sell: "USDC", buy: "0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed", amount: "10", taker: T, maxSlippageBps: 100, maxTradeUsd: "50" }, O);
  assert.equal(p.url, `${O}/api/x402/safe-swap?sell=USDC&buy=0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed&amount=10&taker=${T}&maxSlippageBps=100&slippage=100&maxTradeUsd=50`);
});
test("swap: solana needs a solana taker", () => {
  assert.ok(planSwap({ chain: "solana", sell: "USDC", buy: "SOL", amount: "1", taker: T }).error);
  const p = planSwap({ chain: "sol", sell: "USDC", buy: "SOL", amount: "1", taker: "4au4N6Z5rWjzS8BFw5Xk5mZgV5L6dU3uUyYQm5tuSxCt" }, O);
  assert.ok(p.url.startsWith(`${O}/api/x402/sol-safe-swap?`));
});
test("swap: rejects bad input", () => {
  assert.ok(planSwap({ sell: "USDC", buy: "ETH", amount: "0", taker: T }).error);
  assert.ok(planSwap({ sell: "USDC", buy: "ETH", amount: "-1", taker: T }).error);
  assert.ok(planSwap({ sell: "US DC", buy: "ETH", amount: "1", taker: T }).error);
  assert.ok(planSwap({ sell: "USDC", buy: "ETH", amount: "1", taker: "0x12" }).error);
  assert.ok(planSwap({ sell: "USDC", buy: "ETH", amount: "1", taker: T, maxSlippageBps: 5000 }).error);
  assert.ok(planSwap({ sell: "USDC", buy: "ETH", amount: "1", taker: T, minVerdict: "AVOID" }).error);
  assert.ok(planSwap({ chain: "dogechain", sell: "USDC", buy: "ETH", amount: "1", taker: T }).error);
});
test("swap: no stock swaps, 14 chains", () => {
  assert.equal(Object.keys(SWAP_CHAINS).length, 14);
  assert.ok(!Object.values(SWAP_CHAINS).includes("stock-safe-swap"));
});
test("offering dispatch", () => {
  assert.equal(offeringOf("safe_swap"), "safe_swap");
  assert.equal(offeringOf("token_verdict"), "token_verdict");
  assert.equal(offeringOf(undefined), null);
  assert.equal(offeringOf("generateMeme"), null);
});

import { planSimple, offeringSpec, SIMPLE } from "./seller.mjs";
const A = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
test("simple offerings map to endpoints", () => {
  assert.equal(planSimple("approval_advisor", { address: A }, O).url, `${O}/api/x402/approval-advisor?address=${A}`);
  assert.equal(planSimple("know_your_agent", { address: A }, O).url, `${O}/api/x402/know-your-agent?agent=${A}`);
  assert.equal(planSimple("batch_risk", { addresses: [A, A] }, O).url, `${O}/api/x402/batch-risk?addresses=${A},${A}`);
  assert.ok(planSimple("batch_risk", { addresses: Array(11).fill(A) }).error);
  assert.ok(planSimple("safe_to_send", { address: "0x12" }).error);
});
test("prices are site price + 0.02 and cover the call", () => {
  for (const [k, o] of Object.entries(SIMPLE)) {
    assert.equal(Math.round((o.price - o.cost) * 100), 2, k);
    assert.equal(offeringSpec(k).price, o.price);
  }
  assert.equal(offeringOf("portfolio_scan"), "portfolio_scan");
});
