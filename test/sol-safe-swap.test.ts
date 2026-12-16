import { describe, it, expect, vi, beforeEach } from "vitest";

const verdictMock = vi.fn();
vi.mock("@/lib/sol-token-verdict", () => ({ solTokenVerdict: (p: Record<string, string>) => verdictMock(p) }));
vi.mock("@/lib/solana/token-reads", () => ({ readSplMint: async () => ({ decimals: 6 }) }));

import { solSafeSwap } from "@/lib/sol-safe-swap";

const TAKER = "4au4N6Z5rWjzS8BFw5Xk5mZgV5L6dU3uUyYQm5tuSxCt";
const MEME = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const LIVE = process.env.LIVE === "1";

beforeEach(() => verdictMock.mockReset());

describe("sol-safe-swap policy", () => {
  it("STOP: an AVOID token never reaches Jupiter", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    verdictMock.mockResolvedValue({ verdict: "AVOID", confidence: "high", reasons: ["freeze authority"], recommendedMaxSizeUsd: null });
    const r = await solSafeSwap({ sell: "USDC", buy: MEME, amount: "10", taker: TAKER });
    expect(r.decision).toBe("STOP");
    expect(r.transaction).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("STOP: allowlist, size cap and minVerdict", async () => {
    verdictMock.mockResolvedValue({ verdict: "CAUTION", confidence: "medium", reasons: [], recommendedMaxSizeUsd: 5 });
    const r = await solSafeSwap({ sell: "USDC", buy: MEME, amount: "10", taker: TAKER, minVerdict: "SAFE", maxTradeUsd: "8", allowTokens: "USDC,SOL" });
    expect(r.decision).toBe("STOP");
    expect(r.reason).toMatch(/verdict at least SAFE/);
    expect(r.reason).toMatch(/allowlist/);
    expect(r.reason).toMatch(/trade at most \$8/);
    expect(r.reason).toMatch(/recommended max/);
  });

  it("rejects bad input", async () => {
    await expect(solSafeSwap({ sell: "USDC", buy: "SOL", amount: "1", taker: "0xabc" })).rejects.toThrow(/taker/);
    await expect(solSafeSwap({ sell: "USDC", buy: "USDC", amount: "1", taker: TAKER })).rejects.toThrow(/same token/);
  });
});

describe.skipIf(!LIVE)("sol-safe-swap against Jupiter (LIVE=1)", () => {
  it("GO: USDC → SOL builds a guarded transaction for the taker", async () => {
    const r = await solSafeSwap({ sell: "USDC", buy: "SOL", amount: "10", taker: TAKER, maxTradeUsd: "50" });
    console.log(JSON.stringify({ decision: r.decision, reason: r.reason, checks: r.checks }, null, 1));
    expect(r.decision).toBe("GO");
    expect((r as { transaction: { data: string } }).transaction.data.length).toBeGreaterThan(200);
  }, 30000);
});

describe.skipIf(!LIVE)("sol-safe-swap payout guard (LIVE=1)", () => {
  for (const [sell, buy] of [["USDC", "SOL"], ["SOL", "USDC"], ["USDC", "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"]]) {
    it(`${sell} → ${buy}: output goes to the taker's own account`, async () => {
      verdictMock.mockResolvedValue({ verdict: "SAFE", confidence: "high", reasons: [], recommendedMaxSizeUsd: null });
      const r = await solSafeSwap({ sell, buy, amount: sell === "SOL" ? "0.1" : "10", taker: TAKER });
      const c = (r.checks as { rule: string; ok: boolean; detail: string }[]).find((x) => x.rule.startsWith("output lands"));
      console.log(sell, buy, r.decision, c);
      expect(c?.ok).toBe(true);
      expect(r.decision).toBe("GO");
    }, 30000);
  }
});
