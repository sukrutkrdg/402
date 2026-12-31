/**
 * safe-swap for every chain in evm-chains.ts: the Arbitrum arm, built from the
 * table instead of copied per chain.
 *
 * Same path as Base and Arbitrum (base-swap.ts swapOn, safe-swap.ts safeSwapOn):
 * the verdict on the token bought (GoPlus token_security on the chain), the
 * sell-switch rule from the same record, the caller's policy, then the quote with
 * its transaction guarded before anyone signs it. Where LCX Liberty DEX's
 * contracts were found on-chain (Ethereum, Optimism) 0x and LCX are quoted side
 * by side like on Base; elsewhere 0x serves alone and the guard accepts only 0x's
 * AllowanceHolder.
 */

import "server-only";
import { createPublicClient, http, type PublicClient } from "viem";
import { ethTransport } from "./eth-transport";
import { swapOn, type SwapChain } from "./base-swap";
import { safeSwapOn, type SafeSwapChain } from "./safe-swap";
import { evmTokenVerdict, evmSellability, evmTokenRisk, type EvmTokenChain } from "./arb-services";
import { evmTokenSecurity } from "./arbitrum/token-security";
import { swapVerdict } from "./onchain-sell-check";
import { arbOwnerView } from "./arb-swap";
import { EVM_CHAINS, type EvmChainDef } from "./evm-chains";

export function tokenChainOf(def: EvmChainDef): EvmTokenChain {
  return { goplusId: def.goplusId, key: def.key, name: def.name };
}

export function swapChainOf(def: EvmChainDef): SwapChain {
  return {
    id: def.id,
    name: def.name,
    key: def.key,
    lcx: def.lcx,
    majors: def.majors,
    display: def.display,
    examples: def.examples,
    client: () =>
      createPublicClient({
        chain: def.viem,
        transport: def.id === 1 ? ethTransport(8000) : http(process.env[def.rpcEnv] || def.rpcFallback, { timeout: 8000 }),
      }) as PublicClient,
    canSell: async (address) => {
      const s = await evmTokenSecurity(def.goplusId, address);
      if (!s) return { canSell: null, riskLevel: "unknown", reasons: ["GoPlus could not be read"] };
      const blocked = s.isHoneypot === true || s.cannotSellAll === true || (s.sellTaxPct ?? 0) >= 50;
      return {
        canSell: blocked ? false : s.isHoneypot === false ? true : null,
        riskLevel: blocked ? "high" : "unknown",
        reasons: blocked ? ["honeypot, sell-all block or a sell tax of 50% or more (GoPlus)"] : [],
      };
    },
    // Book quotes on chains where LCX + 0x compete (Ethereum, Optimism) alongside Base/Arbitrum.
    book: Boolean(def.lcx),
  };
}

export function safeChainOf(def: EvmChainDef): SafeSwapChain {
  const chain = swapChainOf(def);
  const tokenChain = tokenChainOf(def);
  return {
    chain,
    swap: (p) => swapOn(chain, p),
    usdStables: new Set(def.usdStables),
    verdictOf: async (address) => {
      const [raw, s] = await Promise.all([
        evmTokenVerdict(tokenChain, { address }) as Promise<{ verdict: "SAFE" | "CAUTION" | "AVOID" | "UNKNOWN"; confidence: string; reasons: string[]; recommendedMaxSizeUsd: number | null }>,
        evmTokenSecurity(def.goplusId, address),
      ]);
      const v = swapVerdict(raw);
      return { verdict: v.verdict, confidence: v.confidence, reasons: v.reasons, recommendedMaxSizeUsd: v.recommendedMaxSizeUsd, ownerView: arbOwnerView(s), source: `${def.prefix}-token-verdict` };
    },
  };
}

const byKey = (key: string) => {
  const def = EVM_CHAINS.find((c) => c.key === key);
  if (!def) throw new Error(`Unknown EVM chain ${key}`);
  return def;
};

/** <prefix>-safe-swap: check, then swap. GO with a guarded transaction, or STOP with the rule that failed. */
export const evmSafeSwap = (key: string) => (params: Record<string, string>) => safeSwapOn(safeChainOf(byKey(key)), params);
/** <prefix>-token-verdict: SAFE / CAUTION / AVOID from GoPlus on the chain. */
export const evmVerdictService = (key: string) => (params: Record<string, string>) => evmTokenVerdict(tokenChainOf(byKey(key)), params);
export const evmSellabilityService = (key: string) => (params: Record<string, string>) => evmSellability(tokenChainOf(byKey(key)), params);
export const evmRiskService = (key: string) => (params: Record<string, string>) => evmTokenRisk(tokenChainOf(byKey(key)), params);
