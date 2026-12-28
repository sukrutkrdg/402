"use client";

import { useEffect, useMemo, useState, type ComponentType } from "react";
import Link from "next/link";
import { ArrowUpRight, Search, SlidersHorizontal } from "lucide-react";
import { ServiceIcon } from "./ServiceIcon";
import type { ServiceSummary } from "./service-types";

export const FEATURED_SERVICE_IDS = [
  "safe-swap",
  "eth-safe-swap",
  "token-verdict",
  "stock-safe-swap",
  "sol-safe-swap",
  "pre-trade-gate",
];

type ConsoleComponent = ComponentType<{ serviceId: string; onClose: () => void }>;

/** Categories that are a chain, not a topic: grouped under "Chains" in the filter. */
const CHAIN_CATEGORIES = new Set(["Solana", "NEAR", "Arbitrum", "Ethereum", "Optimism", "BNB Chain", "Polygon", "Avalanche", "Linea", "Unichain", "Sonic", "Scroll", "Berachain", "World Chain", "Robinhood"]);

const CATEGORY_ORDER = [
  "Onchain",
  "Ethereum",
  "Arbitrum",
  "Solana",
  "B20",
  "NEAR",
  "Optimism",
  "BNB Chain",
  "Polygon",
  "Avalanche",
  "Linea",
  "Unichain",
  "Sonic",
  "Scroll",
  "Berachain",
  "World Chain",
  "Robinhood",
  "Web",
  "Files",
  "Compliance",
  "Business",
  "AI",
  "Onchain",
  "Accounts",
  "Lending",
  "Markets",
  "Data",
  "Utility",
  "Fun",
];

const cleanCopy = (value: string) => value.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F]/gu, "");

function catalogUrl(path: string, query: string, category: string) {
  const params = new URLSearchParams();
  if (query.trim()) params.set("q", query.trim());
  if (category !== "all") params.set("category", category);
  const suffix = params.toString();
  return `${path}${suffix ? `?${suffix}` : ""}`;
}

