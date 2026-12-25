import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { foldSales, priceUnits, saleCommands, lastDays } from "@/lib/sales-by-service";

describe("sales by service", () => {
  it("prices in 1/10,000 USD", () => {
    expect(priceUnits("$0.03")).toBe(300);
    expect(priceUnits("$0.002")).toBe(20);
    expect(priceUnits("free")).toBe(0);
  });

  it("writes day, month and all-time tallies, tagged external or ours", () => {
    const c = saleCommands("2026-12-25T21:16:29Z", "token-verdict", "$0.03", false);
    expect(c).toContainEqual(["HINCRBY", "settlement:agg:d:2026-12-25", "token-verdict|n|x", 1]);
    expect(c).toContainEqual(["HINCRBY", "settlement:agg:m:2026-12", "token-verdict|u|x", 300]);
    expect(c).toContainEqual(["HINCRBY", "settlement:agg:all", "token-verdict|n|x", 1]);
    expect(saleCommands("2026-12-25T00:00:00Z", "a", "$0.01", true)[0][2]).toBe("a|n|o");
  });

  it("folds hashes and keeps ours out unless asked", () => {
    const h = [{ "a|n|x": 2, "a|u|x": 600, "a|n|o": 5, "b|n|x": 1, "b|u|x": 10 }];
    expect(foldSales(h, false)).toEqual([
      { service: "a", calls: 2, usd: 0.06 },
      { service: "b", calls: 1, usd: 0.001 },
    ]);
    expect(foldSales(h, true)[0].calls).toBe(7);
  });

  it("lists the last n UTC days oldest first", () => {
    expect(lastDays(3, new Date("2026-12-26T01:00:00Z"))).toEqual(["2026-12-24", "2026-12-25", "2026-12-26"]);
  });
});
