import SwapTabs from "./SwapTabs";
import { Repeat2, Timer } from "lucide-react";
import { pageMetadata } from "@/lib/page-metadata";
import { PageHero } from "@/components/ui/PageHero";

export const metadata = pageMetadata({
  path: "/swap",
  title: "Swap — x402 Bazaar",
  description:
    "Swap across NEAR, Base, Ethereum, Solana, Bitcoin and more through NEAR Intents, or on Base at the best DEX price with the route shown before you sign. Funds never pass through us.",
});

export default function SwapPage() {
  return (
    <div className="flex flex-col">
      <PageHero
        icon={Repeat2}
        eyebrow="Swap"
        title="Swap — across chains or on Base"
        description="Across chains — NEAR, Base, Ethereum, Solana, Bitcoin and more — through NEAR Intents: get a one-time deposit address, send from your own wallet, and the output arrives at your address, usually within a minute. On Base, connect a wallet and swap at the best price across Base DEXes, with the route shown before you sign. Funds never pass through us. Buying an unknown token runs our safety check first."
      />
      <SwapTabs />

      <section className="page-panel flex flex-col gap-2">
        <div className="page-section-title"><Timer size={17} aria-hidden="true" /> Conditional swaps on Base <span className="badge">Cobalt</span></div>
        <p className="text-xs leading-relaxed text-gray-300">
          A good-till-block or conditional order with no limit-order contract and nobody holding the trade. Base keeps
          your signed transaction dormant until every condition holds — a deadline block, an earliest block, a
          balance floor, or a caller-supplied storage predicate for a price — then includes it. We never hold funds or
          keys: you sign and submit to Base&apos;s sequencer.
        </p>
      </section>

      <p className="text-xs text-gray-500">
        Agents: the same swap is <code className="codechip">GET /api/x402/near-swap</code> (cross-chain),{" "}
        <code className="codechip">GET /api/x402/base-swap</code> (on Base, ready-to-sign transaction), and{" "}
        <code className="codechip">GET /api/x402/base-swap-validity</code> (conditional — a Cobalt validity transaction).
      </p>
    </div>
  );
}
