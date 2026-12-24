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
