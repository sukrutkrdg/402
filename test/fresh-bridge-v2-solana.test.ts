import { describe, it, expect, vi } from "vitest";

const sqlCalls = vi.hoisted(() => ({
  transfers: [] as Array<Record<string, unknown>>,
  bridgeEvents: [] as Array<Record<string, unknown>> | null,
}));

vi.mock("@/lib/covalent", () => ({
  cdpSql: async (query: string) => {
    if (query.includes("event_name='Transfer'")) return sqlCalls.transfers;
    return sqlCalls.bridgeEvents;
  },
}));

const {
  CCTP_V2_MESSAGE_TRANSMITTER,
  BASE_SOLANA_BRIDGE,
  BASE_WRAPPED_SOL,
  freshBridge,
} = await import("@/lib/bridge");
const { BASE_MAJORS } = await import("@/lib/base-swap");
const { onBasePage, BASE_PAGE_TOKEN_INFO } = await import("@/lib/swap-page-tokens");

const WALLET = "0xfe21a68f21d556a3c4274a44c2fb5410c50cda1c";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const TX_CCTP_V2 = "0x1111111111111111111111111111111111111111111111111111111111111111";
const TX_SOL_BRIDGE = "0x2222222222222222222222222222222222222222222222222222222222222222";

describe("CCTP v2 + Official Base-Solana Bridge & Base SOL integration", () => {
  it("registers official Base-Solana Bridge SOL (9 decimals) in BASE_MAJORS and /swap tokens", () => {
    expect(BASE_MAJORS.SOL).toEqual({
      address: "0x311935Cd80B76769bF2ecC9D8Ab7635b2139cf82",
      decimals: 9,
    });
    expect(onBasePage("SOL")).toBe(true);
    expect(BASE_PAGE_TOKEN_INFO.SOL.decimals).toBe(9);
  });

  it("correlates CCTP v2 Fast Transfer USDC and official Base-Solana Bridge SOL inflows", async () => {
    sqlCalls.transfers = [
      {
        address: USDC,
        block_timestamp: "2026-12-28T14:00:00Z",
        transaction_hash: TX_CCTP_V2,
        from: "0x0000000000000000000000000000000000000000",
        value: "250000000", // $250 USDC
      },
      {
        address: BASE_WRAPPED_SOL,
        block_timestamp: "2026-12-28T15:00:00Z",
        transaction_hash: TX_SOL_BRIDGE,
        from: "0x0000000000000000000000000000000000000000",
        value: "2500000000", // 2.5 SOL (9 decimals)
      },
    ];
    sqlCalls.bridgeEvents = [
      {
        addr: CCTP_V2_MESSAGE_TRANSMITTER,
        tx: TX_CCTP_V2,
        ev: "MessageReceived",
        sd: "10", // Unichain
      },
      {
        addr: BASE_SOLANA_BRIDGE,
        tx: TX_SOL_BRIDGE,
        ev: "TransferFinalized",
        sd: "",
      },
    ];

    const res = (await freshBridge({ wallet: WALLET, days: "30" })) as {
      verdict: string;
      cctpBridgedCount: number;
      cctpV2Count: number;
      cctpBridgedTotal: string;
      solanaBridgeSolCount: number;
      solanaBridgeSolTotal: string;
      sourceChains: string[];
      bridges: Array<{ asset: string; protocol: string; sourceChain: string; amount: string }>;
    };

    expect(res.verdict).toBe("freshly_bridged");
    expect(res.cctpBridgedCount).toBe(1);
    expect(res.cctpV2Count).toBe(1);
    expect(res.cctpBridgedTotal).toBe("$250.00");
    expect(res.solanaBridgeSolCount).toBe(1);
    expect(res.solanaBridgeSolTotal).toBe("2.5 SOL");
    expect(res.sourceChains).toEqual(expect.arrayContaining(["Unichain", "Solana"]));
    expect(res.bridges[0]).toMatchObject({ asset: "SOL", protocol: "base-solana-bridge", sourceChain: "Solana", amount: "2.5 SOL" });
    expect(res.bridges[1]).toMatchObject({ asset: "USDC", protocol: "cctp-v2", sourceChain: "Unichain", amount: "$250.00" });
  });

  const usdcIn = [{ address: USDC, block_timestamp: "2026-12-28T14:00:00Z", transaction_hash: TX_CCTP_V2, from: WALLET, value: "250000000" }];
  type R = { verdict: string; cctpBridgedCount: number; cctpBridgedTotal: string; solanaBridgeUsdcTotal: string };

  it("does not take an outbound message for an inflow", async () => {
    sqlCalls.transfers = usdcIn;
    sqlCalls.bridgeEvents = [
      { addr: CCTP_V2_MESSAGE_TRANSMITTER, tx: TX_CCTP_V2, ev: "MessageSent", sd: "" },
      { addr: BASE_SOLANA_BRIDGE, tx: TX_CCTP_V2, ev: "TransferInitialized", sd: "" },
    ];
    expect(((await freshBridge({ wallet: WALLET })) as R).verdict).toBe("received_no_bridge");
  });

  it("keeps Solana-bridge USDC out of the CCTP totals", async () => {
    sqlCalls.transfers = usdcIn;
    sqlCalls.bridgeEvents = [{ addr: BASE_SOLANA_BRIDGE, tx: TX_CCTP_V2, ev: "TransferFinalized", sd: "" }];
    expect((await freshBridge({ wallet: WALLET })) as R).toMatchObject({ verdict: "freshly_bridged", cctpBridgedCount: 0, cctpBridgedTotal: "$0.00", solanaBridgeUsdcTotal: "$250.00" });
  });

  it("fails instead of answering 'no bridge' when the lookup fails", async () => {
    sqlCalls.transfers = usdcIn;
    sqlCalls.bridgeEvents = null;
    await expect(freshBridge({ wallet: WALLET })).rejects.toThrow(/unavailable/);
  });
});
