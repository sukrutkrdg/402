import { tool } from "@langchain/core/tools";
import { z } from "zod";
import { BazaarClient, type BazaarClientOptions } from "./client";

/**
 * First-class LangChain tool for checking token safety (SAFE / CAUTION / AVOID)
 * across Base, Ethereum, Arbitrum, Optimism, and Solana before trading.
 */
export function createTokenVerdictTool(options: BazaarClientOptions = {}) {
  const client = new BazaarClient(options);
  const serviceByChain: Record<string, string> = {
    base: "token-verdict",
    ethereum: "eth-token-verdict",
    arbitrum: "arb-token-verdict",
    optimism: "op-token-verdict",
    solana: "sol-token-verdict",
  };

  return tool(
    async ({ chain, token, amountUsd }: { chain: string; token: string; amountUsd?: string }) => {
      try {
        const svc = serviceByChain[chain] ?? "token-verdict";
        const params: Record<string, string> =
          chain === "solana"
            ? { mint: token, ...(amountUsd ? { amountUsd } : {}) }
            : { address: token, ...(amountUsd ? { amountUsd } : {}) };
        const result = await client.call(svc, params);
        return typeof result === "string" ? result : JSON.stringify(result);
      } catch (error: unknown) {
        return `Error checking token verdict: ${(error as Error).message}`;
      }
    },
    {
      name: "x402_token_verdict",
      description:
        "Check whether a token on Base, Ethereum, Arbitrum, Optimism, or Solana is SAFE, CAUTION, or AVOID (honeypot, sell tax, B20 freeze/seize, mutable owner powers, exit liquidity).",
      schema: z.object({
        chain: z.enum(["base", "ethereum", "arbitrum", "optimism", "solana"]).default("base"),
        token: z.string().describe("0x... token address on EVM or mint address on Solana"),
        amountUsd: z.string().optional().describe("Optional intended trade size in USD"),
      }),
    },
  );
}

/**
 * First-class LangChain tool for building a guarded, decoded, non-custodial swap
 * transaction (or ERC-5792 Smart Wallet batch) across Base, Ethereum, Arbitrum,
 * Optimism, and Solana. Returns GO with unsigned tx, or STOP with nothing to sign.
 */
export function createSafeSwapTool(options: BazaarClientOptions = {}) {
  const client = new BazaarClient(options);
  const serviceByChain: Record<string, string> = {
    base: "safe-swap",
    ethereum: "eth-safe-swap",
    arbitrum: "arb-safe-swap",
    optimism: "op-safe-swap",
    solana: "sol-safe-swap",
  };

  return tool(
    async ({
      chain,
      sell,
      buy,
      amount,
      taker,
      maxTradeUsd,
      maxGasPct,
    }: {
      chain: string;
      sell: string;
      buy: string;
      amount: string;
      taker: string;
      maxTradeUsd?: string;
      maxGasPct?: string;
    }) => {
      try {
        const svc = serviceByChain[chain] ?? "safe-swap";
        const result = await client.call(svc, {
          sell,
          buy,
          amount,
          taker,
          ...(maxTradeUsd ? { maxTradeUsd } : {}),
          ...(maxGasPct ? { maxGasPct } : {}),
        });
        return typeof result === "string" ? result : JSON.stringify(result);
      } catch (error: unknown) {
        return `Error calling safe-swap: ${(error as Error).message}`;
      }
    },
    {
      name: "x402_safe_swap",
      description:
        "Check token safety, enforce policy, simulate the swap bundle, and return a verified unsigned swap transaction (0x, LCX Liberty DEX, or Jupiter) — or STOP with nothing to sign.",
      schema: z.object({
        chain: z.enum(["base", "ethereum", "arbitrum", "optimism", "solana"]).default("base"),
        sell: z.string().describe("Symbol or address of token being sold (e.g. USDC, ETH)"),
        buy: z.string().describe("Symbol or address of token being bought"),
        amount: z.string().describe("Amount of sell token in whole units, e.g. '25'"),
        taker: z.string().describe("Wallet address (0x... or Solana pubkey) that will sign the swap"),
        maxTradeUsd: z.string().optional().describe("Optional USD trade cap"),
        maxGasPct: z.string().optional().describe("Optional max gas % of trade USD (for Ethereum L1)"),
      }),
    },
  );
}

/**
 * Generic LangChain tool to call any x402 Bazaar service by id.
 */
export function createX402BazaarTool(options: BazaarClientOptions = {}) {
  const client = new BazaarClient(options);

  return tool(
    async ({ service, params }: { service: string; params: Record<string, string> }) => {
      try {
        const result = await client.call(service, params);
        return typeof result === "string" ? result : JSON.stringify(result);
      } catch (error: unknown) {
        return `Error calling ${service}: ${(error as Error).message}`;
      }
    },
    {
      name: "x402_bazaar_call",
      description:
        "Call any x402 Bazaar service by id — guarded swaps, token verdicts, Coinbase tokenized stock checks, B20 precompile audits, and 250+ pay-per-call agent APIs. List at https://402.com.tr/api/catalog.",
      schema: z.object({
        service: z.string().describe("Service id from the catalog, e.g. 'token-verdict', 'safe-swap', 'stock-safe-swap'"),
        params: z.record(z.string()).describe("Query parameters for the service (key-value strings)"),
      }),
    },
  );
}

/** Return the full x402 Bazaar LangChain toolkit (verdict + safe-swap + generic caller). */
export function createX402BazaarToolkit(options: BazaarClientOptions = {}) {
  return [createTokenVerdictTool(options), createSafeSwapTool(options), createX402BazaarTool(options)];
}

export { BazaarClient, type BazaarClientOptions };
