import { describe, it, expect, afterEach, vi } from "vitest";
import { priceImpactCheck, dexUsdPrices } from "@/lib/market-price-check";

/**
 * The transaction guard holds a route to its own quote; this holds the quote to
 * the market. A quote that is honest about a terrible price (drained pool) gets
 * through slippage and the guard, and only an outside price catches it.
 */

const WETH = "0x4200000000000000000000000000000000000006";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const MEME = "0x1111111111111111111111111111111111111111";
const NATIVE = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";

function stubPairs(pairs: unknown[]) {
  const f = vi.fn().mockResolvedValue({ ok: true, json: async () => pairs });
  vi.stubGlobal("fetch", f);
  return f;
}

afterEach(() => vi.unstubAllGlobals());

const pairs = [
  // WETH/USDC, deep: ETH = $3000
  { chainId: "base", baseToken: { address: WETH }, quoteToken: { address: USDC }, priceUsd: "3000", priceNative: "3000", liquidity: { usd: 5_000_000 } },
  // MEME/WETH: MEME = $0.5, MEME priced as base
  { chainId: "base", baseToken: { address: MEME }, quoteToken: { address: WETH }, priceUsd: "0.5", priceNative: "0.000166", liquidity: { usd: 200_000 } },
  // A thin pair with an absurd price must be ignored
  { chainId: "base", baseToken: { address: MEME }, quoteToken: { address: USDC }, priceUsd: "99", liquidity: { usd: 500 } },
];

describe("dexUsdPrices", () => {
  it("takes the deepest pair, derives a quote-side price, ignores thin pairs and other chains", async () => {
    stubPairs([...pairs, { chainId: "ethereum", baseToken: { address: USDC }, priceUsd: "5", liquidity: { usd: 9e9 } }]);
    const p = await dexUsdPrices("base", [WETH, MEME, USDC]);
    expect(p.get(WETH.toLowerCase())).toBe(3000);
    expect(p.get(MEME.toLowerCase())).toBe(0.5);
    expect(p.get(USDC.toLowerCase())).toBeCloseTo(1, 5); // 3000 / 3000, from the WETH/USDC pair
  });

  it("returns nothing when DexScreener is down", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("down")));
    expect((await dexUsdPrices("base", [WETH])).size).toBe(0);
  });
});

describe("priceImpactCheck", () => {
  const base = { chainId: "base", weth: WETH, maxLossPct: 10 };

  it("passes a fair quote (native ETH priced as WETH)", async () => {
    stubPairs(pairs);
    // 1 ETH ($3000) → 5,900 MEME ($2,950): -1.67%
    const c = await priceImpactCheck({ ...base, sell: { address: NATIVE, amount: "1" }, buy: { address: MEME, amount: "5900" } });
    expect(c.ok).toBe(true);
    expect(c.detail).toContain("-1.67%");
  });

  it("STOPs a quote that loses more than the limit against the market", async () => {
    stubPairs(pairs);
    // 1 ETH ($3000) → 3,000 MEME ($1,500): -50%
    const c = await priceImpactCheck({ ...base, sell: { address: NATIVE, amount: "1" }, buy: { address: MEME, amount: "3000" } });
    expect(c.ok).toBe(false);
    expect(c.detail).toContain("-50.00%");
  });

  it("passes with a note when one side cannot be priced (fail-open)", async () => {
    stubPairs([]);
    const c = await priceImpactCheck({ ...base, sell: { address: USDC, amount: "10" }, buy: { address: MEME, amount: "1" } });
    expect(c.ok).toBe(true);
    expect(c.detail).toMatch(/not checked/);
  });

  it("does not price a wrap", async () => {
    const f = stubPairs(pairs);
    const c = await priceImpactCheck({ ...base, sell: { address: NATIVE, amount: "1" }, buy: { address: WETH, amount: "1" } });
    expect(c.ok).toBe(true);
    expect(f).not.toHaveBeenCalled();
  });
});

describe("priceImpactCheck with usdStables", () => {
  it("prices a chain's USD stable at $1 when its deepest pool is broken (Linea USDC = $2.63, 2026-12-24)", async () => {
    const LUSDC = "0x176211869ca2b568f2a7d4ee941e073a821ee1ff";
    const LUSDT = "0xa219439258ca9da29e9cc4ce5596924745e12b93";
    const WBTC = "0x3aab2285ddcddad8edf438c1bab47e1a9d05a9b4";
    stubPairs([
      { chainId: "linea", baseToken: { address: LUSDC }, quoteToken: { address: LUSDT }, priceUsd: "2.63", priceNative: "2.63", liquidity: { usd: 344_000 } },
      { chainId: "linea", baseToken: { address: WBTC }, quoteToken: { address: WETH }, priceUsd: "45857", priceNative: "29.9", liquidity: { usd: 24_000 } },
    ]);
    const args = { chainId: "linea", weth: WETH, maxLossPct: 10, sell: { address: LUSDC, amount: "10" }, buy: { address: WBTC, amount: "0.000209" } };
    expect((await priceImpactCheck(args)).ok).toBe(false); // the old behaviour: -63%
    const c = await priceImpactCheck({ ...args, usdStables: [LUSDC, LUSDT] });
    expect(c.ok).toBe(true);
    expect(c.detail).toContain("$10.00 in");
  });
});
