import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const ROOT = process.cwd();
const BASE = process.env.REDESIGN_BASE_URL || "http://localhost:3100";
const OUT = path.join(ROOT, "docs", "redesign", "phase3", "data", "validation.json");
const pages = [
  ["radar", "/radar"],
  ["scout", "/scout"],
  ["stocks", "/stocks"],
  ["terminal", "/terminal"],
  ["leaderboard", "/leaderboard"],
  ["status", "/status"],
  ["dashboard", "/dashboard"],
];
const viewports = [
  ["desktop", { width: 1440, height: 1000 }],
  ["mobile", { width: 390, height: 844 }],
  ["mobile-360", { width: 360, height: 800 }],
];
const oldEmoji = /[🤖🟦⚡🛡️🧪📋⏳✓💸🚨🛰️Ⓝ📊🔎🏆📈]/u;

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
      const response = await page.goto(`${BASE}${route}`, { waitUntil: "domcontentloaded", timeout: 90000 });
      await page.evaluate(() => document.fonts.ready);
      await page.locator(".page-hero").waitFor({ state: "visible", timeout: 30000 });
      await page.waitForTimeout(700);
      const metrics = await page.evaluate((emojiPattern) => {
        const brand = document.querySelector(".brand-link")?.getBoundingClientRect();
        const themeButton = document.querySelector('.site-header button[aria-label^="Theme:"]');
        const themeRect = themeButton?.getBoundingClientRect();
        return {
          h1: document.querySelector("h1")?.textContent?.trim() ?? null,
          heroIcons: document.querySelectorAll(".page-hero-icon svg").length,
          panels: document.querySelectorAll(".page-panel").length,
          tables: document.querySelectorAll(".page-table").length,
          overflow: document.documentElement.scrollWidth > innerWidth + 1,
          headerOverlap: Boolean(brand && themeRect && !(brand.right <= themeRect.left || brand.left >= themeRect.right || brand.bottom <= themeRect.top || brand.top >= themeRect.bottom)),
          oldEmoji: new RegExp(emojiPattern, "u").test(document.querySelector("main")?.textContent ?? ""),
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
await page.goto(`${BASE}/terminal`, { waitUntil: "domcontentloaded", timeout: 90000 });
await page.locator(".page-hero").waitFor({ state: "visible", timeout: 30000 });
const terminal = {
  input: await page.locator(".page-input").count(),
  run: await page.getByRole("button", { name: "Run" }).count(),
};
await page.locator(".page-input").fill("help");
await page.getByRole("button", { name: "Run" }).click();
await page.waitForTimeout(600);
terminal.output = (await page.locator(".page-panel").first().textContent())?.includes("Commands") ?? false;
await context.close();

const scoutContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
const scoutPage = await scoutContext.newPage();
await scoutPage.goto(`${BASE}/scout`, { waitUntil: "domcontentloaded", timeout: 90000 });
await scoutPage.locator(".page-hero").waitFor({ state: "visible", timeout: 30000 });
const scout = {
  search: await scoutPage.locator('input[type="text"]').count(),
  presets: await scoutPage.locator(".page-panel button").count(),
};
await scoutContext.close();
await browser.close();

await mkdir(path.dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify({ pages: report, terminal, scout }, null, 2));
const failures = report.filter((entry) => entry.status !== 200 || entry.errors.length || entry.heroIcons === 0 || entry.panels === 0 || entry.overflow || entry.headerOverlap || entry.oldEmoji);
console.log(`Phase 3 data checks: ${report.length}; failures: ${failures.length}`);
for (const failure of failures) console.log(failure.theme, failure.viewport, failure.page, failure.status, failure.errors, { overflow: failure.overflow, headerOverlap: failure.headerOverlap, oldEmoji: failure.oldEmoji, heroIcons: failure.heroIcons, panels: failure.panels });
console.log("Terminal:", terminal);
console.log("Scout:", scout);
if (failures.length || terminal.input === 0 || terminal.run === 0 || !terminal.output || scout.search === 0 || scout.presets === 0) {
  process.exitCode = 1;
}
