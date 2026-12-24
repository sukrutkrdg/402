import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { parseAssets, parseQuote } from "@/lib/robinhood/rhj-api";
import { pegReference } from "@/lib/rh-services";

// Shapes copied from api.robinhood.com/rhj on 2026-12-24.
const quote = { quotes: [{ tokenSymbol: "AAPL", bid: "344.63", ask: "344.64", isTradingHalt: false, generatedAt: "2026-12-24T17:38:42Z", tokenBid: "345.005859324781893896", tokenAsk: "345.015870230951547782" }] };

describe("Robinhood official Stock Token API", () => {
  it("parses the asset list to chain-4663 addresses with ISIN and multiplier", () => {
    const a = parseAssets({ assets: [{ tokenSymbol: "CRM", tokenName: "Salesforce • Robinhood Token", deployments: [{ contractAddress: "0xd95B44124e475743a7589e68F3D74008A5536D44", chainId: 4663 }], currentMultiplier: "1.003099445166393019", pendingMultiplier: "", status: "ASSET_STATUS_ACTIVE", isin: "US79466L3024" }, { tokenSymbol: "X", deployments: [{ contractAddress: "0x1", chainId: 1 }] }] });
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ symbol: "CRM", name: "Salesforce", address: "0xd95b44124e475743a7589e68f3d74008a5536d44", isin: "US79466L3024", pendingMultiplier: null, active: true });
    expect(a[0].multiplier).toBeCloseTo(1.0031, 4);
  });
  it("parses a quote with the token mid and the halt flag", () => {
    const q = parseQuote(quote)!;
    expect(q.mid).toBeCloseTo(344.635, 3);
    expect(q.tokenMid).toBeCloseTo(345.0109, 3);
    expect(q.halted).toBe(false);
    expect(parseQuote({ quotes: [{ ...quote.quotes[0], isTradingHalt: true }] })!.halted).toBe(true);
    expect(parseQuote({ quotes: [] })).toBeNull();
  });
  it("pegs against the issuer's token quote first, then the underlying, then the market price", () => {
    const q = parseQuote(quote)!;
    expect(pegReference(q, 300)!.source).toBe("robinhood_token_quote");
    expect(pegReference({ ...q, tokenMid: null }, 300)!.source).toBe("robinhood_underlying_quote");
    expect(pegReference(null, 300)).toEqual({ price: 300, source: "market_last_price" });
    expect(pegReference(null, null)).toBeNull();
  });
});
