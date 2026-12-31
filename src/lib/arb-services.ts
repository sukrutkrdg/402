/**
 * Arbitrum (chain 42161) token-safety services — the Base hero stack, for the
 * biggest EVM L2. Same token-verdict shape agents already branch on, built on one
 * GoPlus token_security call. Billing parity: when the security read can't run the
 * answer is UNKNOWN with `receipt.refundable = true` — never charged, never a
 * false SAFE. Isolated: nothing in Base/NEAR/Solana imports this. Not advice.
 */
import "server-only";
import { signedCardUrl } from "./verdict-card";
import { createPublicClient, erc20Abi, getAddress, http } from "viem";
import { getSiteUrl } from "./config";
import { evmTokenSecurity, untestedSecurity, type ArbSecurity } from "./arbitrum/token-security";
import { onchainSellCheck, type SellCheck } from "./onchain-sell-check";
import { establishedOnChain } from "./established";
import { bankrLaunch, top10Excluding, type BankrLaunch } from "./bankr-launch";

/** The chain a token-safety read runs on: GoPlus chain id, response key, display name. */
export interface EvmTokenChain {
  goplusId: string;
  key: string;
  name: string;
}
const ARBITRUM: EvmTokenChain = { goplusId: "42161", key: "arbitrum", name: "Arbitrum" };

type Verdict = "SAFE" | "CAUTION" | "AVOID" | "UNKNOWN";

const HEADLINE: Record<Verdict, string> = {
  SAFE: "Looks clean — not a honeypot, sellable, taxes sane, no critical owner power.",
  CAUTION: "Tradeable, but with real risks — size down and stay exit-ready.",
  AVOID: "Do not trade — a terminal flag is set (honeypot, can't-sell, or self-destruct).",
  UNKNOWN: "Not verified — the security read could not run. Re-check before trading.",
};

function addressOf(params: Record<string, string>, chain: EvmTokenChain = ARBITRUM): string {
  const raw = (params.address || params.token || "").trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(raw)) throw new Error(`Provide a valid 0x… ${chain.name} token address (address=)`);
  return getAddress(raw);
}

const now = () => new Date().toISOString();
const unverified = (address: string, extra: Record<string, unknown>, chain: EvmTokenChain = ARBITRUM) =>
  ({ address, chain: chain.key, ...extra, receipt: { refundable: true }, checkedAt: now() });

const LP_LINE = /% of LP is locked — rug setup$/;

/** Build the AVOID / CAUTION / positives lists from a GoPlus Arbitrum security read. */
function assess(s: ArbSecurity, sell: SellCheck | null = null) {
  const avoid: string[] = [];
  const caution: string[] = [];
  const positives: string[] = [];

  if (s.isHoneypot) avoid.push("GoPlus flags this as a HONEYPOT — you would not be able to sell");
  if (s.cannotSellAll) avoid.push("Cannot sell all — the contract blocks selling your full balance");
  if (s.selfdestruct) avoid.push("Contract can self-destruct — the token can be wiped");
  if ((s.sellTaxPct ?? 0) >= 50) avoid.push(`Sell tax is ${s.sellTaxPct!.toFixed(0)}% — an effective honeypot`);

  if (s.isHoneypot === false && s.cannotSellAll === false) positives.push("Sellable — GoPlus found no honeypot or sell block");
  if ((s.sellTaxPct ?? 0) > 0 && (s.sellTaxPct ?? 0) < 50) caution.push(`Sell tax is ${s.sellTaxPct!.toFixed(1)}% — confirm before trading`);
  if ((s.buyTaxPct ?? 0) >= 10) caution.push(`Buy tax is ${s.buyTaxPct!.toFixed(1)}%`);
  if (s.isMintable) caution.push("Supply is mintable — it can be inflated (dilution)"); else if (s.isMintable === false) positives.push("Not mintable — supply is fixed");
  if (!s.ownerRenounced && (s.canTakeBackOwnership || s.hiddenOwner)) caution.push("Owner can reclaim/hide control — a rug lever");
  else if (s.ownerRenounced) positives.push("Ownership renounced");
  if (s.transferPausable) caution.push("Transfers are pausable — the issuer can freeze trading");
  if (s.isBlacklisted) caution.push("Holders can be blacklisted — your address could be blocked from selling");
  if (s.slippageModifiable || s.personalSlippageModifiable) caution.push("Owner can modify trading tax — sell tax can be raised after you buy");
  if (s.ownerChangeBalance) caution.push("Owner can modify holder balances directly");
  if (s.isProxy) caution.push("Upgradeable proxy — the logic can change after you buy");
  if (s.isOpenSource === false) caution.push("Contract is NOT verified/open-source");
  // A blank field is not a clean read: without these, "sellable, taxes sane" was never observed.
  if (sell) {
    const lost = sell.taxPct === null ? "the tax could not be measured" : `${sell.taxPct.toFixed(sell.taxPct % 1 ? 1 : 0)}% was lost to tax`;
    if ((sell.taxPct ?? 0) >= 50) avoid.push(`Sending the token to its pool loses ${sell.taxPct!.toFixed(0)}% — an effective honeypot`);
    // First, so the four-reason limit never drops it.
    caution.unshift(`No full honeypot test for this token. Simulated on-chain, ${sell.passed} of ${sell.tested} large holders could send it to its main pool and ${lost}; other holders may be treated differently`);
  } else if (s.isHoneypot === null) caution.push("GoPlus did not say whether this is a honeypot — sellability is unconfirmed");
  if (!sell && s.sellTaxPct === null) caution.push("Sell tax was not simulated for this token (no indexed pool) — it is unknown, not zero");
  if (typeof s.lpLockedPct === "number" && s.lpLockedPct < 50) caution.push(`Only ${s.lpLockedPct.toFixed(0)}% of LP is locked — rug setup`);
  if (typeof s.top10Pct === "number" && s.top10Pct >= 50) caution.push(`Top-10 holders own ${s.top10Pct.toFixed(0)}% — concentrated`);

  return { avoid, caution, positives };
}

