import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

function source(path: string) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

describe("Phase 2 home and catalog", () => {
  it("keeps wallet providers out of the initial home tree", () => {
    const page = source("src/app/page.tsx");
    expect(page).not.toContain("Providers");
    expect(page).not.toContain("Marketplace");
    expect(page).toContain("ServiceCatalog");
    expect(page).toContain("AgentFlow");
    expect(page).toContain("NetworkPulse");
  });

  it("defers wallet modules until the service console is opened", () => {
    const catalog = source("src/components/ServiceCatalog.tsx");
    const console = source("src/components/ServiceConsole.tsx");
    expect(catalog).toContain('await import("./ServiceConsole")');
    expect(console).toContain('from "next/dynamic"');
    expect(console).toContain('dynamic(() => import("./Marketplace")');
    expect(console).toContain("Providers");
    expect(console).toContain("/api/service-meta/");
  });

  it("keeps the full catalog in server HTML while revealing it incrementally", () => {
    const catalog = source("src/components/ServiceCatalog.tsx");
    expect(catalog).toContain('mode === "all" ? filtered :');
    expect(catalog).toContain("hidden={mode === \"all\" && index >= visibleCount}");
    expect(catalog).toContain("<ServiceIcon category={service.category} id={service.id} />");
  });

  it("defers the decorative pulse until it can render without blocking the hero", () => {
    const page = source("src/app/page.tsx");
    const pulse = source("src/components/LazyNetworkPulse.tsx");
    expect(page).toContain("LazyNetworkPulse");
    expect(pulse).toContain("IntersectionObserver");
    expect(pulse).toContain("requestIdleCallback");
    expect(pulse).toContain('import("./ui/NetworkPulse")');
  });

  it("publishes lightweight summaries and fetches full metadata on demand", () => {
    const services = source("src/lib/public-services.ts");
    const route = source("src/app/api/service-meta/[id]/route.ts");
    expect(services).toContain("getPublicServiceSummaries");
    expect(services.slice(services.indexOf("getPublicServiceSummaries"))).not.toContain("params:");
    expect(route).toContain("getPublicServices");
    expect(route).toContain("Service not found");
  });

  it("adds the full catalog to navigation and sitemap", () => {
    const nav = source("src/components/nav-links.ts");
    const sitemap = source("src/app/sitemap.ts");
    expect(nav).toContain('href: "/services"');
    expect(sitemap).toContain("/services");
  });
});