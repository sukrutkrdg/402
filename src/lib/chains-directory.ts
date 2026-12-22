/**
 * The machine-readable list of chains safe-swap and token-verdict serve, for
 * /api/chains. Built from the same tables the services use (BASE_SAFE, ARB_SAFE,
 * EVM_CHAINS, SOL_MAJORS), so it cannot drift from what the endpoints accept.
 */

import { ALLOWANCE_HOLDER, BASE_SAFE, type SafeSwapChain } from "@/lib/safe-swap";
import { ARB_SAFE } from "@/lib/arb-swap";
import { EVM_CHAINS } from "@/lib/evm-chains";
import { SOL_MAJORS } from "@/lib/sol-safe-swap";
import { SERVICES } from "@/lib/services";

const LCX_ROUTER = "0x0000000000b1ae06c96ab73ff4360d7aeaab56f0";
const LCX_FEE_CONTRACT = "0xa21cc8129ac9ed88435c67b889f66c0279bf63ce";
const JUPITER_V6 = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";

export interface ChainToken {
  symbol: string;
  address: string;
  decimals: number;
  /** Selling it gives the trade size in USD (maxTradeUsd works). */
  usdStable: boolean;
}

export interface ChainEntry {
  key: string;
  name: string;
  /** EVM chain id, or "solana". */
  chainId: number | "solana";
  safeSwap: { service: string; price: string; url: string; routes: string[]; swapTargets: string[] };
  tokenVerdict: { service: string; price: string; url: string; param: "address" | "mint" };
  /** Symbols accepted as sell/buy; any other token goes by address (and gets a verdict). */
  tokens: ChainToken[];
}

const priceOf = (id: string) => SERVICES.find((s) => s.id === id && !s.hidden)?.price ?? null;

function evmEntry(site: string, cfg: SafeSwapChain, ids: { swap: string; verdict: string }, lcx: boolean): ChainEntry | null {
  const swapPrice = priceOf(ids.swap);
  const verdictPrice = priceOf(ids.verdict);
  if (!swapPrice || !verdictPrice) return null; // not listed
  const c = cfg.chain;
  return {
    key: c.key,
    name: c.name,
    chainId: c.id,
    safeSwap: {
      service: ids.swap,
      price: swapPrice,
      url: `${site}/api/x402/${ids.swap}`,
      routes: lcx ? ["0x", "LCX Liberty DEX"] : ["0x"],
      swapTargets: lcx ? [ALLOWANCE_HOLDER, LCX_ROUTER, LCX_FEE_CONTRACT] : [ALLOWANCE_HOLDER],
    },
    tokenVerdict: { service: ids.verdict, price: verdictPrice, url: `${site}/api/x402/${ids.verdict}`, param: "address" },
    tokens: Object.entries(c.majors).map(([key, m]) => ({
      symbol: c.display?.[key] ?? key,
      address: m.address,
      decimals: m.decimals,
      usdStable: cfg.usdStables.has(key),
    })),
  };
}

export function chainsDirectory(site: string) {
  const evm: (ChainEntry | null)[] = [
    evmEntry(site, BASE_SAFE, { swap: "safe-swap", verdict: "token-verdict" }, true),
    evmEntry(site, ARB_SAFE, { swap: "arb-safe-swap", verdict: "arb-token-verdict" }, true),
    ...EVM_CHAINS.filter((d) => d.listed).map((d) =>
      evmEntry(
        site,
        {
          chain: { id: d.id, name: d.name, key: d.key, majors: d.majors, display: d.display, examples: d.examples } as SafeSwapChain["chain"],
          usdStables: new Set(d.usdStables),
        } as SafeSwapChain,
        { swap: `${d.prefix}-safe-swap`, verdict: `${d.prefix}-token-verdict` },
        d.lcx,
      ),
    ),
  ];
  const solSwap = priceOf("sol-safe-swap");
  const solVerdict = priceOf("sol-token-verdict");
  const solana: ChainEntry | null =
    solSwap && solVerdict
      ? {
          key: "solana",
          name: "Solana",
          chainId: "solana",
          safeSwap: { service: "sol-safe-swap", price: solSwap, url: `${site}/api/x402/sol-safe-swap`, routes: ["Jupiter"], swapTargets: [JUPITER_V6] },
          tokenVerdict: { service: "sol-token-verdict", price: solVerdict, url: `${site}/api/x402/sol-token-verdict`, param: "mint" },
          tokens: Object.entries(SOL_MAJORS).map(([symbol, m]) => ({ symbol, address: m.mint, decimals: m.decimals, usdStable: m.stable })),
        }
      : null;
  const chains = [...evm, solana].filter((c): c is ChainEntry => c !== null);
  return {
    description:
      "Chains x402 Bazaar's safe-swap and token-verdict serve. Pass a symbol from `tokens` (case-insensitive) or a token address as sell/buy; a token not in `tokens` gets a token-verdict before any swap. A safe-swap GO transaction only ever targets one of `swapTargets`.",
    payment: "Every service is paid over x402 in USDC on Base (eip155:8453) or Solana; the chain you trade on does not change how you pay.",
    count: chains.length,
    chains,
  };
}
