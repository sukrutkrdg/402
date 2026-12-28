import { Ticket } from "lucide-react";
import { getConfig } from "@/lib/config";
import { CREDIT_TIERS } from "@/lib/credits";
import { ethCreditsOn, MIN_CONFIRMATIONS, MIN_USD } from "@/lib/eth-credits";
import { pageMetadata } from "@/lib/page-metadata";
import { PageHero } from "@/components/ui/PageHero";
import { EthProviders } from "./EthProviders";
import EthCreditsClient from "./EthCreditsClient";

export const metadata = pageMetadata({
  path: "/credits/ethereum",
  title: "Buy credits with Ethereum USDC or USDT — x402 Bazaar",
  description:
    "Pay once with a plain USDC or USDT transfer on Ethereum mainnet, claim a prepaid x-credit-token, and call every API with no per-call gas or signature.",
});

export const dynamic = "force-dynamic";

const ETH_USDC_CHECKSUM = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const ETH_USDT_CHECKSUM = "0xdAC17F958D2ee523a2206206994597C13D831ec7";

export default function EthCreditsPage() {
  const enabled = ethCreditsOn();
  const cfg = getConfig();
  const tiers = Object.entries(CREDIT_TIERS)
    .map(([tier, v]) => ({ tier, ...v }))
    .filter((t) => t.usd >= MIN_USD);

  return (
    <div className="flex flex-col">
      <PageHero
        icon={Ticket}
        eyebrow="Ethereum mainnet → Prepaid credits"
        title="One USDC or USDT transfer on Ethereum. No per-call gas."
        description={
          <>
            Per-call x402 on Ethereum L1 costs more in gas than a $0.03–$0.04 API call. Send a single plain ERC-20{" "}
            <strong className="text-gray-200">USDC or USDT</strong> transfer (min ${MIN_USD}) on Ethereum mainnet, claim an{" "}
            <code className="codechip">x-credit-token</code> once, and spend it across every paid endpoint including{" "}
            <code className="codechip">safe-swap</code> and <code className="codechip">eth-safe-swap</code> with zero gas and zero per-call signatures.
          </>
        }
      />

      {!enabled || !cfg.payTo ? (
        <section className="page-panel text-sm text-gray-300">
          Ethereum USDC credit claims are not enabled on this deployment. You can still buy credits on Base at{" "}
          <a className="page-link" href="/credits">
            /credits
          </a>
          .
        </section>
      ) : (
        <EthProviders>
          <EthCreditsClient
            payTo={cfg.payTo}
            usdcAddress={ETH_USDC_CHECKSUM}
            usdtAddress={ETH_USDT_CHECKSUM}
            minUsd={MIN_USD}
            minConfirmations={MIN_CONFIRMATIONS}
            tiers={tiers}
          />
        </EthProviders>
      )}
    </div>
  );
}
