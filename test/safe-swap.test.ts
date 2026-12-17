import { describe, it, expect, vi, beforeEach } from "vitest";

const verdictMock = vi.fn();
const swapMock = vi.fn();

vi.mock("@/lib/token-verdict", () => ({ tokenVerdict: (p: Record<string, string>) => verdictMock(p) }));
vi.mock("@/lib/base-swap", async () => {
  const real = await vi.importActual<typeof import("@/lib/base-swap")>("@/lib/base-swap");
  return { ...real, baseSwap: (p: Record<string, string>) => swapMock(p) };
});

import { safeSwap } from "@/lib/safe-swap";

const OWNER_CLEAN = { detail: { checks: { ownerPowers: { status: "clean", reason: "ownership renounced" } } } };
const TAKER = "0x973a31858f4d2125f48c880542da11a2796f12d6";
const AH = "0x0000000000001ff3684f28c67538d4d072c22734";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const TOKEN = "0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed";

const quote = (over: Record<string, unknown> = {}) => ({
  router: "0x Swap API (AllowanceHolder)",
  sell: { symbol: "USDC", address: USDC, amount: "100", amountBaseUnits: "100000000" },
  buy: { symbol: "X", address: TOKEN, amount: "5", minAmount: "4.9" },
  needsApproval: null,
  insufficientBalance: false,
  transaction: { chainId: 8453, from: TAKER, to: AH, data: `0x2213bc0b${"0".repeat(24)}${TAKER.slice(2)}`, value: "0", gas: null },
  ...over,
});

beforeEach(() => {
  verdictMock.mockReset();
  swapMock.mockReset();
});

describe("safe-swap", () => {
  it("GO: a SAFE token within policy returns the transaction", async () => {
    verdictMock.mockResolvedValue({ ...OWNER_CLEAN, verdict: "SAFE", confidence: "high", reasons: ["clean"], recommendedMaxSizeUsd: 5000 });
    swapMock.mockResolvedValue(quote());
    const r = await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER, maxTradeUsd: "500" });
    expect(r.decision).toBe("GO");
    expect(r.transaction?.to).toBe(AH);
    expect(swapMock).toHaveBeenCalledWith(expect.not.objectContaining({ force: expect.anything() }));
  });

  it("STOP: an AVOID token never reaches the swap", async () => {
    verdictMock.mockResolvedValue({ verdict: "AVOID", confidence: "high", reasons: ["honeypot"], recommendedMaxSizeUsd: null });
    const r = await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER });
    expect(r.decision).toBe("STOP");
    expect(r.transaction).toBeNull();
    expect(swapMock).not.toHaveBeenCalled();
  });

  it("STOP: CAUTION fails minVerdict=SAFE", async () => {
    verdictMock.mockResolvedValue({ verdict: "CAUTION", confidence: "medium", reasons: ["owner can mint"], recommendedMaxSizeUsd: 1000 });
    const r = await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER, minVerdict: "SAFE" });
    expect(r.decision).toBe("STOP");
    expect(r.reason).toMatch(/verdict at least SAFE/);
  });

  it("STOP: trade above maxTradeUsd or the recommended max size", async () => {
    verdictMock.mockResolvedValue({ ...OWNER_CLEAN, verdict: "SAFE", confidence: "high", reasons: [], recommendedMaxSizeUsd: 50 });
    const a = await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER, maxTradeUsd: "60" });
    expect(a.decision).toBe("STOP");
    expect(a.reason).toMatch(/trade at most \$60/);
    expect(a.reason).toMatch(/recommended max/);
  });

  it("STOP: token outside the allowlist", async () => {
    const r = await safeSwap({ sell: "USDC", buy: "ETH", amount: "100", taker: TAKER, allowTokens: "USDC,WETH" });
    expect(r.decision).toBe("STOP");
    expect(swapMock).not.toHaveBeenCalled();
  });

  it("a Base major skips token-verdict", async () => {
    swapMock.mockResolvedValue(quote({ buy: { symbol: "ETH", address: "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE", amount: "0.03", minAmount: "0.029" } }));
    const r = await safeSwap({ sell: "USDC", buy: "ETH", amount: "100", taker: TAKER });
    expect(verdictMock).not.toHaveBeenCalled();
    expect(r.decision).toBe("GO");
  });

  it("STOP: the guard refuses an unknown target, a wrong amount or a foreign approval", async () => {
    verdictMock.mockResolvedValue({ ...OWNER_CLEAN, verdict: "SAFE", confidence: "high", reasons: [], recommendedMaxSizeUsd: null });
    swapMock.mockResolvedValueOnce(quote({ transaction: { chainId: 8453, from: TAKER, to: "0x1111111111111111111111111111111111111111", data: "0x", value: "0", gas: null } }));
    expect((await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER })).reason).toMatch(/known swap contract/);

    swapMock.mockResolvedValueOnce(quote({ sell: { symbol: "USDC", address: USDC, amount: "101", amountBaseUnits: "101000000" } }));
    expect((await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER })).reason).toMatch(/exactly the amount/);

    swapMock.mockResolvedValueOnce(quote({ needsApproval: { token: USDC, spender: "0x2222222222222222222222222222222222222222" } }));
    expect((await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER })).reason).toMatch(/approval only/);
  });

  it("STOP: ERC-20 sell that sends ETH", async () => {
    verdictMock.mockResolvedValue({ ...OWNER_CLEAN, verdict: "SAFE", confidence: "high", reasons: [], recommendedMaxSizeUsd: null });
    swapMock.mockResolvedValue(quote({ transaction: { chainId: 8453, from: TAKER, to: AH, data: "0x", value: "5", gas: null } }));
    const r = await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER });
    expect(r.decision).toBe("STOP");
    expect(r.reason).toMatch(/ETH sent only/);
  });

  it("maxTradeUsd with a non-stable sell side is a STOP, not a guess", async () => {
    swapMock.mockResolvedValue(quote());
    const r = await safeSwap({ sell: "ETH", buy: "USDC", amount: "1", taker: TAKER, maxTradeUsd: "100" });
    expect(r.decision).toBe("STOP");
    expect(r.reason).toMatch(/known only when selling/);
  });

  it("rejects bad input", async () => {
    await expect(safeSwap({ sell: "USDC", buy: TOKEN, amount: "0", taker: TAKER })).rejects.toThrow(/amount/);
    await expect(safeSwap({ sell: "USDC", buy: TOKEN, amount: "1", taker: "nope" })).rejects.toThrow(/taker/);
  });
});

