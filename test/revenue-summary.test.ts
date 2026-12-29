import { describe, expect, it } from "vitest";
import { summarizeRevenue, windowLabel } from "@/lib/revenue-summary";

const BUYER = "0x" + "a".repeat(40);
const OWN = "0x" + "B".repeat(40);
const row = (from: string, micro: bigint, tx: string) => ({ from, micro, txHash: tx, at: "2026-12-29T10:00:00Z" });

describe("summarizeRevenue", () => {
  const s = summarizeRevenue(
    [row(BUYER, 30_000n, "0xAA"), row(BUYER, 2_000n, "0xbb"), row(OWN, 500_000n, "0xcc"), row(BUYER, 3_890_000n, "0xdd"), row(BUYER, 7n, "0xee")],
    new Map([["0xaa", "x402"], ["0xbb", "x402"], ["0xcc", "x402"], ["0xdd", "transferFrom"]]),
    [OWN.toLowerCase()],
  );

  it("counts only outside x402 settlements as customer revenue", () => {
    expect([s.settledUsdc, s.settledCount]).toEqual(["0.032", 2]);
  });

  it("keeps our own payments apart, whatever the letter case of the address", () => {
    expect([s.ownUsdc, s.ownCount]).toEqual(["0.5", 1]);
  });

  it("never counts a transfer whose method is unknown as a sale", () => {
    expect(s.nonSettlementCount).toBe(2);
    expect(s.payments[4]).toMatchObject({ method: "unknown", isSettlement: false, amountUsdc: "0.000007" });
  });

  it("splits everything that arrived with nothing lost", () => {
    expect(s.settledCount + s.ownCount + s.nonSettlementCount).toBe(s.count);
    expect(s.totalUsdc).toBe("4.422007");
  });

  it("prints whole dollars and zero plainly", () => {
    expect(summarizeRevenue([row(BUYER, 10_000_000n, "0x1")], new Map(), []).totalUsdc).toBe("10");
    expect(summarizeRevenue([], new Map(), []).settledUsdc).toBe("0");
  });
});

describe("windowLabel", () => {
  it("names the time covered", () => {
    expect([windowLabel(1440), windowLabel(13.3), windowLabel(0)]).toEqual(["24 hours", "13 minutes", "1 minute"]);
  });
});
