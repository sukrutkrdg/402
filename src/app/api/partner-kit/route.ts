/**
 * Machine-readable B2B Wallet & Agent-Platform Integration Kit (/api/partner-kit).
 *
 * Built for wallet teams (e.g. LCX Liberty Wallet), agent launchpads and bot
 * platforms embedding x402 Bazaar as their default pre-signature guard and
 * spend/trade firewall.
 */

import { NextResponse } from "next/server";
import { mppOn, tempoFunding } from "@/lib/mpp-info";
import { getConfig, getSiteUrl } from "@/lib/config";
import { CREDIT_TIERS } from "@/lib/credits";
import { EVM_CHAINS } from "@/lib/evm-chains";
import { ETH_PRIVATE_BROADCAST_RPCS } from "@/lib/safe-swap";

export const dynamic = "force-dynamic";

export function GET() {
  const site = getSiteUrl();
  const cfg = getConfig();
  const swapChains = [
    { chain: "Base", chainId: 8453, verdict: `${site}/api/x402/token-verdict`, safeSwap: `${site}/api/x402/safe-swap`, routers: ["0x AllowanceHolder", "LCX Liberty DEX"] },
    { chain: "Arbitrum", chainId: 42161, verdict: `${site}/api/x402/arb-token-verdict`, safeSwap: `${site}/api/x402/arb-safe-swap`, routers: ["0x AllowanceHolder", "LCX Liberty DEX"] },
    ...EVM_CHAINS.filter((c) => c.listed).map((c) => ({
      chain: c.name,
      chainId: c.id,
      verdict: `${site}/api/x402/${c.prefix}-token-verdict`,
      safeSwap: `${site}/api/x402/${c.prefix}-safe-swap`,
      routers: c.lcx ? ["0x AllowanceHolder", "LCX Liberty DEX"] : ["0x AllowanceHolder"],
    })),
    { chain: "Solana", chainId: null, verdict: `${site}/api/x402/sol-token-verdict`, safeSwap: `${site}/api/x402/sol-safe-swap`, routers: ["Jupiter"] },
  ];

  return NextResponse.json(
    {
      product: "x402 Bazaar — Wallet Guard & Agent Trade Firewall",
      contact: "contact@402.com.tr",
      docs: `${site}/partners`,
      pillars: {
        preSignWalletGuard: {
          summary:
            "Embed one HTTP check right before the wallet prompts an agent or user to sign. Non-custodial: funds never touch our contracts; GO returns a decoded, router-verified unsigned transaction and Ed25519 receipt; STOP names the exact failed rule with nothing to sign.",
          checkOnlyPrice: "$0.03",
          guardedSwapPrice: "$0.04",
          tokenizedStocksPrice: "$0.05",
          ethereumMainnetProtections: [
            "Automatic approve(spender, 0) reset calldata when selling Ethereum L1 USDT with an existing non-zero allowance.",
            `Private-mempool broadcast recommendation (${ETH_PRIVATE_BROADCAST_RPCS.join(", ")}) + public-mempool slippage warning above 50 bps.`,
            "Optional maxGasPct rule so L1 gas cannot silently exceed a set % of the trade value.",
          ],
          chains: swapChains,
        },
        agentSpendAndTradeFirewall: {
          summary:
            "Fund one parent credit balance once, then mint per-agent child tokens via /api/credits/fleet with atomic UTC dailyCapUsd, hourlyCapUsd, perCallMaxUsd, service allowlists, instant pause/revoke, and an immutable swapPolicy (minVerdict, maxTradeUsd, maxSlippageBps, maxGasPct, allowTokens) that the agent cannot loosen.",
          manageEndpoint: `${site}/api/credits/fleet`,
          webUi: `${site}/fleet`,
        },
        commercialModels: {
          prepaidCreditLoops: {
            summary:
              "Pay once on Base (x402), Ethereum mainnet (plain USDC or USDT transfer → POST /api/credits/ethereum, with signature-free pre-orders at POST /api/credits/ethereum/order for restricted AI wallets), or NEAR, and draw down with zero per-call gas or signature. Unused paid principal can be refunded back to the paying wallet via GET/POST /api/credits/refund.",
            tiers: CREDIT_TIERS,
            ethereumClaim: `${site}/api/credits/ethereum`,
            ethereumNoSignatureOrder: `${site}/api/credits/ethereum/order`,
            unusedPrincipalRefund: `${site}/api/credits/refund`,
            basePurchase: `${site}/api/x402/buy-credits`,
          },
          ...(mppOn() ? { payPerCallOnTempo: tempoFunding(site) } : {}),
          swapIntegratorFeeShare: {
            summary:
              "For embedded wallet partners, swaps routed through 0x or LCX Liberty DEX support an on-chain integrator fee (bps) settled inside the swap transaction itself — aligning revenue with protected swap volume rather than API call counts.",
            contact: "contact@402.com.tr",
          },
        },
      },
      verification: {
        x402Manifest: `${site}/.well-known/x402`,
        erc8004Registration: `${site}/.well-known/agent-registration.json`,
        ed25519SigningKey: `${site}/.well-known/402-signing-key.json`,
        payToEvm: cfg.payTo || null,
      },
    },
    { headers: { "cache-control": "public, max-age=300", "access-control-allow-origin": "*" } },
  );
}
