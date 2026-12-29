/**
 * Who can move tokens out of a Solana wallet without a new signature?
 *
 * Each token account has at most one delegate (SPL `approve`) and, rarely, a
 * separate close authority. The wallet account itself can also be assigned to a
 * program, which then controls its SOL.
 *
 * One delegate needs care: the Solana Foundation's Subscriptions & Allowances
 * program always takes an unlimited delegation and enforces the real limits in
 * its own accounts. Read naively, every wallet that uses it looks drained.
 */

import "server-only";
import { solanaRpc } from "./solana/rpc";
import { finish } from "./envelope";
import { SOL_STABLES } from "./sol-stablecoin-accept-check";
import type { Grant, WalletCheck, WalletCheckItem } from "./wallet-check-types";

const SYSTEM = "11111111111111111111111111111111";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const WSOL = "So11111111111111111111111111111111111111112";
/** solana-foundation Subscriptions & Allowances, mainnet. */
export const SUBSCRIPTIONS = "De1egAFMkMWZSN5rYXRj9CAdheBamobVNubTsi9avR44";
const UNLIMITED = 1n << 63n;
const MAX_GRANTS = 100;

interface Amount { amount: string; uiAmountString?: string }
interface TokenAccount {
  pubkey: string;
  account: {
    data: {
      parsed?: {
        info?: {
          mint: string;
          isNative?: boolean;
          tokenAmount: Amount;
          delegate?: string;
          delegatedAmount?: Amount;
          closeAuthority?: string;
        };
      };
    };
  };
}
type Owned = { owner: string } | null;

const SYMBOLS = new Map<string, string>([[WSOL, "SOL (wrapped)"], ...SOL_STABLES.map((s) => [s.mint, s.symbol] as [string, string])]);
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const big = (a?: Amount) => { try { return BigInt(a?.amount ?? "0"); } catch { return 0n; } };

