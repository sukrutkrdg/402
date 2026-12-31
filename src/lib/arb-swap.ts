/**
 * Arbitrum (chain 42161) swaps: arb-safe-swap, the Base safe-swap on Arbitrum.
 *
 * The same path as Base (base-swap.ts swapOn, safe-swap.ts safeSwapOn): 0x and
 * LCX Liberty DEX quoted at the same moment (BASE_SWAP_PROVIDER, the same fee
 * recipient and rate; LCX has registered our fee on Arbitrum too), the better
 * net output served, and the transaction guarded before anyone signs it. 0x's
 * AllowanceHolder, the LCX router and the LCX fee contract sit at the same
 * addresses on Arbitrum as on Base (code and the fee contract's core() checked
 * on-chain 2026-12-18), so the guard's target list holds on both.
 *
 * The verdict comes from arb-token-verdict (GoPlus on 42161). The sell-switch
 * rule reads the same GoPlus record: a token whose owner can still raise the
 * tax, pause, blacklist or edit balances is refused unless the caller opts out.
 * An unreadable record is UNKNOWN and not confirmed, so the default policy stops.
 */

import "server-only";
import { createPublicClient, http, type PublicClient } from "viem";
import { arbitrum } from "viem/chains";
import { swapOn, type SwapChain } from "./base-swap";
import { safeSwapOn, type OwnerView, type SafeSwapChain } from "./safe-swap";
import { arbTokenVerdict } from "./arb-services";
import { swapVerdict } from "./onchain-sell-check";
import { arbTokenSecurity, type ArbSecurity } from "./arbitrum/token-security";

const NATIVE = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";

