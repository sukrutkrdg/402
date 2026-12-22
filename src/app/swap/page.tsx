import SwapTabs from "./SwapTabs";
import AgentConsole from "./AgentConsole";
import { Bot, Globe2, LineChart, Route, ShieldCheck, Timer, Wallet } from "lucide-react";
import { pageMetadata } from "@/lib/page-metadata";

export const metadata = pageMetadata({
  path: "/swap",
  title: "Swap — x402 Bazaar",
  description:
    "Swap on Base, Arbitrum, Ethereum and 10 more EVM chains at the best DEX price with the route shown before you sign, buy or sell Coinbase tokenized stocks checked first (non-US only), or swap across NEAR, Base, Ethereum, Solana, Bitcoin and more through NEAR Intents. Funds never pass through us.",
});

const POINTS = [
  { icon: Route, title: "Best route on Base", text: "Every quote is split across Base DEXes for the most output at your size. You see the route and every fee before you sign." },
  { icon: ShieldCheck, title: "Honeypots refused", text: "Pick a chain: its majors swap directly, and a pasted token address gets a token verdict first. AVOID or UNKNOWN is refused before a quote." },
  { icon: Wallet, title: "Your wallet, your keys", text: "Funds never pass through us. You approve the exact amount and sign the swap yourself." },
  { icon: LineChart, title: "Tokenized stocks & ETFs, checked", text: "Buy or sell Coinbase stocks and iShares ETFs (NVDA, IVV, IQQ…) on Base: the stock, its price against Chainlink and the transaction are checked before you sign. Non-US only." },
  { icon: Globe2, title: "Across chains too", text: "Base, Solana, Bitcoin, NEAR, Tron, TON and the major EVM chains through NEAR Intents, usually within a minute. Price shown before you send." },
];

export default function SwapPage() {
  return (
    <div className="flex flex-col gap-10">
      <section className="swap-hero">
        <div className="swap-hero-copy">
          <div className="section-eyebrow">Swap</div>
          <h1 className="swap-v-base">
            Swap on Base.
            <br />
            <span className="swap-hero-accent">Every fee shown before you sign.</span>
          </h1>
          <h1 className="swap-v-stocks">
            Stocks on Base.
            <br />
            <span className="swap-hero-accent">Checked before you sign.</span>
          </h1>
          <h1 className="swap-v-cross">
            Across chains.
            <br />
            <span className="swap-hero-accent">One address, about a minute.</span>
          </h1>
          <p className="swap-v-base">The best route across Base DEXes, priced live as you type. The same engine agents call over x402, here in your own wallet. Also on Arbitrum, Ethereum, Optimism, BNB Chain, Polygon, Avalanche and more: pick the chain above the card.</p>
          <p className="swap-v-stocks">Buy or sell Coinbase tokenized stocks and iShares ETFs on Base. The stock, its price against Chainlink and the transaction are checked before you sign. Non-US persons only.</p>
          <p className="swap-v-cross">Move value between Base, Ethereum, Arbitrum, Optimism, BNB Chain, Polygon, Avalanche, Solana, Bitcoin, NEAR, Tron and TON. See the price as you type, then send to a one-time address from any wallet, or straight from a connected one. Refunded automatically if it cannot complete.</p>
          <p className="swap-routing swap-v-base">
            Routing by 0x +{" "}
            <a href="https://dex.lcx.com" target="_blank" rel="noopener noreferrer">LCX Liberty DEX</a>
          </p>
          <p className="swap-routing swap-v-cross">Routing by NEAR Intents: market makers compete for each swap</p>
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

      <section className="agent-run">
        <div className="agent-run-copy">
          <div className="page-section-title"><Bot size={17} aria-hidden="true" /> An agent swaps, checked first</div>
          <p className="text-sm leading-relaxed text-gray-300">
            A real run on Base: an AI agent asks <code className="codechip">safe-swap</code> to buy a honeypot and gets STOP, with
            nothing to sign. Then it swaps 1 USDC for ETH: the verdict, its rules and eight transaction checks pass, it approves
            exactly 1 USDC and signs with its own wallet.
          </p>
          <p className="text-xs leading-relaxed text-gray-400">
            Routed to the better of 0x and LCX Liberty DEX. One x402 call, $0.04. <code className="codechip">npm i x402-bazaar-agentkit</code>
          </p>
        </div>
        <AgentConsole />
      </section>

      <section className="grid gap-4 md:grid-cols-2">
        <div className="page-panel flex flex-col gap-2">
          <div className="page-section-title"><Bot size={17} aria-hidden="true" /> For agents</div>
          <p className="text-xs leading-relaxed text-gray-300">
            One call checks, then swaps: <code className="codechip">GET /api/x402/safe-swap</code> runs the token verdict and your
            policy, then returns a guarded, ready-to-sign Base transaction or a STOP with the reason. Owners can bind trading rules to
            an agent&apos;s fleet token. Coinbase tokenized stocks: <code className="codechip">stock-safe-swap</code> (non-US only). Also <code className="codechip">base-swap</code> and <code className="codechip">near-swap</code> (cross-chain).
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
