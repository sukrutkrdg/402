import type { ServiceDef } from "./types";
import { arbTokenVerdict, arbSellability, arbTokenRisk } from "../arb-services";
import { arbSafeSwap } from "../arb-swap";

/**
 * Arbitrum (chain 42161) services — an isolated EVM chain arm, settled in USDC on
 * Base or Solana over the existing x402 rail (like the NEAR/Solana arms). Reads
 * GoPlus token_security on 42161. No Base/NEAR/Solana file imports anything here;
 * the dependency arrow points one way (catalog/index → arbitrum).
 */
const ADDR_PARAM = [{ name: "address", label: "Arbitrum token address", placeholder: "e.g. 0x912CE5…E6548", required: true }];

export const ARBITRUM_SERVICES: ServiceDef[] = [
  {
    id: "arb-token-verdict",
    name: "Arbitrum Token Verdict",
    tagline: "One call → SAFE / CAUTION / AVOID for any Arbitrum token",
    description:
      "Token safety check, honeypot check and rug check for any Arbitrum token (chain 42161): is it safe to buy? One SAFE / CAUTION / AVOID verdict from honeypot, buy/sell tax, mintable supply, owner powers (reclaim/hidden owner), pausable transfers, blacklist, upgradeable proxy, source verification, LP-lock and top-10 holder concentration, from GoPlus. Same output shape as the Base hero. An unreadable security check is UNKNOWN, not charged. Not advice.",
    price: "$0.03",
    icon: "🔵",
    category: "Arbitrum",
    params: ADDR_PARAM,
    handler: arbTokenVerdict,
  },
  {
    id: "arb-sellability",
    name: "Arbitrum Sellability / Honeypot",
    tagline: "Can you SELL it back, or is it a honeypot?",
    description:
      "Honeypot / can-you-sell check for any Arbitrum token (GoPlus): sellable or not, sell tax, and a HONEYPOT flag when the contract blocks selling. The check a sniper bot makes before buying. No GoPlus answer → not charged. Not advice.",
    price: "$0.02",
    icon: "🔵",
    category: "Arbitrum",
    params: ADDR_PARAM,
    handler: arbSellability,
  },
  {
    id: "arb-token-risk",
    name: "Arbitrum Token Risk Flags",
    tagline: "GoPlus risk flags (terminal + caution) with a low/medium/high level",
    description:
      "Every GoPlus risk flag for an Arbitrum token in one call — terminal (honeypot, can't-sell, self-destruct) and caution (tax, mintable, owner powers, pausable, blacklist, proxy, unverified, weak LP, concentration) — with a low/medium/high level. No GoPlus answer → not charged. Not advice.",
    price: "$0.02",
    icon: "🔵",
    category: "Arbitrum",
    params: ADDR_PARAM,
    handler: arbTokenRisk,
  },
  {
    id: "arb-safe-swap",
    name: "Arbitrum Safe Swap",
    tagline: "Check, then swap on Arbitrum: verdict, your policy and a guarded transaction in one call",
    description:
      "safe-swap for Arbitrum (chain 42161). Runs arb-token-verdict on the token you buy, refuses it if the owner can still block selling (raisable tax, pause, blacklist), applies your policy (minVerdict, maxTradeUsd, maxSlippageBps, allowTokens), then returns the better of 0x and LCX Liberty DEX with its transaction guarded: known swap contract, approval only for it, exactly the amount asked. GO carries a ready-to-sign transaction; STOP names the failed rule. We never hold funds.",
    price: "$0.04",
    icon: "🛡️",
    category: "Arbitrum",
    params: [
      { name: "sell", label: "Token you sell", placeholder: "USDC", required: true },
      { name: "buy", label: "Token you buy (symbol or 0x Arbitrum address)", placeholder: "ARB", required: true },
      { name: "amount", label: "Amount you sell", placeholder: "100", required: true },
      { name: "taker", label: "Your wallet (signs the swap)", placeholder: "0x…", required: true },
      { name: "minVerdict", label: "Weakest verdict you accept (default CAUTION)", placeholder: "SAFE | CAUTION | UNKNOWN" },
      { name: "maxTradeUsd", label: "Largest trade in USD (optional)", placeholder: "500" },
      { name: "maxSlippageBps", label: "Largest slippage you accept, bps (optional)", placeholder: "100" },
      { name: "maxGasPct", label: "Largest network gas as % of trade USD (optional)", placeholder: "15" },
      { name: "maxMarketLossPct", label: "Largest loss vs DexScreener market prices, % (optional)", placeholder: "10" },
      { name: "allowTokens", label: "Only these tokens, comma-separated (optional)", placeholder: "USDC,ETH,0x…" },
      { name: "allowMutableSellControls", label: "Accept tokens whose owner can still block selling (default no)", placeholder: "1" },
      { name: "slippage", label: "Slippage in bps (optional, default 100)", placeholder: "100" },
    ],
    handler: arbSafeSwap,
  },
];