/** arb-token-verdict — SAFE / CAUTION / AVOID for any Arbitrum token. */
export async function arbTokenVerdict(params: Record<string, string>) {
  return evmTokenVerdict(ARBITRUM, params);
}

/**
 * Canonical stablecoins per chain, by symbol: a token that names itself after one of these but
 * sits at another address is an impersonator. Robinhood Chain's dollar is Paxos USDG at
 * 0x5fc5…d168 (its official contracts page); a look-alike "Paxos USDG" exists at 0x0A3B…954F.
 */
const CANONICAL_STABLES: Record<string, Record<string, string>> = {
  "4663": { USDG: "0x5fc5360d0400a0fd4f2af552add042d716f1d168" },
};

/** Pure: the impersonation flag, or null. Exported for tests. */
export function impersonationFlag(goplusId: string, address: string, symbol: string | null, name: string | null): string | null {
  const canon = CANONICAL_STABLES[goplusId];
  if (!canon) return null;
  const words = `${symbol ?? ""} ${name ?? ""}`.toUpperCase();
  for (const [sym, addr] of Object.entries(canon)) {
    if (new RegExp(`\\b${sym}\\b`).test(words) && address.toLowerCase() !== addr) {
      return `Impersonates ${sym}: the canonical ${sym} on this chain is ${addr}, not this contract`;
    }
  }
  return null;
}

/** RPCs for chains with a canonical-stable rule, so the flag still runs when GoPlus has no data. */
const STABLE_RULE_RPC: Record<string, () => string> = {
  "4663": () => process.env.ROBINHOOD_RPC_URL?.trim() || "https://rpc.mainnet.chain.robinhood.com",
};

/** symbol() and name() read on-chain; nulls when unreadable. */
async function onchainNames(goplusId: string, address: string): Promise<{ symbol: string | null; name: string | null }> {
  const rpc = STABLE_RULE_RPC[goplusId];
  if (!rpc) return { symbol: null, name: null };
  try {
    const c = createPublicClient({ transport: http(rpc(), { timeout: 6000 }) });
    const [sym, nm] = await Promise.allSettled([
      c.readContract({ address: getAddress(address), abi: erc20Abi, functionName: "symbol" }),
      c.readContract({ address: getAddress(address), abi: erc20Abi, functionName: "name" }),
    ]);
    return { symbol: sym.status === "fulfilled" ? sym.value : null, name: nm.status === "fulfilled" ? nm.value : null };
  } catch {
    return { symbol: null, name: null };
  }
}

