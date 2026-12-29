import { describe, it, expect, vi } from "vitest";
import { decodeFunctionData, getAddress, type Hex } from "viem";
import { stripBuilderCode } from "@/lib/builder-attribution";
import { OUR_DATA_SUFFIX } from "@/lib/builder-suffix";

const rowsMock = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>> }));
vi.mock("@/lib/covalent", () => ({
  cdpSql: async () => rowsMock.rows,
}));

const {
  SPEND_PERMISSION_MANAGER,
  SPEND_PERMISSION_REVOKE_ABI,
  readPerm,
  buildSpendPermissionRevokeCall,
  spendAudit,
  spendPermissionHash,
} = await import("@/lib/spend-audit");

const REGISTRY = "0x8453000000000000000000000000000000000002";
const WALLET = "0x973a31858f4d2125f48c880542da11a2796f12d6";
const SPENDER = "0xcf77a3ba9a5ca399b7c97c74d54e5b1beb874e43";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

const MAX160 = (1n << 160n) - 1n;
const hashOf = (period: number, salt: bigint, extraData: Hex) =>
  spendPermissionHash({ account: getAddress(WALLET), spender: getAddress(SPENDER), token: getAddress(USDC), allowance: MAX160, period, start: 1700000000, end: 0, salt, extraData });

describe("Base Account SpendPermissionManager revoke builder & EIP-5792 batch", () => {
  it("parses salt and extraData from both tuple-string and structured event parameters", () => {
    const tuplePerm = readPerm({
      hash: hashOf(60, 987654321n, "0x1234"),
      spendPermission: `{${WALLET} ${SPENDER} ${USDC} 1461501637330902918203684832716283019655932542975 60 1700000000 0 987654321 0x1234}`,
    });
    expect(tuplePerm).not.toBeNull();
    expect(tuplePerm?.salt).toBe("987654321");
    expect(tuplePerm?.extraData).toBe("0x1234");

    const call = buildSpendPermissionRevokeCall(tuplePerm!);
    expect(call).not.toBeNull();
    expect(call?.to).toBe(SPEND_PERMISSION_MANAGER);
    expect(call?.data.endsWith("80218021802180218021802180218021")).toBe(true);

    const decoded = decodeFunctionData({
      abi: SPEND_PERMISSION_REVOKE_ABI,
      data: stripBuilderCode(call!.data) as Hex,
    });
    expect(decoded.functionName).toBe("revoke");
    expect(decoded.args[0].salt).toBe(987654321n);
    expect(decoded.args[0].extraData).toBe("0x1234");
  });

  it("omits revokeTransaction rather than guessing when legacy event row lacks salt", () => {
    const legacy = readPerm({
      spendPermission: `{${WALLET} ${SPENDER} ${USDC} 1000000 86400 1700000000 1900000000}`,
    });
    expect(legacy?.salt).toBeNull();
    expect(buildSpendPermissionRevokeCall(legacy!)).toBeNull();
  });

  it("builds an atomic revokeRiskyBatch (EIP-5792 v2.0.0) for active high/medium-risk permissions", async () => {
    rowsMock.rows = [
      {
        event_signature: "SpendPermissionApproved(bytes32,(address,address,address,uint160,uint48,uint48,uint48,uint256,bytes))",
        parameters: {
          hash: hashOf(300, 42n, "0x"),
          spendPermission: `{${WALLET} ${SPENDER} ${USDC} 1461501637330902918203684832716283019655932542975 300 1700000000 0 42 0x}`,
        },
        block_timestamp: "2026-12-01T10:00:00Z",
        transaction_hash: "0x68fdf10f8eb842afcddf79b2a779ed78e5be35d698e95cee1966f1787eb02b5e",
      },
    ];

    const res = await spendAudit({ wallet: WALLET });
    expect(res.verdict).toBe("action_required");
    expect(res.highRiskCount).toBe(1);
    expect(res.permissions[0].revokeTransaction?.to).toBe(SPEND_PERMISSION_MANAGER);
    expect(res.revokeRiskyBatch).not.toBeNull();
    expect(res.revokeRiskyBatch?.version).toBe("2.0.0");
    expect(res.revokeRiskyBatch?.chainId).toBe("0x2105");
    expect(res.revokeRiskyBatch?.calls.length).toBe(1);
    expect(res.revokeRiskyBatch?.capabilities.dataSuffix.value).toBe(OUR_DATA_SUFFIX);
    expect(res.revokeRiskyBatch?.capabilities).not.toHaveProperty("paymasterService");
  });

  it("matches the hash SpendPermissionManager.getHash returned on Base", () => {
    expect(
      spendPermissionHash({
        account: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045", spender: getAddress(REGISTRY), token: SPEND_PERMISSION_MANAGER,
        allowance: 5n, period: 60, start: 1, end: 99, salt: 42n, extraData: "0x1234",
      }),
    ).toBe("0xc1be2be0b820e70795ac147bd1889604188d7da2a182211310f7a42877a268d5");
  });

  it("reports a risky permission it cannot rebuild instead of leaving it out silently", async () => {
    rowsMock.rows = [300, 301].map((period, i) => ({
      event_signature: "SpendPermissionApproved",
      // The second row's extraData was lost by the indexer, so the rebuilt struct has another hash.
      parameters: { hash: hashOf(period, 42n, i ? "0xbeef" : "0x"), spendPermission: `{${WALLET} ${SPENDER} ${USDC} ${MAX160} ${period} 1700000000 0 42}` },
      block_timestamp: "2026-12-01T10:00:00Z",
      transaction_hash: "0x1",
    }));
    const res = (await spendAudit({ wallet: WALLET })) as Awaited<ReturnType<typeof spendAudit>> & { revokeOmitted?: unknown[] };
    expect(res.highRiskCount).toBe(2);
    expect(res.revokeRiskyBatch?.calls).toHaveLength(1);
    expect(res.revokeOmitted).toHaveLength(1);
    expect(res.recommendation).toContain("NOT in revokeRiskyBatch");
  });
});
