import { beforeEach, describe, expect, it, vi } from "vitest";

const log = vi.hoisted(() => ({ rows: [] as string[], fail: false }));
vi.mock("@/lib/kv", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  kvLRange: vi.fn(async () => {
    if (log.fail) throw new Error("ERR max requests limit exceeded");
    return log.rows;
  }),
}));

const { externalLeaderboard } = await import("@/lib/settlement-log");
const { isOwnPayer } = await import("@/lib/keepalive-economics");

const A = "0xAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAa";
const SOL = "4au4N67H9KpfqgPC5yEu15Ac6weHJVNnkRQnW7sucgHX";
const OURS = "0xFe21a68f21d556A3C4274a44c2Fb5410c50cDa1C";
const row = (service: string, payer: string, at: string, network = "eip155:8453") =>
  JSON.stringify({ at, service, serviceName: service, price: "$0.03", payer, tx: "0x1", network, rail: "x402" });

describe("external demand leaderboard", () => {
  beforeEach(() => {
    log.rows = [];
    log.fail = false;
  });

  it("ranks services by outside payments on every chain, without our own wallets or any address", async () => {
    log.rows = [
      row("token-risk", A, "2026-12-29T10:00:00Z"),
      row("token-risk", A.toLowerCase(), "2026-12-28T10:00:00Z"),
      row("pre-trade-gate", SOL, "2026-12-27T10:00:00Z", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"),
      row("token-risk", OURS, "2026-12-26T10:00:00Z"),
    ];
    const lb = await externalLeaderboard();
    expect(lb).toEqual({
      counting: true,
      since: "2026-12-26T10:00:00Z",
      externalCalls: 3,
      distinctPayers: 2,
      services: [{ id: "token-risk", calls: 2 }, { id: "pre-trade-gate", calls: 1 }],
    });
  });

  it("says unknown instead of zero when the log cannot be read", async () => {
    log.fail = true;
    expect((await externalLeaderboard()).counting).toBe(false);
  });

  it("treats the owner's test wallet as ours", () => {
    expect(isOwnPayer(OURS)).toBe(true);
    expect(isOwnPayer("0x1111111111111111111111111111111111111111")).toBe(false);
  });
});