/** token-verdict for any EVM chain GoPlus covers. */
export async function evmTokenVerdict(chain: EvmTokenChain, params: Record<string, string>) {
  const address = addressOf(params, chain);
  let s = await evmTokenSecurity(chain.goplusId, address);
  if (!s && STABLE_RULE_RPC[chain.goplusId]) {
    // No GoPlus data, but an impersonation is decided by name and address alone.
    const n = await onchainNames(chain.goplusId, address);
    const fake = impersonationFlag(chain.goplusId, address, n.symbol, n.name);
    if (fake) {
      const short = `${address.slice(0, 6)}…${address.slice(-4)}`;
      return {
        address,
        chain: chain.key,
        verdict: "AVOID" as const,
        confidence: "high" as const,
        headline: HEADLINE.AVOID,
        reasons: [fake, "GoPlus has no security data for this contract"],
        recommendedMaxSizeUsd: 0,
        detail: { tokenSymbol: n.symbol, tokenName: n.name },
        card: `${short} → AVOID (high confidence). ${fake}`,
        cardUrl: signedCardUrl({ v: "AVOID", addr: address, conf: "high", reason: fake }),
        receipt: { refundable: false },
        checkedAt: new Date().toISOString(),
      };
    }
  }
  let sell: SellCheck | null = null;
  if (!s) {
    const known = untestedSecurity(chain.goplusId, address);
    sell = known && (await onchainSellCheck(chain.goplusId, address, known).catch(() => null));
    if (known && sell) s = { ...known, transferPausable: known.transferPausable ?? (sell.pausable || null), isBlacklisted: known.isBlacklisted ?? (sell.blacklist || null) };
  }
  if (!s) return { ...unverified(address, { verdict: "UNKNOWN", confidence: "low", headline: HEADLINE.UNKNOWN, reasons: ["GoPlus gave no honeypot simulation for this token this call (it often has none for upgradeable proxies) — treat as UNVERIFIED, not safe."], recommendedMaxSizeUsd: null, detail: {} }, chain), card: `${address.slice(0, 6)}…${address.slice(-4)} → UNKNOWN`, cardUrl: signedCardUrl({ v: "UNKNOWN", addr: address }) };

  const { avoid, caution, positives } = assess(s, sell);
  const fake = impersonationFlag(chain.goplusId, address, s.tokenSymbol, s.tokenName);
  if (fake) avoid.unshift(fake);
  const bankr = await bankrLaunch(chain.goplusId, address);
  const launchNotes = bankr ? applyBankrLaunch(bankr, s, caution, positives) : null;
  const context = await settleLpWarning(chain, address, s, avoid, caution);
  const verdict: Verdict = avoid.length ? "AVOID" : caution.length ? "CAUTION" : "SAFE";
  const reasons = (avoid.length ? avoid : caution.length ? caution : positives).slice(0, 4);
  // No sell simulation (GoPlus left the taxes blank) is not a clean sell read.
  const confidence: "high" | "medium" = s.sellTaxPct === null && verdict !== "AVOID" ? "medium" : "high";
  const recommendedMaxSizeUsd = verdict === "AVOID" ? 0 : null;
  const short = `${address.slice(0, 6)}…${address.slice(-4)}`;
  const card = `${short} → ${verdict} (${confidence} confidence). ${reasons[0] ?? ""}`;
  const cardUrl = signedCardUrl({ v: verdict, addr: address, conf: confidence, reason: reasons[0] });

  return {
    address,
    chain: chain.key,
    verdict,
    confidence,
    headline: HEADLINE[verdict],
    reasons,
    recommendedMaxSizeUsd,
    detail: {
      tokenSymbol: s.tokenSymbol,
      isHoneypot: s.isHoneypot,
      buyTaxPct: s.buyTaxPct,
      sellTaxPct: s.sellTaxPct,
      isMintable: s.isMintable,
      ownerRenounced: s.ownerRenounced,
      transferPausable: s.transferPausable,
      isProxy: s.isProxy,
      isOpenSource: s.isOpenSource,
      lpLockedPct: s.lpLockedPct,
      top10Pct: s.top10Pct,
      holderCount: s.holderCount,
      positives,
      ...(context ? { context } : {}),
      ...(sell ? { onchainSellCheck: { ...sell, note: "Used because GoPlus had no honeypot result. Owner powers were only partly read." } } : {}),
      ...(launchNotes ? { launchpad: launchNotes } : {}),
    },
    card,
    cardUrl,
    receipt: { confidence: { band: confidence }, refundable: false },
    checkedAt: now(),
  };
}

/**
 * Unlocked liquidity is a rug signal on a launch, not on a token with many holders and deep pools.
 * Takes that one line out of the cautions for such a token, and returns the note that replaces it.
 */
