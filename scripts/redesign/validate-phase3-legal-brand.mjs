import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const ROOT = process.cwd();
const BASE = process.env.REDESIGN_BASE_URL || "http://localhost:3100";
const OUT = path.join(ROOT, "docs", "redesign", "phase3", "legal-brand", "validation.json");
const pages = [
  ["privacy", "/privacy"],
  ["terms", "/terms"],
  ["brand", "/brand"],
];
const assets = ["icon", "thumbnail", "embed", "splash", "shot1", "shot2", "shot3"];
const viewports = [
  ["desktop", { width: 1440, height: 1000 }],
  ["mobile", { width: 390, height: 844 }],
  ["mobile-360", { width: 360, height: 800 }],
];

const browser = await chromium.launch();
const report = [];
for (const theme of ["dark", "light"]) {
  for (const [viewportName, viewport] of viewports) {
    const context = await browser.newContext({ viewport, colorScheme: theme });
    for (const [name, route] of pages) {
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript((value) => {
        try { localStorage.setItem("theme", value); } catch {}
      }, theme);
      const response = await page.goto(`${BASE}${route}`, { waitUntil: "networkidle", timeout: 90000 });
      await page.evaluate(() => document.fonts.ready);
      await page.locator(".page-hero").waitFor({ state: "visible", timeout: 20000 });
      const metrics = await page.evaluate(() => {
        const brand = document.querySelector(".brand-link")?.getBoundingClientRect();
        const themeButton = document.querySelector('.site-header button[aria-label^="Theme:"]');
        const themeRect = themeButton?.getBoundingClientRect();
        return {
          h1: document.querySelector("h1")?.textContent?.trim() ?? null,
          heroIcons: document.querySelectorAll(".page-hero-icon svg").length,
          legalSections: document.querySelectorAll(".legal-heading").length,
          brandAssets: document.querySelectorAll(".brand-asset-card").length,
          overflow: document.documentElement.scrollWidth > innerWidth + 1,
          headerOverlap: Boolean(brand && themeRect && !(brand.right <= themeRect.left || brand.left >= themeRect.right || brand.bottom <= themeRect.top || brand.top >= themeRect.bottom)),
        };
      });
      report.push({ theme, viewport: viewportName, page: name, status: response?.status() ?? null, errors, ...metrics });
      await page.close();
    }
    await context.close();
  }
}
await browser.close();

const assetResults = [];
for (const asset of assets) {
  const response = await fetch(`${BASE}/brand/${asset}`);
  assetResults.push({ asset, status: response.status, contentType: response.headers.get("content-type") });
}

await mkdir(path.dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify({ pages: report, assets: assetResults }, null, 2));
const failures = report.filter((entry) => entry.status !== 200 || entry.errors.length || entry.heroIcons === 0 || entry.overflow || entry.headerOverlap || (entry.page !== "brand" && entry.legalSections === 0) || (entry.page === "brand" && entry.brandAssets !== 7));
const assetFailures = assetResults.filter((entry) => entry.status !== 200 || !entry.contentType?.startsWith("image/"));
console.log(`Phase 3 legal/brand checks: ${report.length}; failures: ${failures.length}`);
for (const failure of failures) console.log(failure.theme, failure.viewport, failure.page, failure.status, failure.errors, { overflow: failure.overflow, headerOverlap: failure.headerOverlap, legalSections: failure.legalSections, brandAssets: failure.brandAssets });
console.log("Brand assets:", assetResults);
if (failures.length || assetFailures.length) process.exitCode = 1;