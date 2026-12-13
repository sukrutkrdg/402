import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";

const ROOT = process.cwd();
const BASE = process.env.REDESIGN_BASE_URL || "http://localhost:3100";
const OUT = path.join(ROOT, "docs", "redesign", "phase2", "validation.json");
const viewports = [
  ["desktop", { width: 1440, height: 1000 }],
  ["mobile", { width: 390, height: 844 }],
  ["mobile-360", { width: 360, height: 800 }],
];

function walletChunks() {
  const manifestPath = path.join(ROOT, ".next", "server", "app", "page", "react-loadable-manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const files = [...new Set(Object.values(manifest).flatMap((entry) => entry.files))];
  return files.filter((file) => {
    const target = path.join(ROOT, ".next", file);
    try {
      return /wagmi|useX402Pay|WagmiProvider|x402-wallet/.test(readFileSync(target, "utf8"));
    } catch {
      return false;
    }
  });
}

const lazyChunks = walletChunks();
const browser = await chromium.launch();
const report = [];

for (const theme of ["dark", "light"]) {
  for (const [viewportName, viewport] of viewports) {
    const context = await browser.newContext({ viewport, colorScheme: theme });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript((value) => {
      try { localStorage.setItem("theme", value); } catch {}
    }, theme);
    const response = await page.goto(`${BASE}/`, { waitUntil: "networkidle", timeout: 90000 });
    await page.evaluate(() => document.fonts.ready);
    await page.locator("#featured .service-card-preview").first().waitFor({ state: "visible", timeout: 20000 });
    const home = await page.evaluate(() => {
      const brand = document.querySelector(".brand-link")?.getBoundingClientRect();
      const themeButton = document.querySelector('.site-header button[aria-label^="Theme:"]');
      const themeRect = themeButton?.getBoundingClientRect();
      return {
        title: document.querySelector("h1")?.textContent?.trim().replace(/\s+/g, " "),
        heroCtas: document.querySelectorAll(".home-hero-actions .btn").length,
        ledgerRows: document.querySelectorAll("#ledger .agent-flow-row").length,
        ledgerStatuses: [...document.querySelectorAll(".agent-flow-status")].map((node) => node.textContent?.trim()),
        pulseDemo: document.querySelector(".home-hero-pulse .demo-tag")?.textContent?.trim() ?? null,
        cards: document.querySelectorAll(".service-card-preview").length,
        oldBanner: document.body.innerText.includes("The B20 protection suite"),
        oldEmoji: /[🚨🧪⚡💸🤖🛡️]/.test(document.querySelector(".home-page")?.textContent ?? ""),
        overflow: document.documentElement.scrollWidth > innerWidth + 1,
        headerOverlap: Boolean(brand && themeRect && !(brand.right <= themeRect.left || brand.left >= themeRect.right || brand.bottom <= themeRect.top || brand.top >= themeRect.bottom)),
        headerNetworks: document.querySelector(".site-header .brand-copy small")?.innerText.trim() ?? null,
        footerNetworks: document.querySelector(".footer-bottom span:last-child")?.innerText.trim() ?? null,
        themeSvg: Boolean(themeButton?.querySelector("svg")),
      };
    });

    await page.locator('input[type="search"]').fill("B20");
    await page.waitForTimeout(600);
    const query = await page.evaluate(() => ({
      url: `${location.pathname}${location.search}`,
      cards: document.querySelectorAll(".service-card-preview").length,
      meta: document.querySelector(".catalog-meta")?.textContent ?? "",
    }));

    const servicesResponse = await page.goto(`${BASE}/services`, { waitUntil: "networkidle", timeout: 90000 });
    const services = await page.evaluate(() => ({
      cards: [...document.querySelectorAll(".service-card-preview")].filter((element) => element.getClientRects().length > 0).length,
      totalCards: document.querySelectorAll(".service-card-preview").length,
      overflow: document.documentElement.scrollWidth > innerWidth + 1,
      title: document.querySelector("h1")?.textContent?.trim(),
    }));

    const queryResponse = await page.goto(`${BASE}/services?q=token%20verdict`, { waitUntil: "networkidle", timeout: 90000 });
    const queryPage = await page.evaluate(() => ({
      value: document.querySelector('input[type="search"]')?.value,
      cards: document.querySelectorAll(".service-card-preview").length,
      first: document.querySelector(".service-card-preview h2")?.textContent ?? null,
    }));

    report.push({
      theme,
      viewport: viewportName,
      homeStatus: response?.status() ?? null,
      errors,
      home,
      query,
      servicesStatus: servicesResponse?.status() ?? null,
      services,
      queryStatus: queryResponse?.status() ?? null,
      queryPage,
    });
    await page.close();
    await context.close();
  }
}

const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
const metaRequests = [];
page.on("request", (request) => {
  if (request.url().includes("/api/service-meta/")) metaRequests.push(request.url());
});
await page.goto(`${BASE}/`, { waitUntil: "networkidle", timeout: 90000 });
const resourcePaths = () => page.evaluate(() => performance.getEntriesByType("resource").map((entry) => new URL(entry.name).pathname.replace(/^\/_next\//, "")));
const initialResources = await resourcePaths();
const initialWalletChunks = lazyChunks.filter((file) => initialResources.some((resource) => resource.endsWith(file)));
await page.locator(".service-card-preview button", { hasText: "Open console" }).first().click();
await page.locator(".service-console-slot .card").first().waitFor({ state: "visible", timeout: 30000 });
await page.waitForTimeout(1000);
const afterResources = await resourcePaths();
const loadedWalletChunks = lazyChunks.filter((file) => afterResources.some((resource) => resource.endsWith(file)));
const lazy = {
  walletChunks: lazyChunks,
  loadedInitially: initialWalletChunks,
  loadedAfterOpen: loadedWalletChunks,
  initialResourceCount: initialResources.length,
  afterResourceCount: afterResources.length,
  metaRequests,
  consoleVisible: await page.locator(".service-console-slot .card").isVisible(),
};
await context.close();

const reduced = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
const reducedPage = await reduced.newPage();
await reducedPage.goto(`${BASE}/`, { waitUntil: "networkidle", timeout: 90000 });
const motion = await reducedPage.evaluate(() => ({
  packet: getComputedStyle(document.querySelector(".pulse-packet")).animationName,
  node: getComputedStyle(document.querySelector(".pulse-nodes circle")).animationName,
}));
await reduced.close();
await browser.close();

await writeFile(OUT, JSON.stringify({ pages: report, lazy, motion }, null, 2));
const failures = report.filter((entry) => {
  const home = entry.home;
  return entry.homeStatus !== 200 || entry.servicesStatus !== 200 || entry.queryStatus !== 200 ||
    entry.errors.length || home.overflow || home.headerOverlap || home.heroCtas !== 2 ||
    home.ledgerRows !== 4 || home.ledgerStatuses.join(",") !== "HTTP,402,SIGN,200" ||
    home.pulseDemo !== "Illustrative · demo" || home.cards > 6 || home.oldBanner || home.oldEmoji ||
    (home.headerNetworks?.toLowerCase() !== home.footerNetworks?.toLowerCase() && home.headerNetworks?.toLowerCase() !== "5 chains") ||
    !home.footerNetworks?.toLowerCase().includes("robinhood") || !home.themeSvg ||
    !entry.query.url.includes("q=B20") || entry.query.cards > 12 || entry.services.cards > 24 || entry.services.totalCards !== 250 ||
    entry.services.overflow || entry.queryPage.value !== "token verdict" || entry.queryPage.cards === 0 ||
    entry.queryPage.first !== "Token Verdict";
});
console.log(`Phase 2 checks: ${report.length}; failures: ${failures.length}`);
for (const failure of failures) console.log(failure.theme, failure.viewport, failure.home, failure.query, failure.services, failure.queryPage);
console.log("Lazy wallet chunks:", { total: lazyChunks.length, initially: initialWalletChunks.length, afterOpen: loadedWalletChunks.length, resources: `${initialResources.length} → ${afterResources.length}`, metaRequests: metaRequests.length });
console.log("Reduced motion:", motion);
if (failures.length || lazyChunks.length === 0 || initialWalletChunks.length !== 0 || loadedWalletChunks.length === 0 || !lazy.consoleVisible || metaRequests.length === 0 || motion.packet !== "none" || motion.node !== "none") {
  process.exitCode = 1;
}