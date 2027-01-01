import type { ServiceDef } from "./types";
import { EVM_CHAINS, type EvmChainDef } from "../evm-chains";
import { evmSafeSwap, evmVerdictService } from "../evm-swap";

/**
 * Token-safety and safe-swap for every chain in evm-chains.ts, built from the
 * table: <prefix>-token-verdict ($0.03) and <prefix>-safe-swap ($0.04), the
 * Arbitrum arm's two headline services on each chain. Settled in USDC on Base
 * or Solana over the existing x402 rail, like every other chain arm.
 *
 * A chain with `listed: false` is callable but hidden from the marketplace and
 * public catalog until a paid production call has verified it.
 */
const servicesFor = (c: EvmChainDef): ServiceDef[] => {
  const lcx = c.lcx ? "the better of 0x and LCX Liberty DEX" : "a 0x route";
  return [
    {
      id: `${c.prefix}-token-verdict`,
      name: `${c.name} Token Verdict`,
      tagline: `One call → SAFE / CAUTION / AVOID for any ${c.name} token`,
      description: `Token safety check, honeypot check and rug check for any ${c.name} token (chain ${c.id}). Use before buying. One SAFE / CAUTION / AVOID verdict from honeypot, buy/sell tax, mintable supply, owner powers, pausable transfers, blacklist, upgradeable proxy, source verification, LP-lock and top-10 holder concentration, from GoPlus. An unreadable security check is UNKNOWN, not charged. Not advice.`,
      price: "$0.03",
      icon: "🔷",
      category: c.name,
      params: [{ name: "address", label: `${c.name} token address`, placeholder: `e.g. ${c.exampleToken.address.slice(0, 8)}…${c.exampleToken.address.slice(-4)}`, required: true }],
      handler: evmVerdictService(c.key),
      hidden: !c.listed,
    },
    {
      id: `${c.prefix}-safe-swap`,
      name: `${c.name} Safe Swap`,
      tagline: `Check, then swap on ${c.name}: verdict, your policy and a guarded transaction in one call`,
      description: `Safe swap on ${c.name} (chain ${c.id}). Use to buy or sell a token. Runs ${c.prefix}-token-verdict on the token you buy, refuses it if the owner can still block selling, applies your policy (minVerdict, maxTradeUsd, maxSlippageBps, allowTokens), then returns ${lcx} with its transaction guarded: known swap contract, approval only for it, exactly the amount asked, payout to your wallet. GO = ready-to-sign transaction; STOP = the failed rule. We never hold funds.`,
      price: "$0.04",
      icon: "🛡️",
      category: c.name,
      params: [
        { name: "sell", label: `Token you sell (symbol: ${c.examples} or 0x address)`, placeholder: c.display?.[c.usdStables[0]] ?? c.usdStables[0], required: true },
        { name: "buy", label: `Token you buy (symbol or 0x ${c.name} address)`, placeholder: c.exampleToken.symbol, required: true },
        { name: "amount", label: "Amount you sell", placeholder: "100", required: true },
        { name: "taker", label: "Your wallet (signs the swap)", placeholder: "0x…", required: true },
        { name: "minVerdict", label: "Weakest verdict you accept (default CAUTION)", placeholder: "SAFE | CAUTION | UNKNOWN" },
        { name: "maxTradeUsd", label: "Largest trade in USD (optional)", placeholder: "500" },
        { name: "maxSlippageBps", label: "Largest slippage you accept, bps (optional)", placeholder: "100" },
        { name: "maxGasPct", label: "Largest network gas as % of trade USD (optional, e.g. 15 on Ethereum L1)", placeholder: "15" },
        { name: "maxMarketLossPct", label: "Largest loss vs DexScreener market prices, % (optional)", placeholder: "10" },
        { name: "allowTokens", label: "Only these tokens, comma-separated (optional)", placeholder: "USDC,0x…" },
        { name: "allowMutableSellControls", label: "Accept tokens whose owner can still block selling (default no)", placeholder: "1" },
        { name: "slippage", label: "Slippage in bps (optional, default 100)", placeholder: "100" },
      ],
      handler: evmSafeSwap(c.key),
      hidden: !c.listed,
    },
  ];
};

export const EVM_SERVICES: ServiceDef[] = EVM_CHAINS.flatMap(servicesFor);
