"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowRight, Code2, LoaderCircle, Search, Target } from "lucide-react";
import { PageHero } from "@/components/ui/PageHero";

interface MatchResult {
  serviceId: string;
  name: string;
  description: string;
  priceUsdc: number;
  priceCents: number;
  confidenceScore: number;
  matchReason: string;
  endpointUrl: string;
  categoryTags: string[];
  sampleRequest: {
    method: string;
    url: string;
  };
}

interface ResolveResponse {
  status: string;
  query: string;
  resolved: boolean;
  bestMatch: MatchResult | null;
  alternatives: MatchResult[];
  directExecutionSnippet: {
    curl: string;
    typescript: string;
  } | null;
  autonomousDiscoveryNote: string;
}

const PRESET_QUERIES = [
  "detect honeypot & rug pull on new token",
  "polymarket live election odds & probability",
  "dex spread arbitrage between Aerodrome and Uniswap",
  "cross-chain bridge swap from NEAR to Base",
  "scrape webpage url to clean text",
  "check if wallet address is poisoned or sanctioned",
];

export default function ScoutPage() {
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<ResolveResponse | null>(null);

  const handleSearch = async (searchQuery: string) => {
    const q = searchQuery.trim();
    if (!q) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/discovery/resolve?q=${encodeURIComponent(q)}`);
      const data = await res.json();
      setResult(data);
    } catch (err) {
      console.error("Resolve error:", err);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-8 py-2">
      <PageHero
        icon={Search}
        eyebrow="Autonomous agent service scout"
        title="Find the right endpoint for any agent intent"
        description="Forensic security audits, predictive odds, cross-chain bridges or niche data feeds — the semantic resolver matches the exact endpoint with a zero-gas EIP-3009 settlement payload."
      />

      <section className="page-panel flex flex-col gap-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSearch(query);
          }}
          className="flex flex-col gap-3 sm:flex-row"
        >
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Describe your agent's need in natural language (e.g. check if token is a rug, get polymarket odds...)"
            className="page-input flex-1"
            aria-label="Describe the service your agent needs"
          />
          <button type="submit" disabled={loading || !query.trim()} className="btn btn-primary">
            {loading ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> : <Target size={15} aria-hidden="true" />}
            {loading ? "Resolving intent…" : "Resolve & buy"}
          </button>
        </form>

        <div className="flex flex-wrap items-center gap-2">
          <span className="page-small page-muted">Quick prompts:</span>
          {PRESET_QUERIES.map((preset) => (
            <button
              key={preset}
              onClick={() => {
                setQuery(preset);
                handleSearch(preset);
              }}
              className="btn btn-ghost btn-sm text-left"
            >
              {preset}
            </button>
          ))}
        </div>
      </section>

      {result && (
        <div className="flex flex-col gap-6">
          {result.bestMatch ? (
            <section className="page-panel flex flex-col gap-5">
              <div className="flex flex-col justify-between gap-4 border-b border-[color:var(--line)] pb-4 sm:flex-row sm:items-center">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="badge badge-info">{result.bestMatch.confidenceScore}% confidence match</span>
                    <span className="page-small page-muted font-mono">ID: {result.bestMatch.serviceId}</span>
                  </div>
                  <h2 className="mt-2 text-2xl font-bold tracking-tight">{result.bestMatch.name}</h2>
                  <p className="page-small page-muted mt-1">{result.bestMatch.matchReason}</p>
                </div>
                <div className="text-left sm:text-right">
                  <span className="page-small page-muted">Per-call price</span>
                  <p className="font-mono text-2xl font-bold text-[color:var(--success)]">${result.bestMatch.priceUsdc.toFixed(2)} USDC</p>
                  <span className="page-small page-muted">({result.bestMatch.priceCents}¢ / call via EIP-3009)</span>
                </div>
              </div>

              <p className="page-small">{result.bestMatch.description}</p>

              {result.directExecutionSnippet && (
                <div className="flex flex-col gap-2">
                  <span className="page-small page-muted">Autonomous one-line execution snippet:</span>
                  <div className="page-code">
                    <span className="text-[color:var(--warning)]"># 1. cURL (Direct HTTP 402):</span>
                    <code>{result.directExecutionSnippet.curl}</code>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[color:var(--line)] pt-4">
                <div className="flex flex-wrap gap-1.5">
                  {result.bestMatch.categoryTags.map((tag) => (
                    <span key={tag} className="badge">#{tag}</span>
                  ))}
                </div>
                <a
                  href={`${result.bestMatch.endpointUrl}?free=1`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-primary btn-sm"
                >
                  Test free trial call <ArrowRight size={13} aria-hidden="true" />
                </a>
              </div>
            </section>
          ) : (
            <section className="page-panel flex flex-col items-center gap-3 text-center">
              <Search size={24} aria-hidden="true" />
              <h2 className="page-section-title">No direct match</h2>
              <p className="page-small page-muted max-w-lg">{result.autonomousDiscoveryNote}</p>
            </section>
          )}

          {result.alternatives.length > 0 && (
            <section className="flex flex-col gap-3">
              <h3 className="page-section-title"><Code2 size={16} aria-hidden="true" /> Related alternative feeds</h3>
              <div className="page-grid page-grid-2">
                {result.alternatives.map((alt) => (
                  <div key={alt.serviceId} className="page-panel page-panel-muted">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-sm font-bold">{alt.name}</span>
                      <span className="font-mono text-xs text-[color:var(--success)]">${alt.priceUsdc.toFixed(2)}</span>
                    </div>
                    <p className="page-small page-muted mt-1 line-clamp-2">{alt.description}</p>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-center gap-3 border-t border-[color:var(--line)] pt-6">
        <Link href="/" className="btn btn-secondary btn-sm">Browse the full marketplace</Link>
        <Link href="/agents" className="btn btn-ghost btn-sm">Connect your agent (MCP)</Link>
      </div>
    </div>
  );
}