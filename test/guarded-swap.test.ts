import { describe, it, expect, vi, beforeEach } from "vitest";

const swapOnMock = vi.fn();
const settlersMock = vi.fn(async (): Promise<Set<string> | null> => new Set(["0x5555555555555555555555555555555555555555"]));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/zeroex-settler", () => ({ zeroExSettlers: () => settlersMock() }));
vi.mock("@/lib/base-swap", async (orig) => ({ ...(await orig<typeof import("@/lib/base-swap")>()), swapOn: (...a: unknown[]) => swapOnMock(...a) }));

import { guardedBaseSwap } from "@/lib/safe-swap";
import { zeroExCalldata } from "./fixtures/zero-ex-calldata";

const TAKER = "0x973a31858f4d2125f48c880542da11a2796f12d6";
const OTHER = "0x3333333333333333333333333333333333333333";
const AH = "0x0000000000001ff3684f28c67538d4d072c22734";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const ETH = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";

const quote = (recipient = TAKER, to = AH) => ({
  router: "0x Swap API (AllowanceHolder)",
  sell: { symbol: "USDC", address: USDC, amount: "10", amountBaseUnits: "10000000" },
  buy: { symbol: "ETH", address: ETH, amount: "0.003", minAmount: "0.00297", amountBaseUnits: "3000000000000000", minAmountBaseUnits: "2970000000000000" },
  needsApproval: null,
  slippageBps: 100,
  transaction: { chainId: 8453, from: TAKER, to, value: "0", gas: null, data: zeroExCalldata({ sellToken: USDC, sellAmount: 10_000_000n, buyToken: ETH, recipient, minOut: 2_970_000_000_000_000n }) },
});
const params = { sell: "USDC", buy: "ETH", amount: "10", taker: TAKER };

beforeEach(() => swapOnMock.mockReset());

describe("guardedBaseSwap (base-swap and the /swap page's plain quotes)", () => {
  it("returns a quote that passes the guard, with the rules it passed", async () => {
    swapOnMock.mockResolvedValue(quote());
    const r = await guardedBaseSwap(params);
    expect(r.transaction).toBeTruthy();
    expect(r.guard).toEqual(expect.arrayContaining(["pays out to your wallet", "0x Settler listed in 0x's on-chain registry"]));
  });
  it("refuses a route whose calldata pays someone else", async () => {
    swapOnMock.mockResolvedValue(quote(OTHER));
    await expect(guardedBaseSwap(params)).rejects.toThrow(/Refused: .*pays out to your wallet.*not charged/);
  });
  it("refuses an unknown target", async () => {
    swapOnMock.mockResolvedValue(quote(TAKER, OTHER));
    await expect(guardedBaseSwap(params)).rejects.toThrow(/known swap contract/);
  });
  it("registry unreadable: a retryable outage, not charged", async () => {
    swapOnMock.mockResolvedValue(quote());
    settlersMock.mockResolvedValueOnce(null);
    await expect(guardedBaseSwap(params)).rejects.toThrow(/registry could not be read.*not charged, retry shortly/);
  });
});
