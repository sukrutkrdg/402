/**
 * The free /wallet-check page: who can move funds out of this wallet without a
 * new signature? Base reuses the paid agent-wallet-audit; Solana has its own read.
 */

import "server-only";
import { agentWalletAudit } from "./agent-wallet-audit";
import { solWalletCheck, verdictOf } from "./sol-wallet-check";
import type { Grant, WalletCheck, WalletCheckItem } from "./wallet-check-types";

export const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
export const SOL_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MAX_GRANTS = 100;

interface Approval {
  token: string | null; tokenAddress: string | null; spender: string | null; spenderLabel: string | null;
  unlimited: boolean; allowance?: string | null; usdAtRisk: number; priority: string; reasons: string[];
}
interface Permission {
  spender: string; token: string; allowancePerPeriod: string; periodSeconds: number; endsAt: string; risk: string; flags: string[];
}

const scan = (a: string) => `https://basescan.org/address/${a}`;
const every = (s: number) => (s % 86400 === 0 && s > 0 ? `${s / 86400} day(s)` : s % 3600 === 0 && s > 0 ? `${s / 3600} hour(s)` : `${s} s`);

export async function baseWalletCheck(wallet: string): Promise<WalletCheck> {
  const a = await agentWalletAudit({ wallet });
  const approvals = a.approvals.revokeQueue as Approval[];
  const permissions = a.spendPermissions.permissions as Permission[];

  const grants: Grant[] = [
    ...permissions.map((p): Grant => {
      const token = /^0x[0-9a-f]{40}$/i.test(p.token) ? p.token : null;
      return {
        kind: "Spend permission",
        asset: token ? `${token.slice(0, 6)}…${token.slice(-4)}` : p.token,
        assetUrl: token ? `https://basescan.org/token/${token}` : null,
        spender: p.spender,
        spenderLabel: null,
        spenderUrl: scan(p.spender),
        amount: `${p.allowancePerPeriod === "unlimited" ? "unlimited" : `${p.allowancePerPeriod} base units`} every ${every(p.periodSeconds)}`,
        held: null,
        usdAtRisk: null,
        level: p.risk === "high" ? "high" : "review",
        why: p.flags.length ? `${p.flags.join("; ")}.` : `Ends ${p.endsAt === "never" ? "never" : p.endsAt.slice(0, 10)}.`,
        revoke: { text: "Revoke in your Base Account" },
      };
    }),
    ...approvals.filter((x) => x.spender).map((x): Grant => ({
      kind: "Token approval",
      asset: x.token ?? "unknown token",
      assetUrl: x.tokenAddress ? `https://basescan.org/token/${x.tokenAddress}` : null,
      spender: x.spender!,
      spenderLabel: x.spenderLabel,
      spenderUrl: scan(x.spender!),
      amount: x.unlimited ? "unlimited" : (x.allowance ?? "limited"),
      held: null,
      usdAtRisk: x.usdAtRisk,
      level: x.priority === "high" ? "high" : "review",
      why: x.reasons.length ? `${x.reasons.join("; ")}.` : "A limited approval to a named contract.",
      revoke: { text: "Revoke on revoke.cash", url: `https://revoke.cash/address/${wallet}?chainId=8453` },
    })),
  ].sort((x, y) => Number(y.level === "high") - Number(x.level === "high") || (y.usdAtRisk ?? 0) - (x.usdAtRisk ?? 0));

  const high = (kind: string) => grants.some((g) => g.kind === kind && g.level === "high");
  const plural = (n: number, s: string) => `${n} ${s}${n === 1 ? "" : "s"}`;
  const checks: WalletCheckItem[] = [
    !a.approvals.available
      ? { id: "approvals", title: "Token approvals", status: "unknown", detail: "Approvals could not be read right now." }
      : approvals.length > 0
        ? {
            id: "approvals", title: "Token approvals", status: high("Token approval") ? "high" : "review",
            detail: `${plural(approvals.length, "open approval")}, ${approvals.filter((x) => x.unlimited).length} unlimited.${a.approvals.complete ? "" : " The list may be incomplete."}`,
          }
        : a.approvals.complete
          ? { id: "approvals", title: "Token approvals", status: "ok", detail: "No open ERC-20 approval found." }
          : { id: "approvals", title: "Token approvals", status: "unknown", detail: "No open approval found, but the data source returned only part of the list." },
    !a.spendPermissions.available
      ? { id: "permissions", title: "Spend permissions", status: "unknown", detail: "Base Account spend permissions could not be read right now." }
      : permissions.length > 0
        ? { id: "permissions", title: "Spend permissions", status: high("Spend permission") ? "high" : "review", detail: `${plural(permissions.length, "app or agent permission")} can pull funds on a schedule.` }
        : { id: "permissions", title: "Spend permissions", status: "ok", detail: "No active Base Account spend permission from the last 365 days." },
    a.delegation.state === "unknown"
      ? { id: "delegation", title: "Wallet code (EIP-7702)", status: "unknown", detail: "The wallet's code could not be read right now." }
      : a.delegation.state === "delegated" && !a.delegation.known
        ? { id: "delegation", title: "Wallet code (EIP-7702)", status: "high", detail: `This wallet runs the code of ${a.delegation.delegate}, which we do not recognise. If you did not set this up, move your funds out.` }
        : {
            id: "delegation", title: "Wallet code (EIP-7702)", status: "ok",
            detail: a.delegation.state === "delegated" ? `Runs known wallet code: ${a.delegation.delegateLabel}.` : a.delegation.state === "smart_contract" ? "This address is a smart contract wallet or another contract. We did not review its code." : "An ordinary wallet; it runs nobody else's code.",
          },
  ];
  return {
    chain: "base",
    wallet,
    verdict: verdictOf(checks),
    checks,
    grants: grants.slice(0, MAX_GRANTS),
    omitted: Math.max(0, grants.length - MAX_GRANTS),
    usdAtRisk: a.approvals.available ? a.approvals.usdAtRisk : null,
    checkedAt: new Date().toISOString(),
  };
}

export function walletCheck(address: string): Promise<WalletCheck> {
  if (EVM_ADDRESS.test(address)) return baseWalletCheck(address);
  if (SOL_ADDRESS.test(address)) return solWalletCheck(address);
  throw new Error("Paste a Base (0x…) or Solana wallet address.");
}
