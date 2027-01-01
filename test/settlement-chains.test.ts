import { describe, it, expect } from "vitest";
import { chainLabel, explorerAddress, explorerTx, nonBaseSettlementsOn, priceUsd, type Settlement } from "@/lib/settlement-log";

const row = (o: Partial<Settlement>): Settlement => ({
  at: "2026-12-26T10:00:00.000Z",
  service: "sol-token-verdict",
  serviceName: "Solana token verdict",
  price: "$0.03",
  payer: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
  tx: "5abc",
  network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
  rail: "x402",
  ...o,
});

describe("settlements on every chain", () => {
  it("keeps non-Base rows of the day (Solana, Arbitrum, others) and drops Base and other days", () => {
    const rows = [
      row({ tx: "sol" }),
      row({ tx: "arb", network: "eip155:42161", payer: "0xAbC0000000000000000000000000000000000001" }),
      row({ tx: "tempo", network: "eip155:4217", payer: "0x0000000000000000000000000000000000000002" }),
      row({ tx: "base", network: "eip155:8453" }),
      row({ tx: "old", at: "2026-12-25T23:59:59.000Z" }),
    ];
    expect(nonBaseSettlementsOn(rows, "2026-12-26").map((r) => r.tx)).toEqual(["sol", "arb", "tempo"]);
  });
  it("labels and links each chain to its explorer", () => {
    expect(chainLabel("solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp")).toBe("solana");
    expect(chainLabel("eip155:8453")).toBe("base");
    expect(chainLabel("eip155:42161")).toBe("arbitrum");
    expect(chainLabel("eip155:4217")).toBe("tempo");
    expect(chainLabel("eip155:999999")).toBe("chain 999999");
    expect(explorerTx("solana:x", "T")).toBe("https://solscan.io/tx/T");
    expect(explorerTx("eip155:42161", "T")).toBe("https://arbiscan.io/tx/T");
    expect(explorerTx("eip155:8453", "T")).toBe("https://basescan.org/tx/T");
    expect(explorerTx("eip155:4217", "T")).toBe("https://explore.tempo.xyz/tx/T");
    expect(explorerAddress("eip155:999999", "A")).toBe("https://blockscan.com/address/A");
  });
  it("parses prices", () => {
    expect(priceUsd("$0.03")).toBe(0.03);
    expect(priceUsd("$0.002")).toBe(0.002);
    expect(priceUsd("bad")).toBe(0);
  });
});
