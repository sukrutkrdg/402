/**
 * Arbitrum (chain 42161) SPL-of-EVM safety reads — isolated, plain fetch.
 *
 * GoPlus token_security returns the whole security picture for an EVM token in
 * one call: honeypot, buy/sell tax, mint/owner powers, pausable/blacklist,
 * proxy, verification, LP lock and holder concentration. We reuse the same
 * registered-app auth as the Base path (chain-agnostic), just pointed at 42161.
 * Nothing in the Base/NEAR/Solana paths imports this.
 */
import "server-only";
import { goPlusGetJson } from "../goplus-auth";

export const ARBITRUM_CHAIN_ID = "42161";

export interface ArbSecurity {
  tokenName: string | null;
  tokenSymbol: string | null;
  isHoneypot: boolean | null;
  cannotSellAll: boolean | null;
  buyTaxPct: number | null;
  sellTaxPct: number | null;
  isMintable: boolean | null;
  ownerRenounced: boolean;
  canTakeBackOwnership: boolean | null;
  hiddenOwner: boolean | null;
  transferPausable: boolean | null;
  isBlacklisted: boolean | null;
  /** Owner can still change the tax (all holders, or one address). */
  slippageModifiable: boolean | null;
  personalSlippageModifiable: boolean | null;
  /** Owner can change the max-transaction / max-wallet limits. */
  antiWhaleModifiable: boolean | null;
  /** Owner can change balances directly. */
  ownerChangeBalance: boolean | null;
  selfdestruct: boolean | null;
  isProxy: boolean | null;
  isOpenSource: boolean | null;
  holderCount: number | null;
  lpLockedPct: number | null;
  top10Pct: number | null;
  /** The top holders as GoPlus lists them, percent of supply (0–100). */
  topHolders?: { address: string; percent: number; isContract: boolean }[];
}

const bool = (v: unknown): boolean | null => (v === "1" ? true : v === "0" ? false : null);
/** GoPlus returns ratios as decimal strings (0.1 = 10%). */
const toPct = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) && v !== "" && v != null ? n * 100 : null;
};
const ZERO = "0x0000000000000000000000000000000000000000";

/** The same read for any EVM chain GoPlus covers (evm-chains.ts). */
export type EvmSecurity = ArbSecurity;

/** GoPlus token_security on Arbitrum. Secondary — null on any failure (not fatal). */
const inflight = new Map<string, Promise<ArbSecurity | null>>();

/** Rows GoPlus returned without a honeypot result, kept briefly for the second source (onchain-sell-check.ts). */
const untested = new Map<string, { at: number; row: EvmSecurity }>();
const UNTESTED_MS = 60_000;

/** What GoPlus does know about a token it could not test. Reads the last evmTokenSecurity call, never asks again. */
export function untestedSecurity(chainId: string, addr: string): EvmSecurity | null {
  const hit = untested.get(`${chainId}:${addr.toLowerCase()}`);
  return hit && Date.now() - hit.at < UNTESTED_MS ? hit.row : null;
}

export async function arbTokenSecurity(addr: string): Promise<ArbSecurity | null> {
  return evmTokenSecurity(ARBITRUM_CHAIN_ID, addr);
}

/** GoPlus token_security on any EVM chain id it covers. null on any failure (not fatal). */
export async function evmTokenSecurity(chainId: string, addr: string): Promise<EvmSecurity | null> {
  const key = `${chainId}:${addr.toLowerCase()}`;
  const pending = inflight.get(key);
  if (pending) return pending;
  const p = fetchArbTokenSecurity(addr, chainId).finally(() => {
    inflight.delete(key);
  });
  inflight.set(key, p);
  return p;
}

async function fetchArbTokenSecurity(addr: string, chainId: string = ARBITRUM_CHAIN_ID): Promise<ArbSecurity | null> {
  const url = `https://api.gopluslabs.io/api/v1/token_security/${chainId}?contract_addresses=${addr}`;
  try {
    // Our quota first, the anonymous one when GoPlus refuses it (goplus-auth.ts).
    const j = (await goPlusGetJson(url)) as { code?: number; result?: Record<string, Record<string, unknown>> } | null;
    if (!j || (j.code !== 1 && j.code !== 2)) return null;
    // GoPlus keys the result by the lowercased address.
    const s = j.result?.[addr.toLowerCase()] ?? Object.values(j.result ?? {})[0];
    if (!s) return null;

    const lp = Array.isArray(s.lp_holders) ? (s.lp_holders as Array<{ is_locked?: number; percent?: string }>) : [];
    const lpLocked = lp.filter((h) => h.is_locked === 1).reduce((n, h) => n + (Number(h.percent) || 0), 0) * 100;
    const holders = Array.isArray(s.holders) ? (s.holders as Array<{ address?: string; percent?: string; is_contract?: number }>) : [];
    const top10 = holders.slice(0, 10).reduce((n, h) => n + (Number(h.percent) || 0), 0) * 100;
    const owner = typeof s.owner_address === "string" ? s.owner_address.trim() : "";

    const row: EvmSecurity = {
      tokenName: typeof s.token_name === "string" ? s.token_name : null,
      tokenSymbol: typeof s.token_symbol === "string" ? s.token_symbol : null,
      isHoneypot: bool(s.is_honeypot),
      cannotSellAll: bool(s.cannot_sell_all),
      buyTaxPct: toPct(s.buy_tax),
      sellTaxPct: toPct(s.sell_tax),
      isMintable: bool(s.is_mintable),
      ownerRenounced: owner.toLowerCase() === ZERO,
      canTakeBackOwnership: bool(s.can_take_back_ownership),
      hiddenOwner: bool(s.hidden_owner),
      transferPausable: bool(s.transfer_pausable),
      isBlacklisted: bool(s.is_blacklisted),
      slippageModifiable: bool(s.slippage_modifiable),
      personalSlippageModifiable: bool(s.personal_slippage_modifiable),
      antiWhaleModifiable: bool(s.anti_whale_modifiable),
      ownerChangeBalance: bool(s.owner_change_balance),
      selfdestruct: bool(s.selfdestruct),
      isProxy: bool(s.is_proxy),
      isOpenSource: bool(s.is_open_source),
      holderCount: s.holder_count != null ? Number(s.holder_count) : null,
      lpLockedPct: lp.length ? lpLocked : null,
      top10Pct: holders.length ? top10 : null,
      topHolders: holders.slice(0, 10).map((h) => ({ address: String(h.address ?? "").toLowerCase(), percent: (Number(h.percent) || 0) * 100, isContract: h.is_contract === 1 })),
    };
    if (s.is_honeypot !== undefined) return row;
    if (untested.size >= 200) untested.clear();
    untested.set(`${chainId}:${addr.toLowerCase()}`, { at: Date.now(), row });
    return null;
  } catch {
    return null;
  }
}
