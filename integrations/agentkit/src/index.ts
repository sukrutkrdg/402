/**
 * x402 Bazaar actions for Coinbase AgentKit — non-custodial pre-sign guard & safe swaps.
 *
 *   const agentkit = await AgentKit.from({
 *     walletProvider,
 *     actionProviders: [x402BazaarActionProvider({ creditToken: process.env.X402_CREDIT_TOKEN })],
 *   });
 *
 * Calls are paid with the credit token if given (including Fleet child tokens with
 * daily spend caps and locked swapPolicy), else per call over x402 from the AgentKit
 * wallet itself. Swaps are executed by that wallet; nothing is held by x402 Bazaar.
 */

import { z } from "zod";
import { ActionProvider, CreateAction, EvmWalletProvider, type Network } from "@coinbase/agentkit";
import { encodeFunctionData, erc20Abi } from "viem";
import {
  BazaarClient,
  baseOriginToken,
  assertSafeBaseSwap,
  assertSafeDeposit,
  type NearSwapQuote,
  type SafeSwapOutcome,
} from "./client.js";

export { BazaarClient } from "./client.js";

const TokenVerdictSchema = z
  .object({
    chain: z
      .enum(["base", "ethereum", "arbitrum", "optimism", "solana", "near"])
      .default("base")
      .describe("Chain where the token lives: base, ethereum, arbitrum, optimism, solana, or near"),
    token: z.string().describe("Token address (0x... on EVM, mint on Solana, or account on NEAR)"),
    sizeUsd: z.number().positive().optional().describe("Intended trade size in USD to check pool exit depth"),
  })
  .strip();

const GuardedSwapSchema = z
  .object({
    sell: z.string().describe("Token to sell: ETH, USDC, USDT, WETH, cbBTC, AERO... or a 0x... address"),
    buy: z.string().describe("Token to buy: symbol or 0x... address"),
    amount: z.string().describe("Amount of sell token in whole units, e.g. '25' or '0.01'"),
    slippageBps: z.number().int().min(1).max(1000).optional().describe("Slippage tolerance in bps (default 100 = 1%)"),
    minVerdict: z.enum(["SAFE", "CAUTION"]).optional().describe("Minimum acceptable token safety verdict (default CAUTION)"),
    maxTradeUsd: z.number().positive().optional().describe("Maximum USD value allowed for this swap"),
    maxGasPct: z.number().positive().max(100).optional().describe("Maximum network gas as % of trade USD (useful on Ethereum L1)"),
  })
  .strip();

const CrossChainSchema = z
  .object({
    from: z.string().describe("Asset you pay with: USDC (on NEAR), NEAR, USDC@base, ETH@base, BTC@btc, SOL@sol..."),
    to: z.string().describe("Asset you want, same forms"),
    amount: z.string().describe("Amount of the paying asset in whole units"),
    recipient: z.string().describe("Address on the destination chain that receives the output"),
    refundTo: z.string().optional().describe("Address on the origin chain for a refund (default: this wallet on Base)"),
  })
  .strip();

const StatusSchema = z.object({ depositAddress: z.string().describe("The deposit address the cross-chain swap returned") }).strip();

const CallSchema = z
  .object({
    service: z.string().describe("Service id from https://402.com.tr/api/catalog, e.g. token-verdict, stock-safe-swap, b20-safety"),
    params: z.record(z.string()).describe("Query parameters for that service"),
  })
  .strip();

export interface X402BazaarOptions {
  /** Prepaid credit token (ck_...). Without it, each call is paid over x402 from the AgentKit wallet. */
  creditToken?: string;
  baseUrl?: string;
  /** Optional recipient allowlist for automatic cross-chain deposits. */
  allowedRecipients?: string[];
}

const VERDICT_SERVICE: Record<string, string> = {
  base: "token-verdict",
  ethereum: "eth-token-verdict",
  arbitrum: "arb-token-verdict",
  optimism: "op-token-verdict",
  solana: "sol-token-verdict",
  near: "near-pre-trade-gate",
};

