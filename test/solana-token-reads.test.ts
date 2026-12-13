import { afterEach, describe, expect, it, vi } from "vitest";
import { jupiterSell } from "@/lib/solana/token-reads";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("jupiterSell outage semantics", () => {
  it("returns null when Jupiter has no HTTP answer, not a verified no-route", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 503 })));
    await expect(jupiterSell("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", 5)).resolves.toBeNull();
  });

  it("keeps a real empty quote as sellable=false", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ outAmount: "0", routePlan: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    await expect(jupiterSell("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", 5)).resolves.toEqual({
      sellable: false,
      priceImpactPct: null,
    });
  });
});