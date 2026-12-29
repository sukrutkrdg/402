import type { ServiceDef } from "./types";
import { solTokenVerdict } from "../sol-token-verdict";
import { solSafeSwap } from "../sol-safe-swap";
import { solStablecoinAcceptCheck } from "../sol-stablecoin-accept-check";
import { solWalletAudit } from "../sol-wallet-check";
import {
  solPreTradeGate,
  solTokenRisk,
  solSellability,
  solLpCheck,
  solHolderConcentration,
  solPrice,
  solLiquidity,
  solPreTradeBundle,
  solNewPairs,
  solSafeLaunches,
} from "../sol-services";

/**
 * Solana (SPL) services — a parallel, isolated chain arm, settled in USDC on Base
 * over the existing x402 rail (exactly like the NEAR services). No Base/NEAR file
 * imports anything here; the dependency arrow points one way (catalog/index → solana).
 */
const MINT_PARAM = [{ name: "mint", label: "Solana SPL mint address", placeholder: "e.g. DezXAZ8z…pPB263", required: true }];

export const SOLANA_SERVICES: ServiceDef[] = [
  {
    id: "sol-safe-swap",
    name: "Solana Safe Swap",
    tagline: "Check, then swap on Solana — verdict, your policy and a guarded Jupiter transaction",
    description:
      "Check, then swap on Solana in one call. Runs sol-token-verdict on the token you buy, applies your policy (minVerdict, maxTradeUsd, maxSlippageBps, allowTokens), then returns Jupiter's best route as an unsigned transaction after decoding it: you pay the fee, only Jupiter and system programs run, exactly the amount and mints asked. GO carries the transaction; STOP names the failed rule. Ed25519-signed. We never hold funds.",
    price: "$0.04",
    icon: "◎",
    category: "Solana",
    params: [
      { name: "sell", label: "Token you sell (SOL, USDC, USDT or a mint)", placeholder: "USDC", required: true },
      { name: "buy", label: "Token you buy (SOL, USDC, USDT or a mint)", placeholder: "SOL", required: true },
      { name: "amount", label: "Amount you sell, in whole tokens (10 = 10 USDC, not base units)", placeholder: "10", required: true },
      { name: "taker", label: "Your Solana wallet (signs the swap)", placeholder: "base58 address", required: true },
      { name: "minVerdict", label: "Weakest verdict you accept (default CAUTION)", placeholder: "SAFE | CAUTION | UNKNOWN" },
      { name: "maxTradeUsd", label: "Largest trade in USD (optional)", placeholder: "500" },
      { name: "maxSlippageBps", label: "Largest slippage you accept, bps (optional)", placeholder: "100" },
      { name: "allowTokens", label: "Only these tokens, comma-separated (optional)", placeholder: "USDC,SOL" },
      { name: "slippage", label: "Slippage in bps (optional, default 100)", placeholder: "100" },
    ],
    handler: solSafeSwap,
  },
  {
    id: "sol-stablecoin-accept-check",
    name: "Solana Stablecoin Payment Accept Check",
    tagline: "Before you count a Solana stablecoin payment as received: ACCEPT / REVIEW / REJECT",
    description:
      "One call before accepting a stablecoin payment on Solana: is the mint the issuer's real USDC / USDT / PYUSD / USDG / EURC or a lookalike, has the issuer frozen the payer's token account, is the payer on OFAC's Solana list, is the peg intact, and with tx= did the transfer land from this payer to your wallet for the amount, finalized. ACCEPT, REVIEW or REJECT with each check. The Solana twin of stablecoin-accept-check. Not legal advice.",
    price: "$0.03",
    icon: "🧾",
    category: "Solana",
    params: [
      { name: "from", label: "Payer Solana address", placeholder: "e.g. 9WzDXwBb…AWWM", required: true },
      { name: "token", label: "USDC, USDT, PYUSD, USDG, EURC or mint (default USDC)", placeholder: "USDC" },
      { name: "tx", label: "Payment transaction signature (optional)", placeholder: "" },
      { name: "to", label: "Your receiving Solana address (optional)", placeholder: "" },
      { name: "amount", label: "Expected amount (optional)", placeholder: "2500" },
    ],
    handler: solStablecoinAcceptCheck,
  },
  {
    id: "sol-wallet-audit",
    name: "Solana Wallet Audit",
    tagline: "Who can move tokens out of this Solana wallet without a new signature?",
    description:
      "Is this Solana wallet safe? Lists every address that can move its tokens without a new signature: SPL and Token-2022 delegates (how much, unlimited or not, over what balance), foreign close authorities, and a program that controls the wallet itself. Recognises the Solana Subscriptions & Allowances program, so an agent budget is not reported as a drain. Verdict clean / review / action_required, with the revoke command per grant. The Solana twin of agent-wallet-audit.",
    price: "$0.03",
    icon: "🛡️",
    category: "Solana",
    params: [{ name: "wallet", label: "Solana wallet address", placeholder: "e.g. 9WzDXwBb…AWWM", required: true }],
    handler: solWalletAudit,
  },
  {
    id: "sol-token-verdict",
    name: "Solana Token Verdict",
    tagline: "One call → SAFE / CAUTION / AVOID for any Solana (SPL) token",
    description:
      "Token safety check, honeypot check and rug check for any Solana (SPL) token: is it safe to buy? One SAFE / CAUTION / AVOID verdict from mint & freeze authority (the Solana seize/freeze analog), Token-2022 extensions (permanent-delegate seize, transfer-hook honeypot, non-transferable, frozen-by-default), Jupiter sellability (buy-but-not-sell = honeypot) and RugCheck LP-lock + concentration. Same output shape as the Base hero. An unrunnable gating read is UNKNOWN, not charged. Not advice.",
    price: "$0.03",
    icon: "◎",
    category: "Solana",
    params: MINT_PARAM,
    handler: solTokenVerdict,
  },
  {
    id: "sol-pre-trade-gate",
    name: "Solana Pre-Trade Gate",
    tagline: "GO / HOLD / STOP for any SPL token — the call every bot makes before it buys",
    description:
      "The one call a Solana trading agent makes before each buy: GO / HOLD / STOP for any SPL mint, with the reasons and a recommended max size. Distils the full safety stack (mint/freeze authority, Token-2022 seize extensions, Jupiter sellability, RugCheck LP-lock) into a single trade decision. STOP on any terminal flag (seize, honeypot, freeze-trap). Unverified mint is UNKNOWN, not charged. Not advice.",
    price: "$0.04",
    icon: "◎",
    category: "Solana",
    params: MINT_PARAM,
    handler: solPreTradeGate,
  },
  {
    id: "sol-token-risk",
    name: "Solana Token Safety Score",
    tagline: "RugCheck risk score (0–100) + the flags behind it",
    description:
      "Solana token safety score: a single risk score (0 = clean … 100 = max risk) for any SPL mint, with the danger flags and warnings behind it, from RugCheck. Low/medium/high band for a quick gate. If RugCheck does not answer, you are not charged. Not advice.",
    price: "$0.02",
    icon: "◎",
    category: "Solana",
    params: MINT_PARAM,
    handler: solTokenRisk,
  },
  {
    id: "sol-sellability",
    name: "Solana Sellability / Honeypot",
    tagline: "Can you SELL it back, or is it a honeypot?",
    description:
      "Probes a real sell route back to USDC (Jupiter) for any SPL mint: sellable or not, price impact, and a HONEYPOT flag when it's buyable but has no sell route AND an active freeze authority. The check sniper bots make before buying. Unreadable mint or no Jupiter answer → not charged. Not advice.",
    price: "$0.02",
    icon: "◎",
    category: "Solana",
    params: MINT_PARAM,
    handler: solSellability,
  },
  {
    id: "sol-lp-check",
    name: "Solana LP Lock Check",
    tagline: "How much liquidity is locked/burned — rug-pull setup detector",
    description:
      "What share of the liquidity pool is locked or burned for any SPL mint (via RugCheck): strong / partial / weak, with the locked percentage. Weak LP = the deployer can pull liquidity (classic rug). If RugCheck does not report LP, you are not charged. Not advice.",
    price: "$0.02",
    icon: "◎",
    category: "Solana",
    params: MINT_PARAM,
    handler: solLpCheck,
  },
  {
    id: "sol-holder-concentration",
    name: "Solana Holder Concentration",
    tagline: "Top-10 holder % — insider / bundle signal",
    description:
      "Share of supply held by the 10 largest accounts for any SPL mint (low/medium/high), plus the single largest holder, via getTokenLargestAccounts. A high number flags insider/bundle concentration — though the largest accounts can include the LP pool, a CEX or a burn address. Unreadable mint or no holder data → not charged. Not advice.",
    price: "$0.03",
    icon: "◎",
    category: "Solana",
    params: MINT_PARAM,
    handler: solHolderConcentration,
  },
  {
    id: "sol-price",
    name: "Solana Token Price",
    tagline: "Spot USD price from the deepest DEX pair",
    description:
      "Solana token price API: spot USD crypto price for any SPL mint from the deepest DEX pair (DexScreener), with FDV and the number of pairs. No DEX price found → not charged. Not advice.",
    price: "$0.01",
    icon: "◎",
    category: "Solana",
    params: MINT_PARAM,
    handler: solPrice,
  },
  {
    id: "sol-pre-trade-bundle",
    name: "Solana Pre-Trade Bundle",
    tagline: "The whole Solana stack in one call — gate + safety + holders + market",
    description:
      "One call returns everything a Solana agent needs before a buy: a GO / HOLD / STOP gate, the full safety verdict (authorities, Token-2022 seize extensions, sellability, LP-lock), top-10 holder concentration, and market depth (price, liquidity, 24h volume). Fewer round-trips than calling each check. An unreadable gating read is UNKNOWN, not charged. Not advice.",
    price: "$0.05",
    icon: "◎",
    category: "Solana",
    params: MINT_PARAM,
    handler: solPreTradeBundle,
  },
  {
    id: "sol-new-pairs",
    name: "Solana New Pairs",
    tagline: "Freshly-created Solana pools (incl. pump.fun) — poll the delta, snipe, verify",
    description:
      "The newest Solana DEX pools (via GeckoTerminal), each with its mint, age, liquidity, 24h volume and a pump.fun flag — the fresh-launch feed sniper bots watch. Built for a tight poll loop: pass since=<cursor> to get ONLY pools created since your last call, and read `cursor` back for the next poll. Optional: limit (1–30), minLiquidityUsd. New ≠ safe: pair with sol-token-verdict before buying. No feed → not charged. Not advice.",
    price: "$0.01",
    icon: "◎",
    category: "Solana",
    params: [
      { name: "since", label: "Cursor (ISO) — only newer pools", placeholder: "2026-11-27T08:00:00Z", required: false },
      { name: "limit", label: "Max pools (1–30)", placeholder: "15", required: false },
      { name: "minLiquidityUsd", label: "Min liquidity USD", placeholder: "0", required: false },
    ],
    handler: solNewPairs,
  },
  {
    id: "sol-safe-launches",
    name: "Solana Safe Launches Feed",
    tagline: "Fresh pools + a built-in clean/risky/danger screen — poll the delta, skip the rugs",
    description:
      "Fresh-launch feed with a safety screen built in: the newest Solana pools (incl. pump.fun), each tagged clean / risky / danger from a fast mint-level check (mint & freeze authority renounced, Token-2022 seize extensions). Built for a poll loop — pass since=<cursor> to screen ONLY pools since your last call, read `cursor` back for the next, then run sol-pre-trade-gate on the ones you like. Optional: limit (1–20), minLiquidityUsd. No feed → not charged. Not advice.",
    price: "$0.02",
    icon: "◎",
    category: "Solana",
    params: [
      { name: "since", label: "Cursor (ISO) — only newer pools", placeholder: "2026-11-27T08:00:00Z", required: false },
      { name: "limit", label: "Max pools (1–20)", placeholder: "12", required: false },
      { name: "minLiquidityUsd", label: "Min liquidity USD", placeholder: "0", required: false },
    ],
    handler: solSafeLaunches,
  },
  {
    id: "sol-liquidity",
    name: "Solana Liquidity & Volume",
    tagline: "Pool depth, 24h volume and FDV — room to size in and out?",
    description:
      "Liquidity depth (deep/moderate/thin), 24h volume and FDV for any SPL mint from the deepest DEX pair (DexScreener) — so an agent knows whether it can size in and exit without wrecking the price. No DEX liquidity found → not charged. Not advice.",
    price: "$0.02",
    icon: "◎",
    category: "Solana",
    params: MINT_PARAM,
    handler: solLiquidity,
  },
];