/** Majors: named by symbol, skip the sellability check. Symbols and decimals read on-chain 2026-12-18. */
export const ARB_MAJORS: Record<string, { address: string; decimals: number }> = {
  ETH: { address: NATIVE, decimals: 18 },
  WETH: { address: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1", decimals: 18 },
  USDC: { address: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", decimals: 6 },
  "USDC.E": { address: "0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8", decimals: 6 },
  USDT: { address: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", decimals: 6 },
  DAI: { address: "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1", decimals: 18 },
  WBTC: { address: "0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f", decimals: 8 },
  ARB: { address: "0x912CE59144191C1204E64559FE8253a0e49E6548", decimals: 18 },
  GMX: { address: "0xfc5A1A6EB076a2C7aD06eD22C90d7E710E35ad0a", decimals: 18 },
  LINK: { address: "0xf97f4df75117a78c1A5a0DBb814Af92458539FB4", decimals: 18 },
};

export const ARB_CHAIN: SwapChain = {
  id: 42161,
  name: "Arbitrum",
  key: "arbitrum",
  majors: ARB_MAJORS,
  display: { "USDC.E": "USDC.e" },
  examples: "ETH, USDC, USDT, WETH, WBTC, ARB…",
  client: () => createPublicClient({ chain: arbitrum, transport: http(process.env.ARBITRUM_RPC_URL || undefined, { timeout: 8000 }) }) as PublicClient,
  canSell: async (address) => {
    const s = await arbTokenSecurity(address);
    if (!s) return { canSell: null, riskLevel: "unknown", reasons: ["GoPlus could not be read"] };
    const blocked = s.isHoneypot === true || s.cannotSellAll === true || (s.sellTaxPct ?? 0) >= 50;
    return {
      canSell: blocked ? false : s.isHoneypot === false ? true : null,
      riskLevel: blocked ? "high" : "unknown",
      reasons: blocked ? ["honeypot, sell-all block or a sell tax of 50% or more (GoPlus)"] : [],
    };
  },
  // Booked with chain: "arbitrum" alongside Base, Ethereum and Optimism.
  book: true,
};

/** arb-swap: the unguarded quote, for tests and the safe path. */
export async function arbSwap(params: Record<string, string>) {
  return swapOn(ARB_CHAIN, params);
}

/** GoPlus fields that are owner powers able to block a sell, by the names safe-swap's sell-switch rule uses. */
const SELL_SWITCH: [keyof ArbSecurity, string][] = [
  ["slippageModifiable", "slippage_modifiable"],
  ["personalSlippageModifiable", "personal_slippage_modifiable"],
  ["transferPausable", "transfer_pausable"],
  ["isBlacklisted", "is_blacklisted"],
  ["cannotSellAll", "cannot_sell_all"],
  ["antiWhaleModifiable", "anti_whale_modifiable"],
  ["ownerChangeBalance", "owner_change_balance"],
  ["hiddenOwner", "hidden_owner"],
  ["canTakeBackOwnership", "can_take_back_ownership"],
];

/** Holders from which a proxy whose powers GoPlus cannot read is accepted by default. */
const WIDELY_HELD = 10_000;

/** What the owner of an Arbitrum token can still do, in the shape safe-swap's sell-switch rule reads. */
export function arbOwnerView(s: ArbSecurity | null): OwnerView | null {
  if (!s) return { status: "unverified", reason: "GoPlus could not be read for this token" };
  // GoPlus can only see powers in source it can read, and leaves the fields out otherwise.
  // Neither an unread field nor unverified source is evidence that there is no power.
  if (s.isOpenSource === false) return { status: "flagged", saw: { powers: ["not_open_source"] } };
  const powers = SELL_SWITCH.filter(([k]) => s[k] === true).map(([, name]) => name);
  // A renounced owner (explicit 0x0) can no longer use the powers its code has,
  // unless it is a proxy (separate admin), can take ownership back, hides one, or blocks selling all.
  if (s.ownerRenounced && !s.isProxy && !s.hiddenOwner && !s.canTakeBackOwnership && !s.cannotSellAll) {
    return { status: "clean", reason: powers.length ? `ownership renounced, so ${powers.join(", ")} cannot be used` : "ownership renounced" };
  }
  // cannot_sell_all is left blank for many sound tokens (GRAIL, OP, UNI on 2026-12-29), and the verdict reads it too.
  const unread = SELL_SWITCH.filter(([k]) => s[k] === null && k !== "cannotSellAll").map(([, name]) => name);
  // GoPlus reports no owner powers for a proxy (LINK, ARB and most bridged tokens on Arbitrum). A widely
  // held one passes with that said; the verdict already carries the "upgradeable proxy" caution.
  if (!powers.length && unread.length && s.isProxy && s.isOpenSource === true && (s.holderCount ?? 0) >= WIDELY_HELD) {
    return { status: "clean", reason: `upgradeable proxy: GoPlus does not report its owner powers, so they are not ruled out; accepted because ${s.holderCount} wallets hold it` };
  }
  if (!powers.length && (s.isOpenSource === null || unread.length)) {
    return { status: "unverified", reason: `GoPlus did not report ${[...(s.isOpenSource === null ? ["is_open_source"] : []), ...unread].join(", ")}` };
  }
  if (!powers.length) return { status: "clean", reason: "no owner power that can block a sell (GoPlus)" };
  return { status: "flagged", saw: { powers } };
}

export const ARB_SAFE: SafeSwapChain = {
  chain: ARB_CHAIN,
  swap: (p) => arbSwap(p),
  usdStables: new Set(["USDC", "USDC.E", "USDT", "DAI"]),
  verdictOf: async (address) => {
    const [raw, s] = await Promise.all([
      arbTokenVerdict({ address }) as Promise<{ verdict: "SAFE" | "CAUTION" | "AVOID" | "UNKNOWN"; confidence: string; reasons: string[]; recommendedMaxSizeUsd: number | null }>,
      arbTokenSecurity(address),
    ]);
    const v = swapVerdict(raw);
    return { verdict: v.verdict, confidence: v.confidence, reasons: v.reasons, recommendedMaxSizeUsd: v.recommendedMaxSizeUsd, ownerView: arbOwnerView(s), source: "arb-token-verdict" };
  },
};

/** arb-safe-swap: check, then swap, on Arbitrum. GO with a guarded transaction, or STOP with the rule that failed. */
export async function arbSafeSwap(params: Record<string, string>) {
  return safeSwapOn(ARB_SAFE, params);
}