describe("safe-swap payout guard", () => {
  it("STOP: calldata that pays someone else is refused", async () => {
    verdictMock.mockResolvedValue({ ...OWNER_CLEAN, verdict: "SAFE", confidence: "high", reasons: [], recommendedMaxSizeUsd: null });
    swapMock.mockResolvedValueOnce(
      quote({ transaction: { chainId: 8453, from: TAKER, to: AH, data: `0x2213bc0b${"0".repeat(24)}${"ab".repeat(20)}`, value: "0", gas: null } }),
    );
    const r = await safeSwap({ sell: "USDC", buy: TOKEN, amount: "10", taker: TAKER });
    expect(r.decision).toBe("STOP");
    expect(r.reason).toMatch(/pays out to your wallet/);
  });
});

describe("safe-swap sell-switch guard", () => {
  const owner = (status: string, powers: string[] = []) => ({
    verdict: "CAUTION",
    confidence: "medium",
    reasons: ["mutable owner controls remain"],
    recommendedMaxSizeUsd: null,
    detail: { checks: { ownerPowers: { status, reason: "r", saw: { powers } } } },
  });

  it("STOP by default when the owner can raise the sell tax or pause", async () => {
    verdictMock.mockResolvedValue(owner("risk", ["slippage_modifiable (high)", "is_mintable (medium)"]));
    const r = await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER });
    expect(r.decision).toBe("STOP");
    expect(r.reason).toMatch(/owner can still: slippage_modifiable/);
    expect(swapMock).not.toHaveBeenCalled();
  });

  it("allowMutableSellControls=1 opts out", async () => {
    verdictMock.mockResolvedValue(owner("risk", ["transfer_pausable (high)"]));
    swapMock.mockResolvedValue(quote());
    const r = await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER, allowMutableSellControls: "1" });
    expect(r.decision).toBe("GO");
    expect(r.policy.blockMutableSellControls).toBe(false);
  });

  it("owner controls that cannot block a sell pass", async () => {
    verdictMock.mockResolvedValue(owner("risk", ["is_mintable (medium)", "is_proxy (medium)"]));
    swapMock.mockResolvedValue(quote());
    expect((await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER })).decision).toBe("GO");
  });

  it("unverified or missing owner data is a STOP, not a guess", async () => {
    verdictMock.mockResolvedValue(owner("unverified"));
    expect((await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER })).reason).toMatch(/not confirmed/);
    verdictMock.mockResolvedValue({ verdict: "SAFE", confidence: "high", reasons: [], recommendedMaxSizeUsd: null });
    expect((await safeSwap({ sell: "USDC", buy: TOKEN, amount: "100", taker: TAKER })).reason).toMatch(/could not be read/);
  });
});
