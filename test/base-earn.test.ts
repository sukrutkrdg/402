import { describe, it, expect, vi, afterEach } from "vitest";
import { encodeFunctionData, erc20Abi } from "viem";
import { guardEarnBatchCalls, safeEarn, vaultApyPct, type BaseEarnVault } from "@/lib/base-earn";
import { OUR_BUILDER_CODE, OUR_DATA_SUFFIX } from "@/lib/builder-suffix";

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const VAULT_ADDR = "0x0C7Bca9e3DD98396fFFF130E5E03097e3701e815";
const ROGUE_ADDR = "0x1111111111111111111111111111111111111111";
const WALLET = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";

const MORPHO_VAULT: BaseEarnVault = {
  vaultId: "01a23de5-1ff9-7bbd-af0d-f534e0ea628b",
  provider: "morpho",
  withdrawalMode: "synchronous",
  asset: { address: USDC, symbol: "USDC", decimals: 6 },
  share: { address: VAULT_ADDR, symbol: "steakUSDC", decimals: 18 },
  vaultAddress: VAULT_ADDR,
  metrics: {
    apy: {
      oneDay: { totalBps: 512, baseBps: 512, rewardBps: 0 },
      thirtyDay: { totalBps: 480, baseBps: 480, rewardBps: 0 },
    },
  },
};

const UPSHIFT_VAULT: BaseEarnVault = {
  vaultId: "99f88ab1-0000-4000-8000-abcdef123456",
  provider: "upshift",
  withdrawalMode: "queued",
  asset: { address: USDC, symbol: "USDC", decimals: 6 },
  share: { address: "0x2c4198361F5aF870EC2bE0fffe243610cDe7F84b", symbol: "upUSDC", decimals: 18 },
  vaultAddress: "0x2c4198361F5aF870EC2bE0fffe243610cDe7F84b",
  metrics: { apy: { oneDay: { totalBps: 890, baseBps: 890, rewardBps: 0 } } },
};

describe("Base Earn API & safe-earn guardrails", () => {
  const origFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it("converts basis-point APY metrics to percentage", () => {
    expect(vaultApyPct(MORPHO_VAULT)).toBe(5.12);
    expect(vaultApyPct(UPSHIFT_VAULT)).toBe(8.9);
  });

  it("blocks unlimited approvals and unknown target contracts in guardEarnBatchCalls", () => {
    const unlimitedApprove = encodeFunctionData({
      abi: erc20Abi,
      functionName: "approve",
      args: [VAULT_ADDR, (1n << 256n) - 1n],
    });
    const r1 = guardEarnBatchCalls({
      calls: [
        { to: USDC, value: "0", data: unlimitedApprove },
        { to: VAULT_ADDR, value: "0", data: "0x6e553f6500000000" },
      ],
      vault: MORPHO_VAULT,
      maxApproveBaseUnits: 100_000_000n,
    });
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.problem).toMatch(/exceeding requested|unlimited/i);

    const boundedApprove = encodeFunctionData({
      abi: erc20Abi,
      functionName: "approve",
      args: [VAULT_ADDR, 100_000_000n],
    });
    const r2 = guardEarnBatchCalls({
      calls: [
        { to: USDC, value: "0", data: boundedApprove },
        { to: ROGUE_ADDR, value: "0", data: "0x6e553f6500000000" },
      ],
      vault: MORPHO_VAULT,
      maxApproveBaseUnits: 100_000_000n,
    });
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.problem).toMatch(/unknown contract/i);
  });

  it("auto-selects synchronous Morpho vault over higher-APY queued Upshift vault by default and embeds Builder Code + ERC-5792 batch", async () => {
    const boundedApprove = encodeFunctionData({
      abi: erc20Abi,
      functionName: "approve",
      args: [VAULT_ADDR, 100_000_000n],
    });
    let postedBody: Record<string, unknown> | null = null;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/lend/vaults")) {
        return new Response(JSON.stringify({ vaults: [UPSHIFT_VAULT, MORPHO_VAULT] }), { status: 200 });
      }
      if (url.includes("/lend/deposit")) {
        postedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            version: "2.0.0",
            from: WALLET,
            chainId: "0x2105",
            calls: [
              { to: USDC, value: "0", data: boundedApprove },
              { to: VAULT_ADDR, value: "0", data: "0x6e553f65000000000000000000000000" },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const res = await safeEarn({ wallet: WALLET, amount: "100", action: "deposit" });
    expect(res.decision).toBe("GO");
    expect(res.vault?.vaultId).toBe(MORPHO_VAULT.vaultId);
    expect(postedBody).toMatchObject({
      address: WALLET,
      vaultId: MORPHO_VAULT.vaultId,
      assets: "100000000",
      builderCode: OUR_BUILDER_CODE,
    });
    expect(res.erc5792Batch?.version).toBe("2.0.0");
    expect(res.erc5792Batch?.chainId).toBe("0x2105");
    expect(res.erc5792Batch?.capabilities.dataSuffix.value).toBe(OUR_DATA_SUFFIX);
    expect(res.erc5792Batch?.capabilities.paymasterService).toEqual({ optional: true });
    expect(res.calls?.every((c) => c.data.endsWith("80218021802180218021802180218021"))).toBe(true);
  });

  it("returns STOP with no executable batch when caller targets a queued vault without allowQueued=1", async () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ vaults: [UPSHIFT_VAULT, MORPHO_VAULT] }), { status: 200 })) as typeof fetch;

    const res = await safeEarn({ wallet: WALLET, amount: "50", vaultId: UPSHIFT_VAULT.vaultId });
    expect(res.decision).toBe("STOP");
    if (res.decision === "STOP") {
      expect(res.policyRule).toBe("liquidity_lock_guard");
    }
    expect(res.erc5792Batch).toBeNull();
    expect(res.calls).toBeNull();
  });

  it("returns STOP on withdrawalMode mismatch (synchronous withdraw against a queued vault)", async () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ vaults: [UPSHIFT_VAULT] }), { status: 200 })) as typeof fetch;

    const res = await safeEarn({ wallet: WALLET, action: "withdraw", amount: "50", vaultId: UPSHIFT_VAULT.vaultId });
    expect(res.decision).toBe("STOP");
    if (res.decision === "STOP") {
      expect(res.policyRule).toBe("withdrawal_mode_mismatch");
    }
    expect(res.erc5792Batch).toBeNull();
  });
});
