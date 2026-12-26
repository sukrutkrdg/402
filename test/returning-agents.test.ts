import { describe, it, expect } from "vitest";
import { repeatBuyers, type RepeatInputRow } from "@/lib/returning-agents";

const r = (payer: string, at: string, o: Partial<RepeatInputRow> = {}): RepeatInputRow => ({
  at,
  service: "token-verdict",
  serviceName: "Token verdict",
  price: "$0.03",
  payer,
  network: "eip155:8453",
  ...o,
});

describe("repeatBuyers", () => {
  it("counts returning wallets, later-day returns and the repeat rate, excluding our own", () => {
    const s = repeatBuyers([
      r("0xAAA", "2026-12-26T10:00:00Z"),
      r("0xaaa", "2026-12-27T09:00:00Z", { serviceName: "Safe swap", price: "$0.04" }),
      r("0xBBB", "2026-12-26T11:00:00Z"),
      r("0xBBB", "2026-12-26T11:05:00Z"),
      r("0xCCC", "2026-12-26T12:00:00Z"),
      r("SoLwallet1", "2026-12-26T12:00:00Z", { network: "solana:5eyk" }),
      r("solwallet1", "2026-12-26T12:00:00Z", { network: "solana:5eyk" }),
      r("0xOURS", "2026-12-26T12:00:00Z", { ours: true }),
      r("0xOURS", "2026-12-27T12:00:00Z", { ours: true }),
    ]);
    expect(s.buyers).toBe(5); // AAA, BBB, CCC, two distinct Solana wallets (case-sensitive)
    expect(s.repeatBuyers).toBe(2);
    expect(s.returnedLaterDay).toBe(1);
    expect(s.repeatRatePct).toBe(40);
    expect(s.repeatPayments).toBe(2);
    expect(s.totalPayments).toBe(7);
    expect(s.wallets[0].payer).toBe("0xAAA");
    expect(s.wallets[0].days).toBe(2);
    expect(s.wallets[0].usd).toBe(0.07);
    expect(s.wallets[0].services.map((x) => x.name).sort()).toEqual(["Safe swap", "Token verdict"]);
  });
  it("is empty-safe", () => {
    expect(repeatBuyers([])).toMatchObject({ buyers: 0, repeatBuyers: 0, repeatRatePct: 0 });
  });
});
