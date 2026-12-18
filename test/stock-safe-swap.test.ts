import { describe, it, expect } from "vitest";
import { eligibilityChecks, priceCheck, guardLifiTransaction, LIFI_DIAMOND, type LifiTx } from "@/lib/stock-safe-swap";
import { paramsFrom } from "@/lib/effective-price";

const TAKER = "0xAbCdEf0000000000000000000000000000001234";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const NVDA = "0x5555555555555555555555555555555555555555";

describe("stock-safe-swap eligibility", () => {
  it("needs the not-a-US-person statement", () => {
    expect(eligibilityChecks(undefined, "TR")[0].ok).toBe(false);
    expect(eligibilityChecks("0", "TR")[0].ok).toBe(false);
    expect(eligibilityChecks("1", "TR").every((c) => c.ok)).toBe(true);
  });
  it("refuses a US request even with the statement", () => {
    expect(eligibilityChecks("1", "US")[1].ok).toBe(false);
    expect(eligibilityChecks("1", "us")[1].ok).toBe(false);
  });
  it("the request country cannot be set from the query", () => {
    const service = { id: "stock-safe-swap", requestCountry: true, params: [{ name: "sell" }] } as never;
    const req = new Request("https://402.com.tr/api/x402/stock-safe-swap?sell=USDC&requestCountry=TR", { headers: { "x-vercel-ip-country": "US" } });
    expect(paramsFrom(req, service).requestCountry).toBe("US");
  });
});

describe("stock-safe-swap price guard", () => {
  const base = { reference: 100, referenceFrozen: false };
  it("passes a buy within 1%", () => {
    const r = priceCheck({ ...base, side: "buy", usdc: 100, shares: 0.995, sharesMin: 0.99, usdcMin: null });
    expect(r.check.ok).toBe(true);
    expect(r.worst.ok).toBe(true);
  });
  it("stops an absurd buy quote (the 2026-12-16 illiquid-pool case)", () => {
    const r = priceCheck({ ...base, side: "buy", usdc: 100, shares: 0.1, sharesMin: 0.09, usdcMin: null });
    expect(r.check.ok).toBe(false);
  });
  it("stops a sell that pays well under the reference", () => {
    const r = priceCheck({ ...base, side: "sell", usdc: 90, shares: 1, sharesMin: null, usdcMin: 89 });
    expect(r.check.ok).toBe(false);
  });
  it("passes a fair sell", () => {
    const r = priceCheck({ ...base, side: "sell", usdc: 99.6, shares: 1, sharesMin: null, usdcMin: 99.1 });
    expect(r.check.ok).toBe(true);
    expect(r.worst.ok).toBe(true);
  });
  it("stops when the guaranteed minimum is far worse than the quote", () => {
    const r = priceCheck({ ...base, side: "buy", usdc: 100, shares: 1, sharesMin: 0.9, usdcMin: null });
    expect(r.check.ok).toBe(true);
    expect(r.worst.ok).toBe(false);
  });
  it("stops when the route gives no minimum", () => {
    expect(priceCheck({ ...base, side: "buy", usdc: 100, shares: 1, sharesMin: null, usdcMin: null }).worst.ok).toBe(false);
  });
});

describe("stock-safe-swap transaction guard", () => {
  const good: LifiTx = {
    action: { fromToken: { address: USDC }, toToken: { address: NVDA }, fromAmount: "100000000", toAddress: TAKER },
    estimate: { toAmount: "100000000", approvalAddress: LIFI_DIAMOND },
    transactionRequest: { to: LIFI_DIAMOND, from: TAKER, chainId: 8453, value: "0x0", data: `0xdeadbeef${TAKER.slice(2).toLowerCase()}` },
  };
  const want = { sellToken: USDC, buyToken: NVDA, amountBaseUnits: "100000000", taker: TAKER };
  it("passes a clean LiFi transaction", () => {
    expect(guardLifiTransaction(good, want).every((c) => c.ok)).toBe(true);
  });
  const bad = (patch: (q: LifiTx) => LifiTx, rule: RegExp) => {
    const failed = guardLifiTransaction(patch(structuredClone(good)), want).filter((c) => !c.ok);
    expect(failed.some((c) => rule.test(c.rule))).toBe(true);
  };
  it("refuses an unknown target", () => bad((q) => ({ ...q, transactionRequest: { ...q.transactionRequest, to: "0x9999999999999999999999999999999999999999" } }), /known swap contract/));
  it("refuses a payout to someone else", () => bad((q) => ({ ...q, action: { ...q.action, toAddress: "0x9999999999999999999999999999999999999999" } }), /pays out/));
  it("refuses another approval spender", () => bad((q) => ({ ...q, estimate: { ...q.estimate, approvalAddress: "0x9999999999999999999999999999999999999999" } }), /approval/));
  it("refuses ETH value", () => bad((q) => ({ ...q, transactionRequest: { ...q.transactionRequest, value: "1" } }), /no ETH/));
  it("refuses a different amount", () => bad((q) => ({ ...q, action: { ...q.action, fromAmount: "100000001" } }), /exactly the amount/));
  it("refuses a different output token", () => bad((q) => ({ ...q, action: { ...q.action, toToken: { address: USDC } } }), /buys the token/));
  it("refuses another chain", () => bad((q) => ({ ...q, transactionRequest: { ...q.transactionRequest, chainId: 1 } }), /Base mainnet/));
});
