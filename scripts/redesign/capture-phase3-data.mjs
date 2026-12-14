import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const ROOT = process.cwd();
const BASE = process.env.REDESIGN_BASE_URL || "http://localhost:3100";
const OUT = path.join(ROOT, "docs", "redesign", "phase3", "data");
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
];
const log = [];

async function ensureDir(file) {
  await mkdir(path.dirname(file), { recursive: true });
}

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();
for (const theme of ["dark", "light"]) {
  for (const [viewportName, viewport] of viewports) {
    const context = await browser.newContext({ viewport, colorScheme: theme });
    for (const [name, route] of pages) {
      const page = await context.newPage();
      const entry = { theme, viewport: viewportName, page: name, errors: [], captures: [] };
      page.on("pageerror", (error) => entry.errors.push(error.message));
      try {
        await page.addInitScript((value) => {
          try { localStorage.setItem("theme", value); } catch {}
        }, theme);
        const response = await page.goto(`${BASE}${route}`, { waitUntil: "domcontentloaded", timeout: 90000 });
        entry.status = response?.status() ?? null;
        await page.evaluate(() => document.fonts.ready);
        await page.locator(".page-hero").waitFor({ state: "visible", timeout: 30000 });
        await page.waitForTimeout(1200);
        await page.setViewportSize({ width: viewport.width, height: viewport.height * 3 });
        await page.evaluate(() => scrollTo(0, 0));
        await page.waitForTimeout(300);
        const file = path.join(OUT, theme, viewportName, `${name}-top.png`);
        await ensureDir(file);
        await page.screenshot({ path: file, fullPage: false, animations: "disabled" });
        entry.captures.push({ type: "top", file });
      } catch (error) {
        entry.errors.push(error instanceof Error ? error.message : String(error));
      } finally {
        log.push(entry);
        await page.close();
      }
    }
    await context.close();
  }
}
await browser.close();
await writeFile(path.join(OUT, "capture-log.json"), JSON.stringify(log, null, 2));
console.log(`Captured ${log.length} Phase 3 data pages to ${OUT}`);