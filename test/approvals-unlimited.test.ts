import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * GoPlus writes an unlimited allowance as "Unlimited". Read as a number that is
 * NaN, which used to count as already revoked: the most dangerous grants were
 * the ones left out of the answer.
 */
const { goplus, multicall, getCode, pairs } = vi.hoisted(() => ({ goplus: vi.fn(), multicall: vi.fn(), getCode: vi.fn(), pairs: vi.fn() }));
vi.mock("@/lib/goplus-auth", () => ({ goPlusGetJson: goplus }));
vi.mock("@/lib/upstream-cache", () => ({ dexTokenPairs: pairs }));
vi.mock("viem", async (orig) => ({ ...(await orig<typeof import("viem")>()), createPublicClient: () => ({ multicall, getCode }) }));

import { tokenApprovals } from "@/lib/approvals";
import { approvalAdvisor } from "@/lib/approval-advisor";

const W = "0x973a31858f4d2125f48c880542da11a2796f12d6";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const A = "0x57df6092665eb6058de53939612413ff4b0911ff";
const B = "0x2626664c2603336e57b271c5c0b26f421741e481";
const MAX = 2n ** 256n - 1n;
const row = (list: object[], balance = "100", token_address = USDC) => ({ token_address, token_symbol: "USDC", decimals: 6, balance, approved_list: list });
const ok = (...v: bigint[]) => v.map((result) => ({ status: "success", result }));

describe("token approvals", () => {
  beforeEach(() => {
    goplus.mockReset(); multicall.mockReset(); getCode.mockReset(); pairs.mockReset();
    getCode.mockResolvedValue("0x6080");
    pairs.mockResolvedValue([{ baseToken: { address: USDC }, priceUsd: "1", liquidity: { usd: 1e6 } }]);
  });

  it("lists an unlimited approval, and counts shared coins once", async () => {
    goplus.mockResolvedValue({ code: 1, result: [row([
      { approved_contract: A, approved_amount: "Unlimited", address_info: { is_contract: 0 } },
      { approved_contract: B, approved_amount: "Unlimited", address_info: { is_contract: 1, contract_name: "SwapRouter02" } },
    ])] });
    multicall.mockResolvedValue(ok(MAX, MAX));
    const r = await tokenApprovals({ address: W });
    expect(r.approvalCount).toBe(1);
    expect(r.alreadyRevoked).toBe(0);
    expect(r.totalUsdAtRisk).toBe(100);
    expect(r.approvals[0].spenders).toMatchObject([
      // The chain has code there, whatever the index says.
      { unlimited: true, allowance: "unlimited", usdAtRisk: 100, riskFactor: null },
      { unlimited: true, label: "SwapRouter02" },
    ]);
    const adv = await approvalAdvisor({ address: W });
    expect(adv.highPriorityCount).toBe(1);
    expect(adv.revokeQueue[0]).toMatchObject({ spender: A, unlimited: true, priority: "high" });
  });

  it("believes the chain over the index", async () => {
    goplus.mockResolvedValue({ code: 1, result: [row([
      { approved_contract: A, approved_amount: "Unlimited" }, { approved_contract: B, approved_amount: "50" },
    ])] });
    multicall.mockResolvedValue(ok(0n, 20_000_000n));
    const r = await tokenApprovals({ address: W });
    expect(r.alreadyRevoked).toBe(1);
    expect(r.approvals[0].spenders).toMatchObject([{ spender: B, allowance: "20", usdAtRisk: 20 }]);
  });

  it("keeps the indexed grant and says so when the chain cannot be read", async () => {
    goplus.mockResolvedValue({ code: 2, result: [row([{ approved_contract: A, approved_amount: "Unlimited" }], "0")] });
    multicall.mockRejectedValue(new Error("rpc"));
    getCode.mockRejectedValue(new Error("rpc"));
    const r = await tokenApprovals({ address: W });
    expect(r).toMatchObject({ approvalCount: 1, totalUsdAtRisk: 0, partial: true, degraded: true, unconfirmedOnChain: 1, unpricedTokens: 0 });
    expect(r.approvals[0].spenders[0].riskFactor).toBeNull();
    expect(pairs).not.toHaveBeenCalled();
  });

  it("takes risk flags from the spender, not from the token", async () => {
    const spender = (address_info: object) => ({ approved_contract: A, approved_amount: "Unlimited", address_info });
    multicall.mockResolvedValue(ok(MAX));
    goplus.mockResolvedValue({ code: 1, result: [{ ...row([spender({})], "0"), malicious_address: 1 }] });
    expect((await approvalAdvisor({ address: W })).highPriorityCount).toBe(0);
    goplus.mockResolvedValue({ code: 1, result: [row([spender({ doubt_list: 1 })], "0")] });
    expect((await approvalAdvisor({ address: W })).highPriorityCount).toBe(1);
  });

  it("does not call a partial, empty list clean", async () => {
    goplus.mockResolvedValue({ code: 2, result: [] });
    expect((await approvalAdvisor({ address: W })).recommendation).toMatch(/do not read this as clean/);
  });
});
