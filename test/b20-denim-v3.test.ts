import { describe, it, expect, vi, beforeEach } from "vitest";

const rpc = vi.hoisted(() => ({
  senderPol: 0n,
  receiverPol: 0n,
  executorPol: 0n,
  mintPol: 0n,
  seizeHolderPol: 0n,
  pausedTransfer: false,
  authMap: new Map<string, boolean>(),
  existsMap: new Map<string, boolean>(),
  executorUnreadable: false,
}));

vi.mock("viem", async (orig) => {
  const actual = await orig<typeof import("viem")>();
  const SENDER_SCOPE = actual.keccak256(actual.toBytes("TRANSFER_SENDER_POLICY"));
  const RECV_SCOPE = actual.keccak256(actual.toBytes("TRANSFER_RECEIVER_POLICY"));
  const EXEC_SCOPE = actual.keccak256(actual.toBytes("TRANSFER_EXECUTOR_POLICY"));
  const MINT_SCOPE = actual.keccak256(actual.toBytes("MINT_RECEIVER_POLICY"));
  const SEIZE_HOLDER_SCOPE = actual.keccak256(actual.toBytes("SEIZE_EXEMPT_POLICY"));

  function evalCall(c: { address: string; functionName: string; args?: readonly unknown[] }): unknown {
    const fn = c.functionName;
    if (fn === "isB20" || fn === "isB20Initialized") return true;
    if (fn === "supplyCap") return (1n << 128n) - 1n;
    if (fn === "symbol") return "TST";
    if (fn === "multiplier") throw new Error("not asset");
    if (fn === "isPaused") return c.args?.[0] === 0 ? rpc.pausedTransfer : false;
    if (fn === "policyId") {
      const scope = String(c.args?.[0] ?? "");
      if (scope === SENDER_SCOPE) return rpc.senderPol;
      if (scope === RECV_SCOPE) return rpc.receiverPol;
      if (scope === EXEC_SCOPE) {
        if (rpc.executorUnreadable) throw new Error("rpc down");
        return rpc.executorPol;
      }
      if (scope === MINT_SCOPE) return rpc.mintPol;
      if (scope === SEIZE_HOLDER_SCOPE) return rpc.seizeHolderPol;
      return 0n;
    }
    if (fn === "isAuthorized") {
      const pid = String(c.args?.[0] ?? "0");
      const acct = String(c.args?.[1] ?? "").toLowerCase();
      return rpc.authMap.get(`${pid}:${acct}`) ?? true;
    }
    if (fn === "compositePolicyChildIds") return [];
    if (fn === "policyExists") {
      const pid = String(c.args?.[0] ?? "0");
      return rpc.existsMap.get(pid) ?? true;
    }
    if (fn === "policyAdmin") return "0x1111111111111111111111111111111111111111";
    return null;
  }

  return {
    ...actual,
    createPublicClient: () => ({
      multicall: async ({ contracts }: { contracts: Array<{ address: string; functionName: string; args?: readonly unknown[] }> }) =>
        contracts.map((c) => {
          try {
            return { status: "success", result: evalCall(c) };
          } catch (error) {
            return { status: "failure", error };
          }
        }),
      readContract: async (c: { address: string; functionName: string; args?: readonly unknown[] }) => evalCall(c),
    }),
  };
});

const {
  POLICY_INVERT_BIT,
  isPolicyInverted,
  basePolicyId,
  effectivePolicyType,
  describeComposite,
  b20TransferPreflight,
  b20FreezeCheck,
  b20ConfigAudit,
  b20AccessType,
} = await import("@/lib/b20-safety");

const TOKEN = "0xb20000000000000000000186a08e781c38059eec";
const FROM = "0x973a31858f4d2125f48c880542da11a2796f12d6";
const TO = "0xfe21a68f21d556a3c4274a44c2fb5410c50cda1c";
const EXEC = "0xcf77a3ba9a5ca399b7c97c74d54e5b1beb874e43";

