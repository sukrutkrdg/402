import { afterEach, describe, expect, it, vi } from "vitest";
import { bridgeRoute } from "@/lib/bridge-route";

/** LiFi stub: token lookups answer per chain; the quote echoes what it was asked. */
function stubLifi(decimals: Record<number, number>) {
  const quotes: URLSearchParams[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const u = new URL(url);
    if (u.pathname === "/v1/token") {
      const d = decimals[Number(u.searchParams.get("chain"))];
      return new Response(JSON.stringify(d === undefined ? { message: "not found" } : { symbol: u.searchParams.get("token"), decimals: d }), { status: d === undefined ? 404 : 200 });
    }
    quotes.push(u.searchParams);
    return new Response(JSON.stringify({
      tool: "across",
      action: { fromToken: { symbol: "USDC", decimals: 18 }, toToken: { symbol: "USDC", decimals: 6 } },
      estimate: { toAmount: "99000000", executionDuration: 60, gasCosts: [], feeCosts: [] },
      transactionRequest: { to: "0x" + "12".repeat(20), data: "0x", value: "0", chainId: 56 },
    }), { status: 200 });
  }));
  return quotes;
}

afterEach(() => vi.unstubAllGlobals());

describe("bridge-route decimals come from the source chain", () => {
  it("100 USDC from BNB Chain is 100e18 base units, not 100e6", async () => {
    const quotes = stubLifi({ 56: 18, 8453: 6 });
    await bridgeRoute({ from: "bsc", to: "base", token: "USDC", amount: "100" });
    expect(quotes[0].get("fromChain")).toBe("56");
    expect(quotes[0].get("fromAmount")).toBe((100n * 10n ** 18n).toString());
  });

  it("100 USDC from Base stays 100e6", async () => {
    const quotes = stubLifi({ 56: 18, 8453: 6 });
    await bridgeRoute({ from: "base", to: "bsc", token: "USDC", amount: "100" });
    expect(quotes[0].get("fromAmount")).toBe("100000000");
  });

  it("knows the new chain names", async () => {
    const quotes = stubLifi({ 80094: 6, 480: 6 });
    await bridgeRoute({ from: "berachain", to: "worldchain", token: "USDC", amount: "1" });
    expect([quotes[0].get("fromChain"), quotes[0].get("toChain")]).toEqual(["80094", "480"]);
  });

  it("refuses more decimals than the token has, and a symbol LiFi does not know there", async () => {
    stubLifi({ 8453: 6 });
    await expect(bridgeRoute({ from: "base", to: "arbitrum", token: "USDC", amount: "1.1234567" })).rejects.toThrow(/decimals/);
    await expect(bridgeRoute({ from: "scroll", to: "base", token: "DAI", amount: "1" })).rejects.toThrow(/not a token LiFi knows/);
  });
});