const SWAP_SERVICE_BY_CHAIN_ID: Record<string, { service: string; label: string; explorer: string }> = {
  "8453": { service: "safe-swap", label: "Base", explorer: "https://basescan.org/tx/" },
  "1": { service: "eth-safe-swap", label: "Ethereum", explorer: "https://etherscan.io/tx/" },
  "42161": { service: "arb-safe-swap", label: "Arbitrum", explorer: "https://arbiscan.io/tx/" },
  "10": { service: "op-safe-swap", label: "Optimism", explorer: "https://optimistic.etherscan.io/tx/" },
};

export class X402BazaarActionProvider extends ActionProvider<EvmWalletProvider> {
  constructor(private options: X402BazaarOptions = {}) {
    super("x402bazaar", []);
  }

  private client(wallet: EvmWalletProvider): BazaarClient {
    return new BazaarClient({
      baseUrl: this.options.baseUrl,
      creditToken: this.options.creditToken,
      signer: {
        address: wallet.getAddress() as `0x${string}`,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        signTypedData: (td) => wallet.signTypedData(td as any) as Promise<`0x${string}`>,
      },
    });
  }

  @CreateAction({
    name: "pre_trade_check",
    description:
      "Check a token BEFORE buying it — returns SAFE / CAUTION / AVOID (or GO / HOLD / STOP) with concrete risk reasons, max recommended trade size, honeypot & sell-tax simulation, Base B20 seize/freeze precompile checks, owner powers, and exit liquidity. Never buy on AVOID or STOP.",
    schema: TokenVerdictSchema,
  })
  async preTradeCheck(wallet: EvmWalletProvider, args: z.infer<typeof TokenVerdictSchema>): Promise<string> {
    try {
      const c = this.client(wallet);
      const svc = VERDICT_SERVICE[args.chain] ?? "token-verdict";
      const params: Record<string, string | number | undefined> =
        args.chain === "near"
          ? { token: args.token, size: args.sizeUsd }
          : args.chain === "solana"
            ? { mint: args.token, amountUsd: args.sizeUsd }
            : { address: args.token, amountUsd: args.sizeUsd };
      const r = await c.call(svc, params);
      return JSON.stringify(r);
    } catch (e) {
      return `Error: ${(e as Error).message}`;
    }
  }

