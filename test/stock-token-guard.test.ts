import { describe, it, expect, vi, beforeEach } from "vitest";

// Robinhood's list and bytecode reads are network calls: mocked per test.
const rhj = vi.hoisted(() => ({ byAddress: vi.fn() }));
const reads = vi.hoisted(() => ({ readRhStock: vi.fn() }));
vi.mock("@/lib/robinhood/rhj-api", () => ({ rhjAssetByAddress: rhj.byAddress }));
vi.mock("@/lib/robinhood/stock-reads", () => ({ readRhStock: reads.readRhStock }));

import { assertNoStockToken, stockTokenRefusal } from "@/lib/stock-token-guard";

const AAPLC = "0xb200000000000000000000c2e324d24d7eecd1fb"; // Coinbase AAPLc on Base (seed roster)
const RANDOM = "0x4200000000000000000000000000000000000006"; // WETH on Base: not a stock

beforeEach(() => {
  rhj.byAddress.mockReset();
  reads.readRhStock.mockReset();
});

describe("tokenized stocks are refused by the plain swaps (audit 2026-12-24)", () => {
  it("refuses a Coinbase tokenized stock on Base, either side", async () => {
    expect(await stockTokenRefusal("base", AAPLC)).toMatch(/tokenized stock: use stock-safe-swap/);
    await expect(assertNoStockToken("base", "USDC", AAPLC)).rejects.toThrow(/not charged/);
    await expect(assertNoStockToken("base", AAPLC, "USDC")).rejects.toThrow(/stock-safe-swap/);
  });
  it("lets ordinary tokens and symbols through", async () => {
    expect(await stockTokenRefusal("base", RANDOM)).toBeNull();
    expect(await stockTokenRefusal("base", "USDC")).toBeNull();
    await expect(assertNoStockToken("base", "USDC", RANDOM)).resolves.toBeUndefined();
    expect(await stockTokenRefusal("arbitrum", AAPLC)).toBeNull();
  });
  it("refuses a listed Robinhood Stock Token", async () => {
    rhj.byAddress.mockResolvedValue({ listReadable: true, asset: { symbol: "TSLA" } });
    expect(await stockTokenRefusal("robinhood", RANDOM)).toMatch(/TSLA is a Robinhood Stock Token/);
  });
  it("refuses an official-bytecode Stock Token missing from the list", async () => {
    rhj.byAddress.mockResolvedValue({ listReadable: true, asset: null });
    reads.readRhStock.mockResolvedValue({ verified: true, symbol: "NVDA" });
    expect(await stockTokenRefusal("robinhood", RANDOM)).toMatch(/official bytecode/);
  });
  it("fails closed when neither the list nor the chain can be read", async () => {
    rhj.byAddress.mockResolvedValue({ listReadable: false, asset: null });
    reads.readRhStock.mockResolvedValue(null);
    expect(await stockTokenRefusal("robinhood", RANDOM)).toMatch(/Could not confirm/);
  });
  it("passes a non-stock Robinhood Chain token", async () => {
    rhj.byAddress.mockResolvedValue({ listReadable: true, asset: null });
    reads.readRhStock.mockResolvedValue({ verified: false, symbol: "USDe" });
    expect(await stockTokenRefusal("robinhood", RANDOM)).toBeNull();
  });
});
