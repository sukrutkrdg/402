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
    // US territories and comprehensively sanctioned jurisdictions are refused too (0x RWA terms).
    for (const c of ["PR", "GU", "VI"]) expect(eligibilityChecks("1", c)[1].ok).toBe(false);
    for (const c of ["CU", "IR", "KP", "SY"]) expect(eligibilityChecks("1", c)[2].ok).toBe(false);
    expect(eligibilityChecks("1", "UA", "43")[2].ok).toBe(false);
    expect(eligibilityChecks("1", "UA", "UA-14")[2].ok).toBe(false);
    expect(eligibilityChecks("1", "UA", "30").every((c) => c.ok)).toBe(true);
    expect(eligibilityChecks("1", "TR").every((c) => c.ok)).toBe(true);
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
    estimate: { toAmount: "100000000", toAmountMin: "99500000", approvalAddress: LIFI_DIAMOND },
    // selector, a transaction id word, the receiver word, the minimum-out word
    transactionRequest: { to: LIFI_DIAMOND, from: TAKER, chainId: 8453, value: "0x0", data: `0xdeadbeef${"0".repeat(64)}${TAKER.slice(2).toLowerCase().padStart(64, "0")}${BigInt("99500000").toString(16).padStart(64, "0")}` },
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
  it("refuses calldata that only contains the address inside another word", () =>
    bad((q) => ({ ...q, transactionRequest: { ...q.transactionRequest, data: `0xdeadbeef${("ff" + TAKER.slice(2).toLowerCase()).padStart(64, "0")}${(99500000).toString(16).padStart(64, "0")}` } }), /pays out/));
  it("refuses calldata without the quoted minimum", () =>
    bad((q) => ({ ...q, estimate: { ...q.estimate, toAmountMin: "99500001" } }), /quoted minimum/));
  it("refuses another chain", () => bad((q) => ({ ...q, transactionRequest: { ...q.transactionRequest, chainId: 1 } }), /Base mainnet/));
});

describe("stock-safe-swap paid with ETH", () => {
  const NATIVE_ = "0x0000000000000000000000000000000000000000";
  const wei = "3000000000000000"; // 0.003 ETH
  const good: LifiTx = {
    action: { fromToken: { address: NATIVE_ }, toToken: { address: NVDA }, fromAmount: wei, toAddress: TAKER },
    estimate: { toAmount: "3286109", toAmountMin: "3269678", approvalAddress: LIFI_DIAMOND },
    transactionRequest: { to: LIFI_DIAMOND, from: TAKER, chainId: 8453, value: "0xaa87bee538000", data: `0xdeadbeef${"0".repeat(64)}${TAKER.slice(2).toLowerCase().padStart(64, "0")}${BigInt("3269678").toString(16).padStart(64, "0")}` },
  };
  const want = { sellToken: NATIVE_, buyToken: NVDA, amountBaseUnits: wei, taker: TAKER };
  it("passes when the transaction sends exactly the ETH sold", () => {
    const c = guardLifiTransaction(good, want);
    expect(c.every((x) => x.ok)).toBe(true);
    expect(c.some((x) => x.rule === "sends exactly the ETH sold")).toBe(true);
  });
  it("refuses a transaction that sends more ETH than sold", () => {
    const q = { ...good, transactionRequest: { ...good.transactionRequest, value: "0xaa87bee538001" } };
    expect(guardLifiTransaction(q, want).find((x) => x.rule === "sends exactly the ETH sold")!.ok).toBe(false);
  });
  it("prices the ETH at the reference: paying ~1% over the stock's reference passes, 4% over stops", () => {
    // 0.003 ETH at $1469 = $4.407 for 0.03286 shares → $134.1/share vs reference 133 (+0.84%)
    expect(priceCheck({ reference: 133, referenceFrozen: false, side: "buy", usdc: 0.003 * 1469, shares: 0.03286109, sharesMin: 0.0327, usdcMin: null }).check.ok).toBe(true);
    expect(priceCheck({ reference: 128, referenceFrozen: false, side: "buy", usdc: 0.003 * 1469, shares: 0.03286109, sharesMin: 0.0327, usdcMin: null }).worst.ok).toBe(false);
  });
});

import { limitChecks } from "@/lib/stock-safe-swap";

describe("stock-safe-swap caller limits (on the worst fill)", () => {
  const buy = { side: "buy" as const, usdc: 100, shares: 0.5, sharesMin: 0.49, usdcMin: null, reference: 200, limitPrice: null, maxPremiumBps: null };
  it("no limits, no checks", () => expect(limitChecks(buy)).toEqual([]));
  it("a buy limit is judged on the minimum shares, not the estimate", () => {
    // estimate $200/share, worst $204.08/share
    expect(limitChecks({ ...buy, limitPrice: 205 })[0].ok).toBe(true);
    expect(limitChecks({ ...buy, limitPrice: 202 })[0].ok).toBe(false);
  });
  it("maxPremiumBps caps the worst fill against the reference", () => {
    expect(limitChecks({ ...buy, maxPremiumBps: 250 })[0].ok).toBe(true); // +2.04%
    expect(limitChecks({ ...buy, maxPremiumBps: 100 })[0].ok).toBe(false);
  });
  it("a sell limit is a floor on the minimum USDC", () => {
    const sell = { side: "sell" as const, usdc: 99, shares: 0.5, sharesMin: null, usdcMin: 98, reference: 200, limitPrice: 195, maxPremiumBps: null };
    expect(limitChecks(sell)[0].ok).toBe(true); // worst $196
    expect(limitChecks({ ...sell, limitPrice: 197 })[0].ok).toBe(false);
  });
});
