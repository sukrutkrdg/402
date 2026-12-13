import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = process.cwd();
const BASE = process.env.REDESIGN_BASE_URL || "http://localhost:3100";
const mode = process.argv[2] || "before";
const OUT = path.join(
  ROOT,
  "docs",
  "redesign",
  mode === "before" ? "before" : mode === "proposals" ? "proposals" : "phase1",
);

const pages = [
  ["home", "/"],
  ["token-check", "/app"],
  ["agents", "/agents"],
  ["credits", "/credits"],
  ["credit", "/credit"],
  ["dashboard", "/dashboard"],
  ["embed", "/embed"],
  ["fleet", "/fleet"],
  ["leaderboard", "/leaderboard"],
  ["near", "/near"],
  ["playground", "/playground"],
  ["privacy", "/privacy"],
  ["radar", "/radar"],
  ["scout", "/scout"],
  ["stats", "/stats"],
  ["status", "/status"],
  ["stocks", "/stocks"],
  ["stocks-first-corporate-action", "/stocks/first-corporate-action"],
  ["swap", "/swap"],
  ["terminal", "/terminal"],
  ["terms", "/terms"],
  ["workflows", "/workflows"],
];

const prototypes = [
  ["a-home", "a/index.html"],
  ["a-check", "a/check.html"],
  ["b-home", "b/index.html"],
  ["b-check", "b/check.html"],
];

const viewports = [
  ["desktop", { width: 1440, height: 1000 }],
  ["mobile", { width: 390, height: 844 }],
];

const phase1Pages = [
  ["design-system", "/design-system"],
  ["home", "/"],
  ["token-check", "/app"],
  ["agents", "/agents"],
];

const themes = ["dark", "light"];
const targets = mode === "before" ? pages : mode === "proposals" ? prototypes : phase1Pages;
const log = [];

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();

for (const theme of themes) {
  for (const [viewportName, viewport] of viewports) {
    const context = await browser.newContext({ viewport, colorScheme: theme });
    for (const [name, target] of targets) {
      const page = await context.newPage();
      const url = mode === "before" || mode === "phase1" ? `${BASE}${target}` : target;
      const gotoUrl = mode === "before" || mode === "phase1" ? url : pathToFileURL(path.join(ROOT, "public", "prototype", target)).href;
      const entry = { name, theme, viewport: viewportName, url, status: null, errors: [] };
      page.on("pageerror", (error) => entry.errors.push(error.message));
      try {
        await page.addInitScript((value) => {
          try { localStorage.setItem("theme", value); } catch {}
        }, theme);
        const response = await page.goto(gotoUrl, { waitUntil: "domcontentloaded", timeout: 45000 });
        entry.status = response?.status() ?? null;
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
        }, theme);
        await page.waitForTimeout(900);
        const file = path.join(OUT, theme, viewportName, `${name}.png`);
        await mkdir(path.dirname(file), { recursive: true });
        await page.screenshot({ path: file, fullPage: mode === "phase1" });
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
console.log(`Captured ${log.length} ${mode} screenshots to ${OUT}`);