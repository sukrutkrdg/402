import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

function source(path: string) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

const pages = [
  "src/app/agents/page.tsx",
  "src/app/embed/page.tsx",
  "src/app/fleet/page.tsx",
  "src/app/near/page.tsx",
];

const emoji = /[🤖🟦⚡🛡️🧪📋⏳✓💸🚨🛰️Ⓝ]/u;

describe("Phase 3 integration pages", () => {
  it("uses the shared page hero on every visual page", () => {
    for (const path of pages) {
      expect(source(path), path).toContain("PageHero");
    }
    expect(source("src/components/PlaygroundClient.tsx")).toContain("PageHero");
    expect(source("src/app/workflows/WorkflowsClient.tsx")).toContain("PageHero");
    expect(source("src/app/workflows/WorkflowsClient.tsx")).toContain("page-");
  });

  it("uses Lucide and shared token classes instead of emoji UI", () => {
    const files = [
      ...pages,
      "src/components/PlaygroundClient.tsx",
      "src/app/workflows/WorkflowsClient.tsx",
      "src/app/fleet/FleetClient.tsx",
    ];
    for (const path of files) {
      const text = source(path);
      expect(text, path).not.toMatch(emoji);
      expect(text, path).toContain("page-");
    }
    expect(source("src/app/agents/page.tsx")).toContain("ServiceIcon");
    expect(source("src/app/near/page.tsx")).toContain("ServiceIcon");
  });

  it("keeps the playground service count derived from the catalog", () => {
    const playground = source("src/components/PlaygroundClient.tsx");
    expect(playground).toContain("{services.length} services");
    expect(playground).not.toContain("225 Services Live");
    expect(playground).toContain("ServiceIcon");
  });

  it("derives the prepay tiers and bonus rates from CREDIT_TIERS", () => {
    const agents = source("src/app/agents/page.tsx");
    expect(agents).toContain('from "@/lib/credits"');
    expect(agents).toContain("Object.keys(CREDIT_TIERS)");
    expect(agents).toContain("BONUS_TEXT");
    expect(agents).not.toContain("$5 and $20 tiers carry a bonus");
    expect(source("src/app/globals.css")).toContain("overflow-x: auto");
  });

  it("keeps all NEAR token rows in HTML and reveals them progressively", () => {
    const page = source("src/app/near/page.tsx");
    const table = source("src/app/near/NearTokenTable.tsx");
    expect(page).toContain("NearTokenTable");
    expect(table).toContain("hidden={!expanded && index >= visible}");
    expect(table).toContain("Show all ${rows.length}");
    expect(table).toContain('from "react"');
  });

  it("leaves the MCP route as the JSON-RPC endpoint", () => {
    const route = source("src/app/mcp/route.ts");
    expect(route).toContain("mcpPost");
    expect(route).toContain("export function GET");
  });
});