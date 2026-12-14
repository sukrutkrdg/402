import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

function source(path: string) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

describe("Phase 3 legal and brand pages", () => {
  it("uses the shared hero and legal typography", () => {
    for (const path of ["src/app/privacy/page.tsx", "src/app/terms/page.tsx"]) {
      const text = source(path);
      expect(text, path).toContain("PageHero");
      expect(text, path).toContain("legal-body");
      expect(text, path).toContain("legal-heading");
      expect(text, path).not.toMatch(/text-sky-400|text-gray-100/);
    }
  });

  it("keeps canonical metadata and cross-links", () => {
    expect(source("src/app/privacy/page.tsx")).toContain('path: "/privacy"');
    expect(source("src/app/privacy/page.tsx")).toContain("pageMetadata");
    expect(source("src/app/terms/page.tsx")).toContain('path: "/terms"');
    expect(source("src/app/terms/page.tsx")).toContain("pageMetadata");
    expect(source("src/app/privacy/page.tsx")).toContain('href="/terms"');
    expect(source("src/app/terms/page.tsx")).toContain('href="/privacy"');
  });

  it("exposes the brand asset library and existing image routes", () => {
    const brand = source("src/app/brand/page.tsx");
    expect(brand).toContain("PageHero");
    expect(brand).toContain("brand-asset-card");
    for (const asset of ["icon", "thumbnail", "embed", "splash", "shot1", "shot2", "shot3"]) {
      expect(brand).toContain(`/brand/${asset}`);
    }
    expect(source("src/app/sitemap.ts")).toContain("/brand");
    expect(source("src/components/nav-links.ts")).toContain('href: "/brand"');
  });

  it("does not depend on emoji for the new UI", () => {
    for (const path of ["src/app/privacy/page.tsx", "src/app/terms/page.tsx", "src/app/brand/page.tsx"]) {
      expect(source(path), path).not.toMatch(/[🤖🟦⚡🛡️🧪📋⏳✓💸🚨🛰️Ⓝ📊🔎🏆📈]/u);
    }
  });
});