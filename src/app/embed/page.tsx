import type { Metadata } from "next";
import { Boxes, Code2, ShieldCheck } from "lucide-react";
import { CodeBlock } from "@/components/ui/CodeBlock";
import { PageHero } from "@/components/ui/PageHero";
import { pageMetadata } from "@/lib/page-metadata";

export const metadata: Metadata = {
  ...pageMetadata({
    path: "/embed",
    title: "Embed token-verdict — x402 Bazaar",
    description:
      "Drop a live SAFE/CAUTION/AVOID token-safety badge into your trading bot, wallet or launchpad in one line. Or install the token-verdict tool in AgentKit, LangChain, CrewAI, ElizaOS, or via MCP/REST.",
  }),
};

const DEGEN = "0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed";

function Code({ children, label = "html" }: { children: string; label?: string }) {
  return <CodeBlock code={children} label={label} />;
}

export default function EmbedPage() {
  return (
    <article className="mx-auto flex max-w-3xl flex-col">
      <PageHero
        icon={Code2}
        eyebrow="For platforms"
        title="Put a safety check in front of every buy"
        description={
          <>
            Give your users a one-glance <strong>SAFE / CAUTION / AVOID</strong> verdict for any Base token —
            so nobody apes into a honeypot. Zero-friction to embed, free to trial, $0.03/call at volume,
            every call attributed onchain.
          </>
        }
      />

      <section className="page-section flex flex-col gap-3">
        <h2 className="page-section-title"><ShieldCheck size={17} aria-hidden="true" /> The live badge (one line)</h2>
        <p className="page-muted">
          Drop this next to any token address. It renders the live verdict and refreshes itself — no API
          key, no backend:
        </p>
        <Code>{`<img src="https://402.com.tr/embed/badge?address=TOKEN_ADDRESS" alt="token-verdict">`}</Code>
        <div className="page-panel page-panel-muted flex items-center gap-3">
          <span className="page-small page-muted">Live preview:</span>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`/embed/badge?address=${DEGEN}`} alt="token-verdict badge preview" height={22} />
        </div>
        <p className="page-muted">Make it clickable through to the full report:</p>
        <Code>{`<a href="https://402.com.tr/app?token=TOKEN_ADDRESS" target="_blank" rel="noreferrer">
  <img src="https://402.com.tr/embed/badge?address=TOKEN_ADDRESS" alt="token-verdict">
</a>`}</Code>
      </section>

      <section className="page-section flex flex-col gap-3">
        <h2 className="page-section-title"><Boxes size={17} aria-hidden="true" /> In your agent / framework</h2>
        <p className="page-muted">token-verdict ships as a drop-in tool for every major agent framework:</p>
        <ul className="page-muted list-disc space-y-2 pl-5">
          <li><strong className="text-[color:var(--text)]">Coinbase AgentKit</strong> — <code className="codechip">npm i x402-bazaar-agentkit</code></li>
          <li><strong className="text-[color:var(--text)]">LangChain</strong> — <code className="codechip">pip install langchain-x402bazaar</code></li>
          <li><strong className="text-[color:var(--text)]">CrewAI</strong> — <code className="codechip">pip install crewai-x402bazaar</code></li>
          <li><strong className="text-[color:var(--text)]">ElizaOS</strong> — <code className="codechip">npm i plugin-x402-bazaar</code></li>
          <li><strong className="text-[color:var(--text)]">MetaMask Agent Wallet</strong> — <code className="codechip">mm plugins install mm-plugin-x402-bazaar</code> (beta, verdict only)</li>
          <li><strong className="text-[color:var(--text)]">MCP</strong> — <code className="codechip">npx x402-bazaar-mcp</code></li>
        </ul>
      </section>

      <section className="page-section flex flex-col gap-3">
        <h2 className="page-section-title"><Code2 size={17} aria-hidden="true" /> Plain REST</h2>
        <p className="page-muted">
          One GET. Add <code className="codechip">&amp;free=1</code> for a free daily call while you trial;
          drop it and pay $0.03 in USDC over x402 at volume.
        </p>
        <Code label="bash">{`curl "https://402.com.tr/api/x402/token-verdict?address=${DEGEN}&free=1"
# → { "verdict": "CAUTION", "confidence": "high", "headline": "...",
#     "reasons": [...], "recommendedMaxSizeUsd": 4074, "cardUrl": "..." }`}</Code>
      </section>

      <section className="page-panel page-panel-muted">
        <p className="page-muted">
          Integrating a bot, wallet or launchpad? We&apos;ll wire a proof-of-concept on your pairs. Reach out:{" "}
          <a className="page-link" href="mailto:sukrutkrdg@gmail.com">sukrutkrdg@gmail.com</a>
          {" · "}
          <a className="page-link" href="https://x.com/sukrutkrdg" target="_blank" rel="noreferrer">@sukrutkrdg</a>
          .
        </p>
      </section>
    </article>
  );
}