export function ServiceCatalog({
  services,
  mode = "all",
  initialQuery = "",
  initialCategory = "all",
}: {
  services: ServiceSummary[];
  mode?: "home" | "all";
  initialQuery?: string;
  initialCategory?: string;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [category, setCategory] = useState(initialCategory || "all");
  const [openId, setOpenId] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(24);
  const [Console, setConsole] = useState<ConsoleComponent | null>(null);
  const [consoleLoading, setConsoleLoading] = useState(false);
  const [consoleError, setConsoleError] = useState<string | null>(null);

  useEffect(() => { setQuery(initialQuery); }, [initialQuery]);
  useEffect(() => { setCategory(initialCategory || "all"); }, [initialCategory]);
  useEffect(() => {
    setVisibleCount(24);
    setOpenId(null);
  }, [query, category]);

  const categories = useMemo(() => {
    const present = new Set(services.map((service) => service.category));
    const ordered = CATEGORY_ORDER.filter((item) => present.has(item));
    for (const item of present) if (!ordered.includes(item)) ordered.push(item);
    return ordered;
  }, [services]);

  const activeCategory = category === "all" || categories.includes(category) ? category : "all";
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return services.filter((service) => {
      if (activeCategory !== "all" && service.category !== activeCategory) return false;
      if (!q) return true;
      const haystack = `${service.name} ${service.tagline} ${service.description} ${service.category} ${service.id} ${service.tags?.join(" ") ?? ""}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [services, query, activeCategory]);

  const featured = useMemo(
    () => FEATURED_SERVICE_IDS.map((id) => services.find((service) => service.id === id)).filter((service): service is ServiceSummary => Boolean(service)),
    [services],
  );
  const showingFeatured = mode === "home" && !query.trim() && activeCategory === "all";
  const rendered = mode === "all" ? filtered : showingFeatured ? featured : filtered.slice(0, 12);
  const allUrl = catalogUrl("/services", query, activeCategory);
  const Heading = mode === "all" ? "h2" : "h3";

  async function loadConsole() {
    setConsoleError(null);
    setConsoleLoading(true);
    try {
      const mod = await import("./ServiceConsole");
      setConsole(() => mod.default);
    } catch {
      setConsoleError("Could not load the service console.");
    } finally {
      setConsoleLoading(false);
    }
  }

  async function toggleConsole(id: string) {
    if (openId === id) {
      setOpenId(null);
      return;
    }
    setOpenId(id);
    if (!Console) await loadConsole();
  }

  useEffect(() => {
    const path = mode === "home" ? "/" : "/services";
    const next = catalogUrl(path, query, activeCategory);
    if (`${window.location.pathname}${window.location.search}` !== next) {
      window.history.replaceState(null, "", next);
    }
  }, [mode, query, activeCategory]);

  return (
    <div className="service-catalog" id={mode === "home" ? "service-catalog" : "service-catalog-all"}>
      <noscript>
        <style>{`.service-card-preview[hidden]{display:flex!important}.catalog-more{display:none!important}`}</style>
      </noscript>
      <div className="catalog-toolbar">
        <label className="catalog-search">
          <Search size={16} aria-hidden="true" />
          <span className="sr-only">Search services</span>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={mode === "home" ? "Search the full catalog…" : "Search by service, protocol or category…"}
          />
        </label>
        <label className="catalog-filter">
          <SlidersHorizontal size={15} aria-hidden="true" />
          <span className="sr-only">Filter by category</span>
          <select value={activeCategory} onChange={(event) => setCategory(event.target.value)}>
            <option value="all">All categories</option>
            <optgroup label="Topics">
              {categories.filter((item) => !CHAIN_CATEGORIES.has(item)).map((item) => (
                <option key={item} value={item}>{item}</option>
              ))}
            </optgroup>
            <optgroup label="Chains">
              {categories.filter((item) => CHAIN_CATEGORIES.has(item)).map((item) => (
                <option key={item} value={item}>{item}</option>
              ))}
            </optgroup>
          </select>
        </label>
      </div>

      <div className="catalog-meta">
        <span>
          {showingFeatured
            ? `${featured.length} featured services`
            : `${filtered.length} ${filtered.length === 1 ? "match" : "matches"}`}
          {mode === "all" && filtered.length > 0 ? ` · showing ${Math.min(visibleCount, filtered.length)}` : ""}
        </span>
        {mode === "home" ? (
          <Link href={allUrl}>Browse all {services.length} services <ArrowUpRight size={13} aria-hidden="true" /></Link>
        ) : (
          <Link href="/">Back to overview <ArrowUpRight size={13} aria-hidden="true" /></Link>
        )}
      </div>

      {rendered.length === 0 ? (
        <div className="catalog-empty">
          <Search size={22} aria-hidden="true" />
          <Heading>No services found</Heading>
          <p>Try a different keyword or reset the category filter.</p>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setQuery(""); setCategory("all"); }}>
            Reset filters
          </button>
        </div>
      ) : (
        <div className="catalog-grid">
          {rendered.map((service, index) => {
            const open = openId === service.id;
            return (
              <article
                className={`service-card-preview ${open ? "is-open" : ""}`}
                key={service.id}
                id={service.id}
                hidden={mode === "all" && index >= visibleCount}
              >
                <div className="service-card-head">
                  <span className="service-card-icon"><ServiceIcon category={service.category} id={service.id} /></span>
                  <span className="service-card-price">{service.price}<small>/call</small></span>
                </div>
                <Heading>{service.name}</Heading>
                <p>{cleanCopy(service.tagline)}</p>
                <p className="service-card-description">{cleanCopy(service.description)}</p>
                <code className="service-card-endpoint">GET /api/x402/{service.id}</code>
                <div className="service-card-tags">
                  <span>{service.category}</span>
                  {service.tags?.slice(0, 2).map((tag) => <span key={tag}>{tag}</span>)}
                </div>
                <div className="service-card-actions">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    aria-expanded={open}
                    onClick={() => toggleConsole(service.id)}
                  >
                    {open ? "Close console" : "Open console"}
                  </button>
                  {mode === "home" && (
                    <Link href={`/services?q=${encodeURIComponent(service.name)}`}>
                      Details <ArrowUpRight size={12} aria-hidden="true" />
                    </Link>
                  )}
                </div>
                {open && (
                  <div className="service-console-slot">
                    {consoleLoading && <div className="service-console-loading">Loading secure console…</div>}
                    {consoleError && (
                      <div className="service-console-loading">
                        <p>{consoleError}</p>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={loadConsole}>
                          Retry
                        </button>
                      </div>
                    )}
                    {Console && <Console serviceId={service.id} onClose={() => setOpenId(null)} />}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {mode === "all" && filtered.length > visibleCount && (
        <div className="catalog-more">
          <button type="button" className="btn btn-secondary" onClick={() => setVisibleCount((count) => count + 24)}>
            Load more services
          </button>
        </div>
      )}
    </div>
  );
}

export default ServiceCatalog;