  @CreateAction({
    name: "safe_swap",
    description:
      "Execute a guarded non-custodial DEX swap on Base, Ethereum, Arbitrum, or Optimism (best output across 0x and LCX Liberty DEX). Runs token-verdict, mutable owner-power checks, caller policy (minVerdict, maxTradeUsd, maxGasPct), live EVM state-fork bundle simulation, and decoded calldata verification before signing. If any safety rule fails, returns STOP and signs nothing.",
    schema: GuardedSwapSchema,
  })
  async safeSwap(wallet: EvmWalletProvider, args: z.infer<typeof GuardedSwapSchema>): Promise<string> {
    try {
      const chainId = String(wallet.getNetwork().chainId ?? "");
      const target = SWAP_SERVICE_BY_CHAIN_ID[chainId];
      if (!target) {
        return `Error: safe_swap supports Base (8453), Ethereum (1), Arbitrum (42161), and Optimism (10); wallet is on chainId ${chainId}.`;
      }
      const c = this.client(wallet);
      const taker = wallet.getAddress();
      const ask = () =>
        c.call<SafeSwapOutcome>(target.service, {
          sell: args.sell,
          buy: args.buy,
          amount: args.amount,
          taker,
          slippage: args.slippageBps,
          minVerdict: args.minVerdict,
          maxTradeUsd: args.maxTradeUsd,
          maxGasPct: args.maxGasPct,
        });

      let res = await ask();
      if (res.decision !== "GO" || !res.quote || !res.transaction) {
        return JSON.stringify({
          decision: "STOP",
          reason: res.reason,
          verdict: res.verdict ?? null,
          signed: false,
        });
      }

      assertSafeBaseSwap(res.quote, args.amount);
      let resetTxHash: string | null = null;
      let approvalTxHash: string | null = null;

      if (res.quote.needsApproval) {
        // Ethereum L1 USDT requires approve(spender, 0) before setting a new non-zero allowance.
        if (res.quote.needsApproval.resetToZeroFirst) {
          const resetData =
            res.quote.needsApproval.resetTransaction?.data ??
            encodeFunctionData({
              abi: erc20Abi,
              functionName: "approve",
              args: [res.quote.needsApproval.spender as `0x${string}`, 0n],
            });
          resetTxHash = await wallet.sendTransaction({
            to: res.quote.needsApproval.token as `0x${string}`,
            data: resetData as `0x${string}`,
          });
          const rr = (await wallet.waitForTransactionReceipt(resetTxHash as `0x${string}`)) as { status?: string };
          if (rr?.status && rr.status !== "success") return `Error: USDT zero-reset approval reverted. Tx: ${resetTxHash}`;
        }

        const approveData =
          res.quote.needsApproval.approveTransaction?.data ??
          encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [res.quote.needsApproval.spender as `0x${string}`, BigInt(res.quote.sell.amountBaseUnits)],
          });
        approvalTxHash = await wallet.sendTransaction({
          to: res.quote.needsApproval.token as `0x${string}`,
          data: approveData as `0x${string}`,
        });
        const ar = (await wallet.waitForTransactionReceipt(approvalTxHash as `0x${string}`)) as { status?: string };
        if (ar?.status && ar.status !== "success") return `Error: approval reverted. Tx: ${approvalTxHash}`;

        // Re-run guarded quote after approval lands on-chain.
        res = await ask();
        if (res.decision !== "GO" || !res.quote || !res.transaction) {
          return JSON.stringify({
            decision: "STOP",
            reason: res.reason,
            approvalTx: approvalTxHash,
            signed: false,
          });
        }
        if (res.quote.needsApproval) return "Error: approval did not register on-chain; swap aborted safely.";
        assertSafeBaseSwap(res.quote, args.amount);
      }

