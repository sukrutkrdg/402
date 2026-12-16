import SwapTabs from "./SwapTabs";
import { Bot, Globe2, Route, ShieldCheck, Timer, Wallet } from "lucide-react";
import { pageMetadata } from "@/lib/page-metadata";

export const metadata = pageMetadata({
  path: "/swap",
  title: "Swap — x402 Bazaar",
  description:
    "Swap on Base at the best DEX price with the route shown before you sign, or across NEAR, Base, Ethereum, Solana, Bitcoin and more through NEAR Intents. Funds never pass through us.",
});

const POINTS = [
  { icon: Route, title: "Best route on Base", text: "Every quote is split across Base DEXes for the most output at your size. You see the route and every fee before you sign." },
  { icon: ShieldCheck, title: "Honeypots refused", text: "Here you trade Base majors. Through the API any other token is checked first, and one that cannot be sold again is refused before a quote." },
  { icon: Wallet, title: "Your wallet, your keys", text: "Funds never pass through us. You approve the exact amount and sign the swap yourself." },
  { icon: Globe2, title: "Across chains too", text: "NEAR, Ethereum, Solana, Bitcoin and more through NEAR Intents, usually within a minute." },
];

export default function SwapPage() {
  return (
    <div className="flex flex-col gap-10">
      <section className="swap-hero">
        <div className="swap-hero-copy">
          <div className="section-eyebrow">Swap</div>
          <h1>
            Swap on Base.
            <br />
            <span className="swap-hero-accent">Every fee shown before you sign.</span>
          </h1>
          <p>The best route across Base DEXes, priced live as you type. The same engine agents call over x402, here in your own wallet.</p>
          <ul className="swap-points">
            {POINTS.map(({ icon: Icon, title, text }) => (
              <li key={title}>
                <span className="swap-point-icon"><Icon size={16} aria-hidden="true" /></span>
                <span>
                  <strong>{title}</strong>
                  <small>{text}</small>
                </span>
              </li>
            ))}
          </ul>
        </div>
        <div className="swap-hero-card">
          <SwapTabs />
        </div>
      </section>

      <section className="grid gap-4 md:grid-cols-2">
        <div className="page-panel flex flex-col gap-2">
          <div className="page-section-title"><Bot size={17} aria-hidden="true" /> For agents</div>
          <p className="text-xs leading-relaxed text-gray-300">
            One call checks, then swaps: <code className="codechip">GET /api/x402/safe-swap</code> runs the token verdict and your
            policy, then returns a guarded, ready-to-sign Base transaction or a STOP with the reason. Owners can bind trading rules to
            an agent&apos;s fleet token. Also <code className="codechip">base-swap</code> and <code className="codechip">near-swap</code> (cross-chain).
          </p>
        </div>
        <div className="page-panel flex flex-col gap-2">
          <div className="page-section-title"><Timer size={17} aria-hidden="true" /> Conditional swaps <span className="badge">Cobalt</span></div>
          <p className="text-xs leading-relaxed text-gray-300">
            A good-till-block or conditional order with no limit-order contract: Base keeps your signed transaction dormant until every
            condition holds, then includes it. <code className="codechip">GET /api/x402/base-swap-validity</code>
          </p>
        </div>
      </section>
    </div>
  );
}