async function settleLpWarning(chain: EvmTokenChain, address: string, s: ArbSecurity, avoid: string[], caution: string[]): Promise<string | null> {
  const at = caution.findIndex((c) => LP_LINE.test(c));
  if (at < 0) return null;
  const disqualified = [...(avoid.length ? ["terminal flag"] : []), ...(s.hiddenOwner ? ["hidden owner"] : []), ...(s.canTakeBackOwnership ? ["reclaimable ownership"] : [])];
  const e = await establishedOnChain(chain.goplusId, chain.name, address, s.holderCount, disqualified);
  if (!e.established) return null;
  caution.splice(at, 1);
  return `${s.lpLockedPct!.toFixed(0)}% of LP is locked, which is normal for a token like this (${e.basis})`;
}

/**
 * A factory-confirmed Bankr Hook launch: the pool and the vesting escrow are not
 * sellers, so they leave the concentration figure, and the launch terms are told.
 * Mutates the caution / positives lists. Exported for tests.
 */
export function applyBankrLaunch(b: BankrLaunch, s: ArbSecurity, caution: string[], positives: string[]) {
  const holders = s.topHolders ?? [];
  const infraPct = b.infra.map((i) => ({ ...i, percent: +(holders.find((h) => h.address === i.address)?.percent ?? 0).toFixed(2) }));
  const top10 = holders.length ? +top10Excluding(holders, b.infra.map((i) => i.address)).toFixed(2) : null;
  const idx = caution.findIndex((c) => c.startsWith("Top-10 holders own"));
  if (idx >= 0) caution.splice(idx, 1);
  if (top10 !== null && top10 >= 50) caution.push(`Top-10 holders outside the pool and vesting escrow own ${top10.toFixed(0)}% — concentrated`);
  const split = infraPct.filter((i) => i.percent > 0).map((i) => `${i.percent.toFixed(0)}% ${i.role}`).join(", ");
  positives.unshift(
    `Bankr Hook launch (BankrLaunchFactory ${b.factory.slice(0, 6)}…${b.factory.slice(-4)} records it): fixed 100B supply, no owner, mint, tax, pause or blocklist function${split ? `; ${split}` : ""}${b.feePct !== null ? `; ${b.feePct}% fee per trade, taken by the pool hook` : ""}`,
  );
  return { launchpad: "Bankr Hook", factory: b.factory, feePct: b.feePct, infra: infraPct, top10ExcludingInfraPct: top10 };
}

/** arb-sellability — honeypot / can-you-sell for an Arbitrum token. */
export async function arbSellability(params: Record<string, string>) {
  return evmSellability(ARBITRUM, params);
}

export async function evmSellability(chain: EvmTokenChain, params: Record<string, string>) {
  const address = addressOf(params, chain);
  const s = await evmTokenSecurity(chain.goplusId, address);
  if (!s) return unverified(address, { sellable: null, note: "GoPlus did not answer — not charged; retry shortly." }, chain);
  const honeypot = s.isHoneypot === true || s.cannotSellAll === true;
  const sellable = honeypot ? false : s.isHoneypot === false ? true : null;
  return {
    address,
    chain: chain.key,
    sellable,
    honeypot,
    sellTaxPct: s.sellTaxPct,
    headline: honeypot
      ? "HONEYPOT — GoPlus says you cannot sell (honeypot or sell-all block)."
      : sellable
        ? `Sellable — no honeypot; sell tax ${(s.sellTaxPct ?? 0).toFixed(1)}%.`
        : "Sellability unknown from GoPlus this call.",
    detail: { transferPausable: s.transferPausable, isBlacklisted: s.isBlacklisted },
    receipt: { refundable: false },
    checkedAt: now(),
  };
}

/** arb-token-risk — the GoPlus risk flags for an Arbitrum token, as a list. */
export async function arbTokenRisk(params: Record<string, string>) {
  return evmTokenRisk(ARBITRUM, params);
}

export async function evmTokenRisk(chain: EvmTokenChain, params: Record<string, string>) {
  const address = addressOf(params, chain);
  const s = await evmTokenSecurity(chain.goplusId, address);
  if (!s) return unverified(address, { flags: null, note: "GoPlus did not answer — not charged; retry shortly." }, chain);
  const { avoid, caution, positives } = assess(s);
  const level = avoid.length ? "high" : caution.length >= 3 ? "high" : caution.length ? "medium" : "low";
  return {
    address,
    chain: chain.key,
    level,
    headline: `Risk ${level} — ${avoid.length} terminal, ${caution.length} caution flag(s).`,
    terminal: avoid,
    warnings: caution,
    positives,
    detail: { tokenSymbol: s.tokenSymbol, holderCount: s.holderCount, isOpenSource: s.isOpenSource },
    receipt: { refundable: false },
    checkedAt: now(),
  };
}
