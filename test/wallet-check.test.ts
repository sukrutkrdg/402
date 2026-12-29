import { beforeEach, describe, expect, it, vi } from "vitest";

const { rpc, audit } = vi.hoisted(() => ({ rpc: vi.fn(), audit: vi.fn() }));
vi.mock("@/lib/solana/rpc", () => ({ solanaRpc: rpc }));
vi.mock("@/lib/agent-wallet-audit", () => ({ agentWalletAudit: audit }));
vi.mock("@/lib/sol-stablecoin-accept-check", () => ({ SOL_STABLES: [{ mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC" }] }));

import { SUBSCRIPTIONS, solWalletAudit } from "@/lib/sol-wallet-check";
import { walletCheck } from "@/lib/wallet-check";
import { POST } from "@/app/api/wallet-check/route";

const W = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const WSOL = "So11111111111111111111111111111111111111112";
const D = "DeLegate1111111111111111111111111111111111";
const U64 = "18446744073709551615";
const amt = (amount: string) => ({ amount, uiAmountString: amount });
const acct = (info: object) => ({ pubkey: "TokenAcct111", account: { data: { parsed: { info: { mint: USDC, tokenAmount: amt("5"), ...info } } } } });

function solana({ accounts = [] as object[] | null, owner = "11111111111111111111111111111111", delegateOwner = "Someone" as string | null } = {}) {
  let call = 0;
  rpc.mockImplementation(async (method: string) => {
    if (method === "getTokenAccountsByOwner") {
      if (accounts === null) throw new Error("rpc");
      return { value: call++ === 0 ? accounts : [] };
    }
    if (method === "getAccountInfo") return { value: { owner } };
    return { value: [delegateOwner ? { owner: delegateOwner } : null] };
  });
}

describe("wallet check — Solana", () => {
  beforeEach(() => rpc.mockReset());

  it("is clean only when everything was read and nothing was found", async () => {
    solana({ accounts: [acct({})] });
    expect(await walletCheck(W)).toMatchObject({ chain: "solana", verdict: "clean", grants: [] });
    solana({ accounts: null });
    expect((await walletCheck(W)).verdict).toBe("unknown");
  });

  it("flags an unlimited delegate over held tokens, with the revoke command", async () => {
    solana({ accounts: [acct({ delegate: D, delegatedAmount: amt(U64) })] });
    const r = await walletCheck(W);
    expect(r.verdict).toBe("action_required");
    expect(r.grants[0]).toMatchObject({ asset: "USDC", spender: D, amount: "unlimited", level: "high", revoke: { command: "spl-token revoke TokenAcct111" } });
  });

  it("does not call the official allowance program an unlimited drain", async () => {
    solana({ accounts: [acct({ delegate: D, delegatedAmount: amt(U64) })], delegateOwner: SUBSCRIPTIONS });
    const r = await walletCheck(W);
    expect(r.verdict).toBe("review");
    expect(r.grants[0]).toMatchObject({ spenderLabel: "Solana Subscriptions & Allowances", level: "review" });
  });

  it("sees a close authority over wrapped SOL and a program that controls the wallet", async () => {
    solana({ accounts: [acct({ mint: WSOL, isNative: true, closeAuthority: D })] });
    expect((await walletCheck(W)).grants[0]).toMatchObject({ kind: "Close authority", level: "high" });
    solana({ owner: "SomeProgram" });
    expect((await walletCheck(W)).verdict).toBe("review");
  });

  it("sells the same answer to agents, but never a failed read", async () => {
    solana({ accounts: [acct({ delegate: D, delegatedAmount: amt(U64) })] });
    expect(await solWalletAudit({ wallet: W })).toMatchObject({ verdict: "action_required", recommendation: expect.stringMatching(/Revoke/), checkedAt: expect.any(String) });
    solana({ accounts: null });
    await expect(solWalletAudit({ wallet: W })).rejects.toThrow(/not charged/);
    await expect(solWalletAudit({ wallet: "0xabc" })).rejects.toThrow(/not charged/);
  });

  it("refuses a token account pasted as a wallet", async () => {
    solana({ owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" });
    await expect(walletCheck(W)).rejects.toThrow(/not a wallet/);
  });
});

describe("wallet check — Base", () => {
  const E = "0x973a31858f4d2125f48c880542da11a2796f12d6";
  const base = (over: object = {}) => ({
    approvals: { available: true, complete: true, usdAtRisk: 0, revokeQueue: [] },
    spendPermissions: { available: true, permissions: [] },
    delegation: { state: "not_delegated", delegate: null, delegateLabel: null, known: false },
    ...over,
  });

  it("does not read a partial, empty approval list as clean", async () => {
    audit.mockResolvedValue(base());
    expect((await walletCheck(E)).verdict).toBe("clean");
    audit.mockResolvedValue(base({ approvals: { available: true, complete: false, usdAtRisk: 0, revokeQueue: [] } }));
    expect((await walletCheck(E)).verdict).toBe("unknown");
  });

  it("puts high-risk grants first and flags unknown wallet code", async () => {
    const a = (priority: string, usdAtRisk: number) => ({ token: "USDC", tokenAddress: E, spender: E, spenderLabel: null, unlimited: true, usdAtRisk, priority, reasons: [] });
    audit.mockResolvedValue(base({ approvals: { available: true, complete: true, usdAtRisk: 9, revokeQueue: [a("medium", 9), a("high", 1)] }, delegation: { state: "delegated", delegate: E, delegateLabel: null, known: false } }));
    const r = await walletCheck(E);
    expect(r.verdict).toBe("action_required");
    expect(r.grants.map((g) => g.level)).toEqual(["high", "review"]);
    expect(r.checks.find((c) => c.id === "delegation")?.status).toBe("high");
  });
});

describe("POST /api/wallet-check", () => {
  const post = (body: unknown, ip = "1.2.3.4") => POST(new Request("https://x.test/api/wallet-check", { method: "POST", body: JSON.stringify(body), headers: { "x-forwarded-for": ip } }) as never);

  it("rejects junk before any upstream call, and hides upstream errors", async () => {
    rpc.mockReset();
    expect((await post({ address: "hello" })).status).toBe(400);
    expect((await post(null)).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
    audit.mockRejectedValue(new Error("secret upstream detail"));
    const res = await post({ address: "0x" + "a".repeat(40) });
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toContain("secret");
  });

  it("answers a repeat from memory and is never cached outside", async () => {
    rpc.mockReset();
    solana({ accounts: [acct({})] });
    const res = await post({ address: W });
    expect(res.headers.get("cache-control")).toBe("no-store");
    const n = rpc.mock.calls.length;
    expect((await post({ address: ` ${W} ` })).status).toBe(200);
    expect(rpc.mock.calls.length).toBe(n);
  });
});
