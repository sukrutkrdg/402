import { describe, it, expect, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/swap/quote/route";
import { GET as preview } from "@/app/api/swap/cross-preview/route";
import { _resetNearCaches } from "@/lib/near-rpc";
import { CROSS_CHAINS, addressProblem, crossAsset } from "@/lib/cross-chain-page";
import { onNearPage } from "@/lib/swap-page-tokens";
import { stubNear } from "./stubs/near-stub";

afterEach(() => {
  vi.unstubAllGlobals();
  _resetNearCaches();
});

const chain = (k: string) => CROSS_CHAINS.find((c) => c.key === k)!;
const ip = () => `10.1.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}`;

describe("cross-chain tab: chains, tokens, addresses", () => {
  it("every chain has tokens; EVM chains carry a chain id and 0x contracts", () => {
    for (const c of CROSS_CHAINS) {
      expect(c.tokens.length).toBeGreaterThan(0);
      if (c.kind === "evm") {
        expect(c.evmId).toBeGreaterThan(0);
        for (const t of c.tokens) if (t.contract) expect(t.contract).toMatch(/^0x[0-9a-f]{40}$/);
      }
    }
    // BNB Chain stablecoins are 18 decimals; a 6 here would quote a trillionth.
    expect(chain("bsc").tokens.find((t) => t.sym === "USDC")!.decimals).toBe(18);
  });

  it("SYM@chain values resolve, and are accepted by the page's quote route", () => {
    expect(crossAsset("USDC@base")?.token.contract).toBe("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(crossAsset("sol@sol")?.chain.name).toBe("Solana");
    expect(crossAsset("PEPE@base")).toBeNull();
    expect(onNearPage("BTC@btc")).toBe(true);
    expect(onNearPage("USDC")).toBe(true); // the old short list still works
    expect(onNearPage("PEPE@base")).toBe(false);
  });

  it("checks an address against its chain", () => {
    expect(addressProblem(chain("base"), "0x973a31858f4d2125f48c880542da11a2796f12d6")).toBeNull();
    expect(addressProblem(chain("base"), "alice.near")).toMatch(/Not a Base address/);
    expect(addressProblem(chain("sol"), "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v")).toBeNull();
    expect(addressProblem(chain("sol"), "0x973a31858f4d2125f48c880542da11a2796f12d6")).toMatch(/Solana/);
    expect(addressProblem(chain("btc"), "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq")).toBeNull();
    expect(addressProblem(chain("btc"), "bc1QAR0")).toMatch(/Bitcoin/);
    expect(addressProblem(chain("near"), "alice.near")).toBeNull();
    expect(addressProblem(chain("near"), "a".repeat(64).replace(/a/g, "f"))).toBeNull();
    expect(addressProblem(chain("tron"), "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t")).toBeNull();
    expect(addressProblem(chain("ton"), "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs")).toBeNull();
    expect(addressProblem(chain("tron"), "")).toMatch(/Enter your Tron address/);
  });
});

const TOKENS = [
  { assetId: "nep141:base-usdc.omft.near", decimals: 6, blockchain: "base", symbol: "USDC", price: 1, contractAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" },
  { assetId: "nep141:sol.omft.near", decimals: 9, blockchain: "sol", symbol: "SOL", price: 57 },
];

describe("/api/swap/quote on the cross-chain tab", () => {
  const req = (body: unknown) => new NextRequest("https://402.com.tr/api/swap/quote", { method: "POST", body: JSON.stringify(body), headers: { "x-forwarded-for": ip() } });

  it("refuses a receive address that cannot be on the destination chain, before any deposit address", async () => {
    const quote = vi.fn();
    stubNear({ tokens: TOKENS, quote });
    const r = await POST(req({ from: "USDC@base", to: "SOL@sol", amount: "5", recipient: "0x973a31858f4d2125f48c880542da11a2796f12d6", refundTo: "0x973a31858f4d2125f48c880542da11a2796f12d6" }));
    expect(r.status).toBe(400);
    expect((await r.json()).error).toMatch(/Receive address: Not a Solana address/);
    expect(quote).not.toHaveBeenCalled();
  });

  it("refuses a refund address off the origin chain", async () => {
    stubNear({ tokens: TOKENS });
    const r = await POST(req({ from: "USDC@base", to: "SOL@sol", amount: "5", recipient: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", refundTo: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" }));
    expect(r.status).toBe(400);
    expect((await r.json()).error).toMatch(/Refund address: Not a Base address/);
  });

  it("a valid pair returns the deposit with the origin contract and decimals, for the wallet-send check", async () => {
    stubNear({
      tokens: TOKENS,
      quote: () => ({ quote: { depositAddress: "0x" + "ab".repeat(20), amountIn: "5000000", amountInFormatted: "5", amountOut: "86000000", amountOutFormatted: "0.086", minAmountOut: "85140000" } }),
    });
    const r = await POST(req({ from: "USDC@base", to: "SOL@sol", amount: "5", recipient: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", refundTo: "0x973a31858f4d2125f48c880542da11a2796f12d6" }));
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.from).toMatchObject({ contract: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", decimals: 6, chain: "base" });
    expect(j.deposit).toMatchObject({ amount: "5", amountBaseUnits: "5000000", chain: "base" });
  });
});

describe("/api/swap/cross-preview", () => {
  const get = (qs: string) => preview(new NextRequest(`https://402.com.tr/api/swap/cross-preview?${qs}`, { headers: { "x-forwarded-for": ip() } }));

  it("prices a pair with a dry quote and no addresses", async () => {
    const seen: Record<string, unknown>[] = [];
    stubNear({
      tokens: TOKENS,
      quote: (b) => {
        seen.push(b);
        return { quote: { amountIn: "10000000", amountInFormatted: "10", amountInUsd: "10", amountOut: "172000000", amountOutFormatted: "0.172", amountOutUsd: "9.9", minAmountOut: "170280000", timeEstimate: 40 } };
      },
    });
    const r = await get("from=USDC@base&to=SOL@sol&amount=10");
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j).toMatchObject({ amountOut: "0.172", amountOutUsd: 9.9, costPct: 1, timeEstimateSec: 40 });
    expect(seen[0].dry).toBe(true);
  });

  it("refuses assets the tab does not offer, and a missing amount", async () => {
    stubNear({ tokens: TOKENS });
    expect((await get("from=PEPE@base&to=SOL@sol&amount=1")).status).toBe(400);
    expect((await get("from=USDC@base&to=SOL@sol&amount=")).status).toBe(400);
    expect((await get("from=USDC@base&to=USDC@base&amount=1")).status).toBe(400);
  });
});

describe("when 1Click's market makers are not quoting", () => {
  const noMaker = () => new Response(JSON.stringify({ message: "Quoting for this pair is not available" }), { status: 400 });
  it("the preview says it is temporary, as a 503", async () => {
    stubNear({ tokens: TOKENS, quote: noMaker });
    const r = await preview(new NextRequest("https://402.com.tr/api/swap/cross-preview?from=USDC@base&to=SOL@sol&amount=10", { headers: { "x-forwarded-for": ip() } }));
    expect(r.status).toBe(503);
    expect((await r.json()).error).toMatch(/market makers are not quoting this pair right now.*retry in a few minutes/i);
  });
  it("so does the deposit-address quote", async () => {
    stubNear({ tokens: TOKENS, quote: noMaker });
    const r = await POST(new NextRequest("https://402.com.tr/api/swap/quote", { method: "POST", headers: { "x-forwarded-for": ip() }, body: JSON.stringify({ from: "USDC@base", to: "SOL@sol", amount: "5", recipient: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", refundTo: "0x973a31858f4d2125f48c880542da11a2796f12d6" }) }));
    expect(r.status).toBe(503);
    expect((await r.json()).error).toMatch(/usually temporary/);
  });
});