describe("Denim B20 v3 — Bit-63 NOT policy inversion, TRANSFER_EXECUTOR_POLICY on direct transfers & self-transfer revert", () => {
  beforeEach(() => {
    rpc.senderPol = 0n;
    rpc.receiverPol = 0n;
    rpc.executorPol = 0n;
    rpc.mintPol = 0n;
    rpc.seizeHolderPol = 0n;
    rpc.pausedTransfer = false;
    rpc.authMap.clear();
    rpc.existsMap.clear();
    rpc.executorUnreadable = false;
  });

  // The four answers below were read from the PolicyRegistry on Base, 2026-12-29.
  it("reads the edge policies the way the registry answers them", async () => {
    const state = async (pid: bigint, exists = true) => {
      rpc.senderPol = pid;
      rpc.existsMap.set(pid.toString(), exists);
      const a = (await b20ConfigAudit({ address: TOKEN })) as unknown as { scopes: Array<{ scope: string; state: string }> };
      return a.scopes.find((s) => s.scope === "transfer-sender")!.state;
    };
    expect(await state(POLICY_INVERT_BIT)).toBe("deny_all"); // NOT(always allow)
    expect(await state(POLICY_INVERT_BIT | (1n << 56n) | 1n)).toBe("open"); // NOT(always block)
    expect(await state((2n << 56n) | 999n, false)).toBe("deny_all_dangling"); // UNION of nothing
    expect(await state((3n << 56n) | 999n, false)).toBe("open_dangling"); // INTERSECT of nothing
    expect(effectivePolicyType(POLICY_INVERT_BIT)).toBe("allowlist");
  }, 20_000);

  it("never calls a token open when a combination or the executor gates it", async () => {
    const verdict = async () => ((await b20AccessType({ address: TOKEN })) as { verdict: string }).verdict;
    expect(await verdict()).toBe("open");
    rpc.senderPol = (3n << 56n) | 6n;
    expect(await verdict()).toBe("conditional");
    rpc.senderPol = 0n;
    rpc.executorPol = (1n << 56n) | 9n;
    expect(await verdict()).toBe("permissioned");
  }, 20_000);

  it("an executor policy that cannot be read is unknown, not clear", async () => {
    rpc.executorUnreadable = true;
    const fc = (await b20FreezeCheck({ token: TOKEN, wallet: FROM })) as { verdict?: string; degraded?: boolean };
    expect(fc.verdict).toBe("unknown");
    expect(fc.degraded).toBe(true);
  }, 20_000);

  it("extracts basePolicyId, preserves composite types, and flips allowlist/blocklist under Bit-63 NOT", () => {
    const allowlist = (1n << 56n) | 42n;
    const blocklist = 7n;
    const unionComposite = (2n << 56n) | 5n;
    const intersectComposite = (3n << 56n) | 6n;
    expect(isPolicyInverted(allowlist)).toBe(false);
    expect(effectivePolicyType(allowlist)).toBe("allowlist");
    expect(effectivePolicyType(unionComposite)).toBe("composite");
    expect(effectivePolicyType(intersectComposite | POLICY_INVERT_BIT)).toBe("composite");

    const invAllow = allowlist | POLICY_INVERT_BIT;
    expect(isPolicyInverted(invAllow)).toBe(true);
    expect(basePolicyId(invAllow)).toBe(allowlist);
    // NOT(allowlist) authorizes everyone EXCEPT listed members → effective blocklist.
    expect(effectivePolicyType(invAllow)).toBe("blocklist");

    const invBlock = blocklist | POLICY_INVERT_BIT;
    expect(basePolicyId(invBlock)).toBe(blocklist);
    // NOT(blocklist) authorizes ONLY listed members → effective allowlist.
    expect(effectivePolicyType(invBlock)).toBe("allowlist");

    expect(describeComposite({ composite: false, inverted: true, childIds: [] })).toMatch(/bit-63 NOT/i);
  });

  it("returns STOP on direct transfer() when sender is unauthorized under TRANSFER_EXECUTOR_POLICY (Denim B20 v3)", async () => {
    const execPid = (1n << 56n) | 9n; // allowlist executor policy
    rpc.executorPol = execPid;
    rpc.authMap.set(`${execPid}:${FROM.toLowerCase()}`, false);

    const res = (await b20TransferPreflight({ address: TOKEN, from: FROM, to: TO })) as { decision: string; observedRisks: string[] };
    expect(res.decision).toBe("STOP");
    expect(res.observedRisks.join(" ")).toMatch(/TRANSFER_EXECUTOR_POLICY.*Denim/i);

    // Passing an authorized third-party executor clears the transferFrom path.
    rpc.authMap.set(`${execPid}:${EXEC.toLowerCase()}`, true);
    const viaExec = await b20TransferPreflight({ address: TOKEN, from: FROM, to: TO, executor: EXEC });
    expect(viaExec.decision).toBe("GO");
  });

  it("returns STOP when transferring a B20 token to its own contract address (Denim self-transfer revert)", async () => {
    const res = (await b20TransferPreflight({ address: TOKEN, from: FROM, to: TOKEN })) as { decision: string; observedRisks: string[] };
    expect(res.decision).toBe("STOP");
    expect(res.observedRisks.join(" ")).toMatch(/own contract address.*Denim/i);
  });

  it("flags EXECUTOR_BLOCKED in b20FreezeCheck instead of false 'clear' when TRANSFER_EXECUTOR_POLICY blocks the wallet", async () => {
    const execPid = (1n << 56n) | 12n;
    rpc.executorPol = execPid;
    rpc.authMap.set(`${execPid}:${FROM.toLowerCase()}`, false);

    const fc = (await b20FreezeCheck({ token: TOKEN, wallet: FROM })) as { verdict?: string; executorAuthorized?: boolean };
    expect(fc.verdict).toBe("EXECUTOR_BLOCKED");
    expect(fc.executorAuthorized).toBe(false);
  });

  it("flags inverted non-existent policies as fail-closed deny_all_dangling and marks transferDead on dead executor scope", async () => {
    // Inverted allowlist over a non-existent base policy (#999):
    // effectivePolicyType looks like "blocklist", but PolicyRegistry evaluates unknown inverted bases fail-closed (false).
    const danglingInvertedAllow = POLICY_INVERT_BIT | (1n << 56n) | 999n;
    rpc.executorPol = danglingInvertedAllow;
    rpc.existsMap.set(danglingInvertedAllow.toString(), false);

    const audit = (await b20ConfigAudit({ address: TOKEN })) as {
      transferDead?: boolean;
      verdict?: string;
      scopes?: Array<{ scope: string; state: string; inverted?: boolean }>;
    };
    const execScope = audit.scopes?.find((s) => s.scope === "transfer-executor");
    expect(execScope?.state).toBe("deny_all_dangling");
    expect(execScope?.inverted).toBe(true);
    expect(audit.transferDead).toBe(true);
  });
});
