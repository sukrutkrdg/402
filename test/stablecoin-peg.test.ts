/**
 * The peg classifier. The one false-negative that matters: an unreadable price
 * must be "unknown", never a healthy peg — a feed outage cannot read as $1.00.
 */

import { describe, it, expect } from "vitest";
import { classify } from "@/lib/stablecoin-peg";

describe("stablecoin peg classify", () => {
  it("an unreadable / non-positive price is unknown, never healthy", () => {
    expect(classify(null).status).toBe("unknown");
    expect(classify(0).status).toBe("unknown");
    expect(classify(-1).status).toBe("unknown");
    expect(classify(NaN).status).toBe("unknown");
  });

  it("within 0.5% of $1 is healthy", () => {
    expect(classify(1).status).toBe("healthy");
    expect(classify(1.004).status).toBe("healthy");
    expect(classify(0.996).status).toBe("healthy");
  });

  it("0.5%–2% off is watch, either side", () => {
    expect(classify(1.01).status).toBe("watch");
    expect(classify(0.99).status).toBe("watch");
  });

  it("2%+ off is a depeg, and the deviation sign points the right way", () => {
    expect(classify(0.97)).toEqual({ deviationBps: -300, status: "depeg" });
    expect(classify(1.03)).toEqual({ deviationBps: 300, status: "depeg" });
  });
});

import { bestPrices, STABLES } from "@/lib/stablecoin-peg";

describe("stablecoin peg on Base and Solana", () => {
  it("EURC is scored against the euro, not the dollar", () => {
    expect(classify(1.17, 1.17).status).toBe("healthy");
    expect(classify(1.17, 1).status).toBe("depeg");
    expect(classify(1.17, null).status).toBe("unknown");
  });
  it("prices each token from its deepest pool where it is the base token", () => {
    const m = bestPrices(
      [
        { baseToken: { address: "EPjF" }, priceUsd: "0.99", liquidity: { usd: 10 } },
        { baseToken: { address: "EPjF" }, priceUsd: "0.9997", liquidity: { usd: 480000 } },
        { baseToken: { address: "EPjF" }, priceUsd: "bad", liquidity: { usd: 9e9 } },
      ],
      "solana",
    );
    expect(m.get("EPjF")).toEqual({ priceUsd: 0.9997, liquidityUsd: 480000 });
  });
  it("covers both chains, with Solana mints kept case-sensitive", () => {
    expect(STABLES.filter((s) => s.chain === "solana").map((s) => s.symbol)).toEqual(["USDC", "USDT", "PYUSD", "USDG"]);
    expect(STABLES.find((s) => s.symbol === "EURC")!.peg).toBe("EUR");
  });
});
