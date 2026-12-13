import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const ROOT = process.cwd();
const BASE = process.env.REDESIGN_BASE_URL || "http://localhost:3100";
const OUT = path.join(ROOT, "docs", "redesign", "phase2");
const viewports = [
  ["desktop", { width: 1440, height: 1000 }],
  ["mobile", { width: 390, height: 844 }],
];
const themes = ["dark", "light"];
const log = [];

async function ensureDir(file) {
  await mkdir(path.dirname(file), { recursive: true });
}

async function captureLocator(page, locator, file, entry, type) {
  await locator.scrollIntoViewIfNeeded();
  await locator.waitFor({ state: "visible", timeout: 20000 });
  await page.addStyleTag({ content: ".card, .site-header { backdrop-filter: none !important; }" });
  await ensureDir(file);
  await locator.screenshot({ path: file, animations: "disabled" });
  entry.captures.push({ type, file });
}

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();
for (const theme of themes) {
  for (const [viewportName, viewport] of viewports) {
    const context = await browser.newContext({ viewport, colorScheme: theme });
    const page = await context.newPage();
    const entry = { theme, viewport: viewportName, errors: [], captures: [] };
    page.on("pageerror", (error) => entry.errors.push(error.message));
    try {
      await page.addInitScript((value) => {
        try { localStorage.setItem("theme", value); } catch {}
      }, theme);
      const homeResponse = await page.goto(`${BASE}/`, { waitUntil: "networkidle", timeout: 90000 });
      entry.homeStatus = homeResponse?.status() ?? null;
      await page.evaluate(() => document.fonts.ready);
      await page.locator(".home-hero").waitFor({ state: "visible", timeout: 20000 });
      await page.locator(".home-hero-pulse .pulse-packet").waitFor({ state: "attached", timeout: 20000 });
      await page.locator("#ledger .agent-flow-row").first().waitFor({ state: "visible", timeout: 20000 });
      await page.locator("#featured .service-card-preview").first().waitFor({ state: "visible", timeout: 20000 });
      await page.waitForTimeout(500);

      await page.setViewportSize({ width: viewport.width, height: viewport.height * 3 });
      await page.evaluate(() => scrollTo(0, 0));
      await page.waitForTimeout(300);
      const homeTop = path.join(OUT, theme, viewportName, "home-top.png");
      await ensureDir(homeTop);
      await page.screenshot({ path: homeTop, fullPage: false, animations: "disabled" });
      entry.captures.push({ type: "home-top", file: homeTop });
      await page.setViewportSize(viewport);

      await captureLocator(page, page.locator("#ledger"), path.join(OUT, theme, viewportName, "home-ledger.png"), entry, "home-ledger");
      await captureLocator(page, page.locator("#featured"), path.join(OUT, theme, viewportName, "home-featured.png"), entry, "home-featured");

      const servicesResponse = await page.goto(`${BASE}/services`, { waitUntil: "networkidle", timeout: 90000 });
      entry.servicesStatus = servicesResponse?.status() ?? null;
      await page.evaluate(() => document.fonts.ready);
      await page.locator("#service-catalog-all .service-card-preview").first().waitFor({ state: "visible", timeout: 20000 });
      await page.setViewportSize({ width: viewport.width, height: viewport.height * 3 });
      await page.evaluate(() => scrollTo(0, 0));
      await page.waitForTimeout(300);
      const servicesTop = path.join(OUT, theme, viewportName, "services-top.png");
      await page.screenshot({ path: servicesTop, fullPage: false, animations: "disabled" });
      entry.captures.push({ type: "services-top", file: servicesTop });
      await page.setViewportSize(viewport);
    } catch (error) {
      entry.errors.push(error instanceof Error ? error.message : String(error));
    } finally {
      log.push(entry);
      await page.close();
      await context.close();
    }
  }
}
await browser.close();
await writeFile(path.join(OUT, "capture-log.json"), JSON.stringify(log, null, 2));
console.log(`Captured ${log.length} Phase 2 theme/viewport sets to ${OUT}`);