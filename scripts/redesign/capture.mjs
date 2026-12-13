import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = process.cwd();
const BASE = process.env.REDESIGN_BASE_URL || "http://localhost:3100";
const mode = process.argv[2] || "before";
const isPhase1 = mode === "phase1";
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

async function ensureDir(file) {
  await mkdir(path.dirname(file), { recursive: true });
}

async function captureLocator(locator, file, entry, type) {
  await locator.scrollIntoViewIfNeeded();
  await locator.waitFor({ state: "visible", timeout: 15000 });
  await ensureDir(file);
  await locator.screenshot({ path: file, animations: "disabled" });
  entry.captures.push({ type, file });
}

async function settleHome(page, entry) {
  const ai = page.locator("section").filter({
    has: page.locator(":scope > .label", { hasText: /^AI intelligence/ }),
  }).first();
  const status = page.locator(".card").filter({
    has: page.getByText("Live on Base mainnet", { exact: true }),
  }).first();
  const b20 = page.locator("section").filter({
    has: page.locator(":scope > .label", { hasText: /^B20$/ }),
  }).first();

  await ai.locator(".card").first().waitFor({ state: "visible", timeout: 20000 });
  await status.waitFor({ state: "visible", timeout: 20000 });
  await b20.locator(".card").first().waitFor({ state: "visible", timeout: 20000 });
  entry.readySelectors = ["ai-cards", "live-status", "b20-cards"];
}

async function captureHomeEvidence(page, directory, entry) {
  const ai = page.locator("section").filter({
    has: page.locator(":scope > .label", { hasText: /^AI intelligence/ }),
  }).first();
  const status = page.locator(".card").filter({
    has: page.getByText("Live on Base mainnet", { exact: true }),
  }).first();
  const b20 = page.locator("section").filter({
    has: page.locator(":scope > .label", { hasText: /^B20$/ }),
  }).first();

  await captureLocator(ai, path.join(directory, "home-ai.png"), entry, "ai-section");
  await captureLocator(status, path.join(directory, "home-status.png"), entry, "status");
  await captureLocator(b20.locator(".card").first(), path.join(directory, "home-b20.png"), entry, "b20-card");
}

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();

for (const theme of themes) {
  for (const [viewportName, viewport] of viewports) {
    const context = await browser.newContext({ viewport, colorScheme: theme });
    for (const [name, target] of targets) {
      const page = await context.newPage();
      const url = mode === "before" || isPhase1 ? `${BASE}${target}` : target;
      const gotoUrl = mode === "before" || isPhase1 ? url : pathToFileURL(path.join(ROOT, "public", "prototype", target)).href;
      const entry = { name, theme, viewport: viewportName, url, status: null, errors: [], captures: [] };
      page.on("pageerror", (error) => entry.errors.push(error.message));
      try {
        await page.addInitScript((value) => {
          try { localStorage.setItem("theme", value); } catch {}
        }, theme);
        const response = await page.goto(gotoUrl, {
          waitUntil: isPhase1 ? "networkidle" : "domcontentloaded",
          timeout: isPhase1 ? 90000 : 45000,
        });
        entry.status = response?.status() ?? null;
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
        }, theme);
        await page.evaluate(() => document.fonts.ready);
        if (name === "home") await settleHome(page, entry);
        if (name === "design-system") {
          await page.locator(".pulse-packet").waitFor({ state: "attached", timeout: 20000 });
        }
        await page.waitForTimeout(isPhase1 ? 700 : 900);
        const file = path.join(OUT, theme, viewportName, `${name}.png`);
        await ensureDir(file);

        if (isPhase1) {
          await page.setViewportSize({ width: viewport.width, height: viewport.height * 3 });
          await page.evaluate(() => scrollTo(0, 0));
          await page.waitForTimeout(350);
          const topFile = path.join(OUT, theme, viewportName, `${name}-top.png`);
          await page.screenshot({ path: topFile, fullPage: false, animations: "disabled" });
          entry.captures.push({ type: "top", file: topFile });
          await page.setViewportSize(viewport);

          await page.addStyleTag({
            content: ".card, .site-header { backdrop-filter: none !important; }",
          });
          if (name === "home") await captureHomeEvidence(page, path.join(OUT, theme, viewportName), entry);
          await page.evaluate(() => scrollTo(0, 0));
        }

        await page.screenshot({ path: file, fullPage: isPhase1, animations: "disabled" });
        entry.captures.push({ type: isPhase1 ? "full-page" : "viewport", file });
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
console.log(`Captured ${log.length} ${mode} pages to ${OUT}`);