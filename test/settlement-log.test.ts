import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { explorerAddress, explorerTx, listSettlements, recordSettlement, servicesForTxs } from "@/lib/settlement-log";

// No KV configured in tests: kv.ts falls back to its in-memory store.
describe("settlement log: who bought what", () => {
  const row = {
    at: "2026-12-24T20:00:00.000Z",
    service: "token-verdict",
    serviceName: "Token Verdict",
    price: "$0.03",
    payer: "0xCdF2676525CE4c0716d19fcfd43066Ee1489c365",
    tx: "0xC79CA73FF15B78534B1867CE49A414C213B904E1B1E01373E44D29B12ED87F4F",
    network: "eip155:8453",
    rail: "x402" as const,
  };
  it("records a settlement and lists it newest first", async () => {
    await recordSettlement(row);
    await recordSettlement({ ...row, tx: "0x" + "ab".repeat(32), service: "safe-swap" });
    const list = await listSettlements(10);
    expect(list[0].service).toBe("safe-swap");
    expect(list[1]).toEqual(row);
  });
  it("maps a tx hash back to its service, case-insensitively", async () => {
    const m = await servicesForTxs([row.tx.toLowerCase(), "0x" + "cd".repeat(32)]);
    expect(m[row.tx.toLowerCase()]).toBe("token-verdict");
    expect(Object.keys(m)).toHaveLength(1);
  });
  it("skips a row without a tx", async () => {
    const before = (await listSettlements(100)).length;
    await recordSettlement({ ...row, tx: "" });
    expect((await listSettlements(100)).length).toBe(before);
  });
  it("links Base to BaseScan and Solana to Solscan", () => {
    expect(explorerTx("eip155:8453", "0xabc")).toBe("https://basescan.org/tx/0xabc");
    expect(explorerTx("solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", "5xy")).toBe("https://solscan.io/tx/5xy");
    expect(explorerAddress("solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", "4au4")).toBe("https://solscan.io/account/4au4");
  });
});
