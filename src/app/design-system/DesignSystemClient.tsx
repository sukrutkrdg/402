"use client";

import dynamic from "next/dynamic";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { CodeBlock } from "@/components/ui/CodeBlock";
import { Container } from "@/components/ui/Container";
import { Input } from "@/components/ui/Input";
import { Section } from "@/components/ui/Section";
import { Stat } from "@/components/ui/Stat";
import { Tabs } from "@/components/ui/Tabs";
import { AgentFlow } from "@/components/ui/AgentFlow";
import { VerdictBadge, VerdictResult } from "@/components/ui/VerdictBadge";

const NetworkPulse = dynamic(() => import("@/components/ui/NetworkPulse").then((m) => m.NetworkPulse), {
  ssr: false,
  loading: () => <div className="pulse-card" style={{ minHeight: 360 }} aria-label="Loading network pulse" />,
});

const snippets = {
  curl: `curl https://402.com.tr/api/x402/token-verdict?address=0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed`,
  mcp: `npx x402-bazaar-mcp`,
  typescript: `const res = await fetch("https://402.com.tr/api/x402/token-verdict?address=0x...");
const verdict = await res.json();`,
};

export function DesignSystemClient() {
  return (
    <div className="design-system">
      <Section eyebrow="Foundation / A" title="Built for machine decisions." description="A compact set of tokens and components for agent-facing APIs, from the first request to a settlement receipt. No payment or settlement behavior is exercised here.">
        <div className="design-grid">
          <Card>
            <div className="label">Color tokens</div>
            <div className="design-swatches">
              {[
                ["accent", "var(--accent)"],
                ["success", "var(--success)"],
                ["warning", "var(--warning)"],
                ["danger", "var(--danger)"],
                ["unknown", "var(--unknown)"],
                ["surface", "var(--surface-strong)"],
              ].map(([name, value]) => (
                <div className="swatch" key={name}>
                  <div className="swatch-color" style={{ background: value }} />
                  <div className="swatch-label">{name}</div>
                </div>
              ))}
            </div>
          </Card>

          <Card>
            <div className="label">Typography</div>
            <h1 style={{ margin: ".7rem 0", fontSize: "clamp(2.4rem, 6vw, 4rem)" }}>Machine trust, metered.</h1>
            <p style={{ margin: 0, color: "var(--muted)" }}>Geist Sans for interface copy. Geist Mono for prices, hashes, verdicts and protocol labels.</p>
            <p style={{ marginBottom: 0, fontFamily: "var(--font-geist-mono)", fontSize: ".75rem" }}>0x4ed4E862…f36d · 0.03 USDC · x402 v2</p>
          </Card>

          <Card>
            <div className="label">Buttons and badges</div>
            <div className="design-row" style={{ marginTop: ".8rem" }}>
              <Button>Primary action</Button>
              <Button variant="secondary">Secondary</Button>
              <Button variant="ghost">Ghost</Button>
            </div>
            <div className="design-row" style={{ marginTop: ".8rem" }}>
              <Badge>Neutral</Badge>
              <Badge tone="info">x402 v2</Badge>
              <Badge tone="success">Base</Badge>
              <Badge tone="warning">Demo</Badge>
              <Badge tone="danger">Stop</Badge>
            </div>
          </Card>

          <div className="design-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))" }}>
            <Stat label="Catalog" value="250" hint="Public service definitions" />
            <Stat label="Settlement" value="USDC" hint="Base / Solana" />
            <Stat label="Protocol" value="v2" hint="x402" />
          </div>

          <Card>
            <div className="label">Input</div>
            <div style={{ marginTop: ".8rem", maxWidth: 480 }}>
              <Input id="ds-token" label="Base token address" placeholder="0x…" hint="Used by agents before a trade or transfer." />
            </div>
          </Card>

          <Tabs
            label="Integration examples"
            tabs={[
              { id: "curl", label: "curl", content: <CodeBlock code={snippets.curl} /> },
              { id: "mcp", label: "MCP", content: <CodeBlock code={snippets.mcp} /> },
              { id: "ts", label: "TypeScript", content: <CodeBlock code={snippets.typescript} label="client.ts" /> },
            ]}
          />
        </div>
      </Section>

      <Section eyebrow="Decision surface" title="Verdicts keep their real value." description="The badge uses the API's structured field; the color comes from verdict-status.ts. An unmatched or degraded response is never rendered as safe.">
        <div className="design-grid">
          <div className="design-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(250px, 1fr))" }}>
            <VerdictResult data={{ verdict: "SAFE" }} />
            <VerdictResult data={{ verdict: "CAUTION" }} />
            <VerdictResult data={{ verdict: "AVOID" }} />
            <VerdictResult data={{ decision: "STOP" }} title="pre-trade-gate" />
            <VerdictResult data={{ verdict: "UNKNOWN" }} />
          </div>
          <div className="design-row">
            <VerdictBadge data={{ verdict: "SAFE" }} />
            <VerdictBadge data={{ decision: "HOLD" }} />
            <VerdictBadge data={{ gate: "STOP" }} />
            <VerdictBadge data={{ verdict: "UNKNOWN" }} />
            <VerdictBadge data={{ canSell: false }} />
          </div>
        </div>
      </Section>

      <Section eyebrow="Flow" title="A call an agent can verify." description="The price is the token-verdict catalog's real 0.03 USDC. The sequence describes x402 v2 with EIP-3009 authorization.">
        <AgentFlow />
      </Section>

      <Section eyebrow="Signature" title="Network pulse." description="An illustrative network, not live data. The animation stops when reduced motion is requested.">
        <div style={{ maxWidth: 560 }}>
          <NetworkPulse />
        </div>
      </Section>
    </div>
  );
}