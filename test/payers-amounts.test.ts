import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const OURS = "0x" + "aa".repeat(20), A = "0x1111111111111111111111111111111111111111", B = "0x54e163e9b8edda194d83f46add921bfa5fc5f4e0";
const m = vi.hoisted(() => ({ rows: [] as unknown[], log: [] as unknown[] }));
vi.mock("@/lib/config", async (orig) => ({ ...(await orig<typeof import("@/lib/config")>()), getConfig: () => ({ statsToken: "t", payTo: "0x" + "99".repeat(20), ownWallets: ["0x" + "aa".repeat(20)] }) }));
vi.mock("@/lib/covalent", async (orig) => ({ ...(await orig<typeof import("@/lib/covalent")>()), cdpSql: async () => m.rows }));
vi.mock("@/lib/x402-client", async (orig) => ({ ...(await orig<typeof import("@/lib/x402-client")>()), getBuyerAddress: () => undefined }));
vi.mock("@/lib/keepalive-economics", async (orig) => ({ ...(await orig<typeof import("@/lib/keepalive-economics")>()), externalByChain: async () => [] }));
vi.mock("@/lib/settlement-log", async (orig) => ({ ...(await orig<typeof import("@/lib/settlement-log")>()), listSettlements: async () => m.log }));

import { GET } from "@/app/api/payers/route";

const pay = (from: string, micro: number, i: number) => ({ block_timestamp: `2026-12-31T10:0${i}:00Z`, transaction_hash: `0x${i}`, parameters: { from, value: String(micro) } });
const get = async () => (await GET(new NextRequest("https://x/api/payers?date=2026-12-31", { headers: { "x-stats-token": "t" } }))).json();

describe("paying wallets by day", () => {
  beforeEach(() => {
    m.rows = [pay(A, 2000, 1), pay(A, 2000, 2), pay(A, 5000, 3), pay(B, 40000, 4), pay(OURS, 2000, 5)];
    m.log = [A, B].map((payer) => ({ at: "2026-12-31T10:00:00Z", service: "hash", serviceName: "Hash", price: "$0.002", payer, tx: "0x", network: "eip155:8453", rail: "x402" }));
  });

  it("keeps amounts below a cent", async () => {
    const j = await get();
    expect(j.wallets.find((w: { wallet: string }) => w.wallet === A)).toMatchObject({ txCount: 3, totalUsdc: 0.009, txs: [{ usdc: 0.002 }, { usdc: 0.002 }, { usdc: 0.005 }] });
    expect(j).toMatchObject({ walletCount: 2, txCount: 4, totalUsdc: 0.049, grossUsdc: 0.051 });
    expect(j.ownWallets).toMatchObject({ walletCount: 1, totalUsdc: 0.002 });
  });
});
