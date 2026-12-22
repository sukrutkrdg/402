import Link from "next/link";
import { ArrowRight, BadgeCheck, Blocks, FileCheck2, KeyRound, ShieldAlert, WalletCards } from "lucide-react";
import ServiceCatalog from "@/components/ServiceCatalog";
import { AgentFlow } from "@/components/ui/AgentFlow";
import { Button } from "@/components/ui/Button";
import { LazyNetworkPulse } from "@/components/LazyNetworkPulse";
import { Section } from "@/components/ui/Section";
import { getPublicServiceSummaries } from "@/lib/public-services";
import { pageMetadata } from "@/lib/page-metadata";

export const metadata = pageMetadata({
  path: "/",
  title: "x402 Bazaar — Pay-per-call API marketplace for agents on Base, Solana & 14 more chains",
  description:
    "A pay-per-call API marketplace for agents on Base, Arbitrum, Ethereum, Optimism, BNB Chain, Polygon, Avalanche, Linea, Unichain, Sonic, Scroll, Berachain, World Chain, Robinhood, NEAR and Solana, powered by x402 and Base Builder Codes. Check SPL tokens on Solana and ERC-20s on Base; every payment settles in USDC, attributed onchain via ERC-8021.",
});

function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
}

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[]; category?: string | string[] }>;
}) {
  const params = await searchParams;
  const services = getPublicServiceSummaries();
  const b20Count = services.filter((service) => service.category === "B20").length;

  return (
    <div className="home-page">
      <section className="home-hero">
        <div className="home-hero-copy">
          <div className="section-eyebrow">Verifiable agent commerce</div>
          <h1>Every call.<br />One <span>price.</span><br />Proof onchain.</h1>
          <p className="home-lead">
            Pay-per-call APIs for AI agents. Token safety, market intelligence and machine-readable
            data, settled in USDC through x402.
          </p>
          <div className="home-hero-actions">
            <Button href="/app">Check a token <ArrowRight size={15} aria-hidden="true" /></Button>
            <Button href="/agents" variant="secondary">Integrate <ArrowRight size={15} aria-hidden="true" /></Button>
          </div>
          <div className="home-micro">
            <span>No account</span>
            <span>No API key</span>
            <span>USDC settlement</span>
          </div>
        </div>
        <div className="home-hero-pulse">
          <LazyNetworkPulse />
        </div>
      </section>

      <div className="home-trust" aria-label="Protocol properties">
        <span><BadgeCheck size={14} aria-hidden="true" /> x402 v2</span>
        <span><Blocks size={14} aria-hidden="true" /> Builder Codes</span>
        <span><FileCheck2 size={14} aria-hidden="true" /> Signed responses</span>
        <span><KeyRound size={14} aria-hidden="true" /> MCP ready</span>
      </div>

      <Section
        id="ledger"
        eyebrow="01 / Call ledger"
        title="One request. A verifiable receipt."
        description="The agent requests a resource, receives the exact price, signs the authorization and retries with proof."
      >
        <AgentFlow />
      </Section>

      <Section
        id="guardrails"
        eyebrow="02 / Guardrails"
        title="Safety before the signature."
        description="Two focused entry points for the risks that matter before funds move."
      >
        <div className="highlight-grid">
          <article className="highlight-card">
            <span className="highlight-icon"><ShieldAlert size={20} aria-hidden="true" /></span>
            <h3>B20 protection, built in.</h3>
            <p>Inspect protocol-level freeze, seize, pause and mint powers before an agent touches a Base-native token.</p>
            <Link href="/services?category=B20">
              Explore {b20Count} B20 services <ArrowRight size={14} aria-hidden="true" />
            </Link>
          </article>
          <article className="highlight-card">
            <span className="highlight-icon"><WalletCards size={20} aria-hidden="true" /></span>
            <h3>Revoke risky approvals.</h3>
            <p>Find dangerous token approvals and revoke them from a smart wallet with sponsored gas.</p>
            <Link href="/app?mode=wallet">
              Open wallet guard <ArrowRight size={14} aria-hidden="true" />
            </Link>
          </article>
        </div>
      </Section>

      <Section
        id="featured"
        eyebrow="03 / Catalog"
        title="Start with the signal."
        description={`Featured services first. Search all ${services.length} APIs, or open the complete catalog for filters and pagination.`}
      >
        <ServiceCatalog
          mode="home"
          services={services}
          initialQuery={first(params.q)}
          initialCategory={first(params.category) || "all"}
        />
      </Section>

      <section className="home-cta">
        <div>
          <div className="section-eyebrow">Start small</div>
          <h2>Give your agent a trust layer.</h2>
          <p>One token check. No signup, no API key, no subscription.</p>
        </div>
        <Button href="/app">Check a token <ArrowRight size={15} aria-hidden="true" /></Button>
      </section>
    </div>
  );
}