export async function solWalletCheck(wallet: string): Promise<WalletCheck> {
  const accounts = (programId: string) =>
    solanaRpc<{ value: TokenAccount[] }>("getTokenAccountsByOwner", [wallet, { programId }, { encoding: "jsonParsed" }], 12_000)
      .then((r) => r.value, () => null);
  const [classic, t22, self] = await Promise.all([
    accounts(TOKEN),
    accounts(TOKEN_2022),
    solanaRpc<{ value: Owned }>("getAccountInfo", [wallet, { encoding: "base64", dataSlice: { offset: 0, length: 0 } }])
      .then((r) => ({ owner: r.value?.owner ?? null }), () => null),
  ]);
  if (self?.owner === TOKEN || self?.owner === TOKEN_2022) {
    throw new Error("That is a token account or a mint, not a wallet. Paste the wallet's own address.");
  }

  const rows = [...(classic ?? []), ...(t22 ?? [])].flatMap((a) => {
    const info = a.account.data.parsed?.info;
    return info ? [{ account: a.pubkey, ...info }] : [];
  });
  const readAll = classic !== null && t22 !== null;
  const delegated = rows.filter((r) => r.delegate && big(r.delegatedAmount) > 0n);
  const closers = rows.filter((r) => r.closeAuthority && r.closeAuthority !== wallet);

  // Which delegates belong to the official allowance program? Unread stays unlabelled.
  const delegates = [...new Set(delegated.map((r) => r.delegate!))].slice(0, 100);
  const owners = delegates.length
    ? await solanaRpc<{ value: Owned[] }>("getMultipleAccounts", [delegates, { encoding: "base64", dataSlice: { offset: 0, length: 0 } }])
        .then((r) => new Map(delegates.map((d, i) => [d, r.value[i]?.owner ?? null])), () => new Map<string, string | null>())
    : new Map<string, string | null>();

  const grants: Grant[] = delegated.map((r) => {
    const official = owners.get(r.delegate!) === SUBSCRIPTIONS;
    const held = big(r.tokenAmount);
    const unlimited = big(r.delegatedAmount) >= UNLIMITED;
    return {
      kind: "Token delegate",
      asset: SYMBOLS.get(r.mint) ?? short(r.mint),
      assetUrl: `https://solscan.io/token/${r.mint}`,
      spender: r.delegate!,
      spenderLabel: official ? "Solana Subscriptions & Allowances" : null,
      spenderUrl: `https://solscan.io/account/${r.delegate}`,
      amount: official ? "only what its own limits allow" : unlimited ? "unlimited" : (r.delegatedAmount?.uiAmountString ?? "unknown"),
      held: r.tokenAmount.uiAmountString ?? null,
      usdAtRisk: null,
      level: unlimited && held > 0n && !official ? "high" : "review",
      why: official
        ? "Subscriptions or agent budgets draw through this program. We do not read each budget here; review them where you created them."
        : held > 0n
          ? "This address can take tokens from the account now."
          : "Nothing to take now, but it applies to tokens you receive later.",
      revoke: { text: "Revoke with the Solana CLI", command: `spl-token revoke ${r.account}` },
    };
  });
  for (const r of closers) {
    const native = r.isNative === true && big(r.tokenAmount) > 0n;
    grants.push({
      kind: "Close authority",
      asset: SYMBOLS.get(r.mint) ?? short(r.mint),
      assetUrl: `https://solscan.io/token/${r.mint}`,
      spender: r.closeAuthority!,
      spenderLabel: null,
      spenderUrl: `https://solscan.io/account/${r.closeAuthority}`,
      amount: native ? "all of it" : "account rent",
      held: r.tokenAmount.uiAmountString ?? null,
      usdAtRisk: null,
      level: native ? "high" : "review",
      why: native
        ? "This address can close the account and take the wrapped SOL in it."
        : "This address can close the account once it is empty and take the rent.",
      revoke: { text: "Remove with the Solana CLI", command: `spl-token authorize ${r.account} close --disable` },
    });
  }
  grants.sort((a, b) => Number(b.level === "high") - Number(a.level === "high"));

  const checks: WalletCheckItem[] = [
    !readAll
      ? { id: "delegates", title: "Token delegates", status: "unknown", detail: "Not every token account could be read. Do not take this as clean." }
      : delegated.length === 0
        ? { id: "delegates", title: "Token delegates", status: "ok", detail: `No delegate on ${rows.length} token account${rows.length === 1 ? "" : "s"}.` }
        : {
            id: "delegates", title: "Token delegates",
            status: grants.some((g) => g.kind === "Token delegate" && g.level === "high") ? "high" : "review",
            detail: `${delegated.length} of ${rows.length} token accounts have a delegate that can move tokens without your signature.`,
          },
    closers.length > 0
      ? {
          id: "close", title: "Close authority",
          status: grants.some((g) => g.kind === "Close authority" && g.level === "high") ? "high" : "review",
          detail: `Another address can close ${closers.length} of your token accounts.`,
        }
      : { id: "close", title: "Close authority", status: readAll ? "ok" : "unknown", detail: readAll ? "No other address can close your token accounts." : "Not every token account could be read." },
    self === null
      ? { id: "owner", title: "Wallet control", status: "unknown", detail: "The wallet account could not be read." }
      : self.owner === null || self.owner === SYSTEM
        ? { id: "owner", title: "Wallet control", status: "ok", detail: self.owner ? "The wallet's own key controls its SOL." : "This address holds no SOL yet, so there is no account to check." }
        : { id: "owner", title: "Wallet control", status: "review", detail: `A program (${self.owner}) controls this account. That is normal for a smart wallet. For an ordinary wallet it means the key no longer controls the SOL.` },
  ];
  return {
    chain: "solana",
    wallet,
    verdict: verdictOf(checks),
    checks,
    grants: grants.slice(0, MAX_GRANTS),
    omitted: Math.max(0, grants.length - MAX_GRANTS),
    usdAtRisk: null,
    checkedAt: new Date().toISOString(),
  };
}

const NEXT: Record<WalletCheck["verdict"], string> = {
  action_required: "Revoke the high-level grants first; each one carries its command.",
  review: "Keep only the grants you still use; each one carries its revoke command.",
  clean: "No address can move this wallet's tokens without a new signature, as far as these checks reach.",
  unknown: "Part of the wallet could not be read. Do not take this as clean; ask again shortly.",
};

/** The paid service. The page shows a failed read; a buyer is not charged for one. */
export async function solWalletAudit(params: Record<string, string>) {
  const wallet = (params.wallet || params.address || "").trim();
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) throw new Error("wallet= must be a Solana wallet address — not charged");
  const r = await solWalletCheck(wallet);
  if (r.checks.find((c) => c.id === "delegates")?.status === "unknown") throw new Error("Not every token account of this wallet could be read right now — not charged");
  return finish({
    ...r,
    recommendation: NEXT[r.verdict],
    note: "Covers SPL and Token-2022 delegates, close authorities and program control of the wallet. Does not cover NFT marketplace listings, a leaked key or an issuer's permanent delegate. Not financial advice.",
  });
}

/** Unknown never reads as clean, and never hides something that was found. */
export function verdictOf(checks: WalletCheckItem[]): WalletCheck["verdict"] {
  const has = (s: WalletCheckItem["status"]) => checks.some((c) => c.status === s);
  return has("high") ? "action_required" : has("review") ? "review" : has("unknown") ? "unknown" : "clean";
}
