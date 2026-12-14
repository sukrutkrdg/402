import { chromium } from "playwright";
import { writeFile, mkdir } from "node:fs/promises";
import path from "node:path";

const ROOT = process.cwd();
const BASE = process.env.REDESIGN_BASE_URL || "http://localhost:3100";
const OUT = path.join(ROOT, "docs", "redesign", "phase3", "integrations", "validation.json");
const pages = [
  ["agents", "/agents"],
  ["playground", "/playground"],
  ["embed", "/embed"],
  ["workflows", "/workflows"],
  ["fleet", "/fleet"],
  ["near", "/near"],
];
const viewports = [
  ["desktop", { width: 1440, height: 1000 }],
  ["mobile", { width: 390, height: 844 }],
  ["mobile-360", { width: 360, height: 800 }],
];
const oldEmoji = /[🤖🟦⚡🛡️🧪📋⏳✓💸🚨🛰️Ⓝ]/u;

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
      await page.waitForTimeout(500);
      const metrics = await page.evaluate((emojiPattern) => {
        const brand = document.querySelector(".brand-link")?.getBoundingClientRect();
        const themeButton = document.querySelector('.site-header button[aria-label^="Theme:"]');
        const themeRect = themeButton?.getBoundingClientRect();
        return {
          h1: document.querySelector("h1")?.textContent?.trim() ?? null,
          hero: Boolean(document.querySelector(".page-hero")),
          heroIcons: document.querySelectorAll(".page-hero-icon svg").length,
          overflow: document.documentElement.scrollWidth > innerWidth + 1,
          headerOverlap: Boolean(brand && themeRect && !(brand.right <= themeRect.left || brand.left >= themeRect.right || brand.bottom <= themeRect.top || brand.top >= themeRect.bottom)),
          oldEmoji: new RegExp(emojiPattern, "u").test(document.querySelector("main")?.textContent ?? ""),
          text: document.querySelector("main")?.textContent?.slice(0, 100) ?? "",
          codeBlocks: [...document.querySelectorAll(".page-code")].map((element) => ({
            overflowX: getComputedStyle(element).overflowX,
            scrollWidth: element.scrollWidth,
            clientWidth: element.clientWidth,
          })),
          tierCodes: [...document.querySelectorAll("code.codechip")].map((element) => element.textContent?.trim()),
          oldTierCopy: document.body.textContent?.includes("$5 and $20 tiers carry a bonus") ?? false,
          bonusCopy: ["$5 (+10%)", "$20 (+20%)", "$50 (+30%)", "$100 (+40%)", "$250 (+50%)"].every((text) => document.body.textContent?.includes(text)),
        };
      }, oldEmoji.source);
      report.push({ theme, viewport: viewportName, page: name, status: response?.status() ?? null, errors, ...metrics });
      await page.close();
    }
    await context.close();
  }
}

const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
await page.goto(`${BASE}/playground`, { waitUntil: "networkidle", timeout: 90000 });
await page.locator('input[type="text"]').first().fill("token verdict");
await page.locator(".playground-service-item").first().click();
await page.waitForTimeout(400);
const playground = {
  selected: await page.locator(".playground-panel h2").first().textContent(),
  serviceIcons: await page.locator(".playground-service-item svg").count(),
  tabs: await page.locator(".playground-tab").count(),
};
await page.getByRole("button", { name: "cURL" }).click();
playground.curl = (await page.locator(".playground-console-body").textContent())?.includes("curl -X GET") ?? false;
await page.getByRole("button", { name: "TypeScript" }).click();
playground.typescript = (await page.locator(".playground-console-body").textContent())?.includes("wrapFetchWithPayment") ?? false;
await context.close();

const nearContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
const nearPage = await nearContext.newPage();
await nearPage.goto(`${BASE}/near`, { waitUntil: "networkidle", timeout: 90000 });
const nearRows = await nearPage.locator(".page-table tbody tr").count();
const nearVisible = await nearPage.locator(".page-table tbody tr").evaluateAll((rows) => rows.filter((row) => row.getClientRects().length > 0).length);
const nearToggle = await nearPage.locator("button", { hasText: "Show all" }).first();
const nearToggleText = await nearToggle.textContent();
await nearToggle.click();
await nearPage.waitForTimeout(300);
const nearExpanded = await nearPage.locator(".page-table tbody tr").evaluateAll((rows) => rows.filter((row) => row.getClientRects().length > 0).length);
const near = { rows: nearRows, visible: nearVisible, toggle: nearToggleText?.trim(), expanded: nearExpanded };
await nearContext.close();

const mcpResponse = await fetch(`${BASE}/mcp`);
const mcp = { status: mcpResponse.status, contentType: mcpResponse.headers.get("content-type") };
await browser.close();
await mkdir(path.dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify({ pages: report, playground, near, mcp }, null, 2));

const failures = report.filter((entry) => entry.status !== 200 || entry.errors.length || !entry.hero || entry.heroIcons === 0 || entry.overflow || entry.headerOverlap || entry.oldEmoji || entry.codeBlocks.some((block) => block.overflowX !== "auto") || (entry.page === "agents" && (!entry.bonusCopy || entry.oldTierCopy)));
console.log(`Phase 3 integration checks: ${report.length}; failures: ${failures.length}`);
for (const failure of failures) console.log(failure.theme, failure.viewport, failure.page, failure.status, failure.errors, { h1: failure.h1, overflow: failure.overflow, headerOverlap: failure.headerOverlap, oldEmoji: failure.oldEmoji, bonusCopy: failure.bonusCopy, oldTierCopy: failure.oldTierCopy });
console.log("Playground:", playground);
console.log("NEAR table:", near);
console.log("MCP route:", mcp);
if (failures.length || mcp.status !== 200 || !playground.selected || playground.serviceIcons === 0 || playground.tabs !== 4 || !playground.curl || !playground.typescript || near.rows < 9 || near.visible !== 8 || near.expanded !== near.rows || near.toggle !== `Show all ${near.rows}`) {
  process.exitCode = 1;
}