      const hash = await wallet.sendTransaction({
        to: res.transaction.to as `0x${string}`,
        data: res.transaction.data as `0x${string}`,
        value: BigInt(res.transaction.value || "0"),
      });
      const receipt = (await wallet.waitForTransactionReceipt(hash)) as { status?: string };
      if (receipt?.status && receipt.status !== "success") return `Swap reverted on-chain (slippage or state moved). Tx: ${hash}`;
      return JSON.stringify({
        decision: "GO",
        chain: target.label,
        swapped: `${res.quote.sell.amount} ${res.quote.sell.symbol} -> ~${res.quote.buy.amount} ${res.quote.buy.symbol} (min ${res.quote.buy.minAmount})`,
        router: res.quote.router,
        route: res.quote.route,
        fees: res.quote.fees,
        resetApprovalTx: resetTxHash,
        approvalTx: approvalTxHash,
        tx: hash,
        explorer: `${target.explorer}${hash}`,
      });
    } catch (e) {
      return `Error: ${(e as Error).message}`;
    }
  }

  /** Backwards-compatible alias for older prompts binding swap_on_base. */
  @CreateAction({
    name: "swap_on_base",
    description: "Alias for safe_swap on Base mainnet (chainId 8453): checks token safety and executes a guarded swap via 0x or LCX Liberty DEX.",
    schema: GuardedSwapSchema,
  })
  async swapOnBase(wallet: EvmWalletProvider, args: z.infer<typeof GuardedSwapSchema>): Promise<string> {
    return this.safeSwap(wallet, args);
  }

  @CreateAction({
    name: "cross_chain_swap",
    description:
      "Swap across chains through NEAR Intents — NEAR, Base, Ethereum, Solana, Bitcoin and more — e.g. USDC@base -> NEAR, ETH@base -> SOL@sol. Returns a one-time deposit address, and automatically sends the deposit when paying from Base.",
    schema: CrossChainSchema,
  })
  async crossChainSwap(wallet: EvmWalletProvider, args: z.infer<typeof CrossChainSchema>): Promise<string> {
    try {
      const c = this.client(wallet);
      const fromBase = /@base$/i.test(args.from);
      const refundTo = args.refundTo || (fromBase ? wallet.getAddress() : "");
      if (!refundTo) return "Error: refundTo is required when not paying from Base (your address on the origin chain).";
      const q = await c.call<NearSwapQuote>("near-swap", { from: args.from, to: args.to, amount: args.amount, recipient: args.recipient, refundTo });
      const origin = q.deposit.chain === "base" ? baseOriginToken(q.from.assetId) : null;
      const allowed = this.options.allowedRecipients?.map((r) => r.toLowerCase());
      const recipientOk = !allowed || allowed.includes(args.recipient.toLowerCase());
      if (!origin || String(wallet.getNetwork().chainId) !== "8453" || !recipientOk) {
        return JSON.stringify({ sendThis: q.deposit, youGet: `~${q.amountOut} ${q.to.symbol} (min ${q.minAmountOut})`, next: q.next });
      }
      assertSafeDeposit(q, args.amount);
      const amount = BigInt(q.deposit.amountBaseUnits);
      const hash = origin.native
        ? await wallet.sendTransaction({ to: q.deposit.address as `0x${string}`, value: amount })
        : await wallet.sendTransaction({
            to: origin.address,
            data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [q.deposit.address as `0x${string}`, amount] }),
          });
      const dr = (await wallet.waitForTransactionReceipt(hash)) as { status?: string };
      if (dr?.status && dr.status !== "success") return `Error: deposit reverted; nothing was sent. Tx: ${hash}`;
      return JSON.stringify({
        deposited: `${q.deposit.amount} ${q.deposit.asset} on Base -> ${q.deposit.address}`,
        depositTx: `https://basescan.org/tx/${hash}`,
        youGet: `~${q.amountOut} ${q.to.symbol} (min ${q.minAmountOut}) at ${args.recipient}`,
        track: `cross_chain_swap_status with depositAddress ${q.deposit.address}`,
      });
    } catch (e) {
      return `Error: ${(e as Error).message}`;
    }
  }

  @CreateAction({
    name: "cross_chain_swap_status",
    description: "Check status of a cross-chain swap by depositAddress: pending, processing, SUCCESS, REFUNDED, or FAILED.",
    schema: StatusSchema,
  })
  async crossChainSwapStatus(wallet: EvmWalletProvider, args: z.infer<typeof StatusSchema>): Promise<string> {
    try {
      return JSON.stringify(await this.client(wallet).call("near-swap-status", { depositAddress: args.depositAddress }));
    } catch (e) {
      return `Error: ${(e as Error).message}`;
    }
  }

  @CreateAction({
    name: "x402_bazaar_call",
    description:
      "Call any x402 Bazaar service by id (list at https://402.com.tr/api/catalog): stock-safe-swap, b20-safety, wallet & approval audits, Morpho lending health, OFAC screening, and 250+ pay-per-call agent endpoints.",
    schema: CallSchema,
  })
  async bazaarCall(wallet: EvmWalletProvider, args: z.infer<typeof CallSchema>): Promise<string> {
    try {
      return JSON.stringify(await this.client(wallet).call(args.service, args.params));
    } catch (e) {
      return `Error: ${(e as Error).message}`;
    }
  }

  supportsNetwork = (_network: Network): boolean => true;
}

export const x402BazaarActionProvider = (options?: X402BazaarOptions) => new X402BazaarActionProvider(options);
