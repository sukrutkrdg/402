import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

function source(path: string) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

describe("redesign audit regressions", () => {
  it("gives pages self-referential metadata and complete sitemap coverage", () => {
    expect(source("src/lib/page-metadata.ts")).toContain("alternates: { canonical: url }");
    expect(source("src/app/layout.tsx")).not.toContain("alternates: { canonical: SITE_URL }");
    for (const path of ["src/app/embed/page.tsx", "src/app/privacy/page.tsx", "src/app/terms/page.tsx"]) {
      expect(source(path), path).not.toContain('canonical: "https://402.com.tr');
    }
    const sitemap = source("src/app/sitemap.ts");
    expect(sitemap).toContain("/embed");
    expect(sitemap).toContain("/privacy");
    expect(sitemap).toContain("/terms");
    expect(source("src/app/scout/layout.tsx")).toContain("pageMetadata");
  });

  it("keeps descriptions and endpoints in the server-rendered catalog", () => {
    const catalog = source("src/components/ServiceCatalog.tsx");
    const services = source("src/lib/public-services.ts");
    expect(services).toContain("description");
    expect(catalog).toContain("service.description");
    expect(catalog).toContain("GET /api/x402/");
    expect(catalog).toContain("onClick={loadConsole}");
    expect(catalog).toContain("<noscript>");
    expect(source("src/app/api/service-meta/[id]/route.ts")).toContain('"cache-control": "no-store"');
  });

  it("uses a portal, dialog semantics, and a focus trap for mobile navigation", () => {
    const nav = source("src/components/HeaderNav.tsx");
    expect(nav).toContain("createPortal");
    expect(nav).toContain('role="dialog"');
    expect(nav).toContain("aria-modal");
    expect(nav).toContain('event.key === "Tab"');
    expect(nav).not.toContain('aria-haspopup="true"');
  });

  it("does not call the owner-only payments endpoint on dashboard load", () => {
    const dashboard = source("src/components/Dashboard.tsx");
    expect(dashboard).not.toContain('fetch("/api/payments")');
    expect(dashboard).toContain('"x-stats-token": token');
    expect(dashboard).toContain("Owner stats token");
  });

  it("gives primary controls accessible names and larger copy targets", () => {
    expect(source("src/components/PlaygroundClient.tsx")).toContain('aria-label="Search services"');
    expect(source("src/components/Dashboard.tsx")).toContain('aria-label="Settlement transaction hash"');
    expect(source("src/app/terminal/TerminalClient.tsx")).toContain('aria-label="Terminal command"');
    expect(source("src/app/fleet/FleetClient.tsx")).toContain('aria-label="Parent credit token"');
    expect(source("src/app/workflows/WorkflowsClient.tsx")).toContain('aria-label="Credit token"');
    expect(source("src/app/globals.css")).toContain("min-height: 24px");
  });

  it("removes emoji from the remaining public app surfaces", () => {
    for (const path of [
      "src/app/app/page.tsx",
      "src/app/credits/page.tsx",
      "src/app/swap/page.tsx",
      "src/lib/x402-wallet.ts",
      "src/components/WalletProtect.tsx",
      "src/components/AgentIntegrationModal.tsx",
      "src/components/ui/NetworkPulse.tsx",
      "src/components/LazyNetworkPulse.tsx",
    ]) {
      expect(source(path), path).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
    }
    expect(source("src/components/AgentIntegrationModal.tsx")).toContain('aria-label="Close integration dialog"');
  });
});