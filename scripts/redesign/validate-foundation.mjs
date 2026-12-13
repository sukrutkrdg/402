import { chromium } from "playwright";
import { writeFile } from "node:fs/promises";
import path from "node:path";

const BASE = process.env.REDESIGN_BASE_URL || "http://localhost:3100";
const OUT = path.join(process.cwd(), "docs", "redesign", "phase1", "layout.json");
const pages = [
  ["design-system", "/design-system"],
  ["home", "/"],
  ["token-check", "/app"],
  ["agents", "/agents"],
];

const browser = await chromium.launch();
const report = [];
for (const theme of ["dark", "light"]) {
  for (const [viewportName, viewport] of [["desktop", { width: 1440, height: 1000 }], ["mobile", { width: 390, height: 844 }], ["mobile-360", { width: 360, height: 800 }]]) {
    const context = await browser.newContext({ viewport, colorScheme: theme });
    for (const [name, route] of pages) {
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript((value) => {
        try { localStorage.setItem("theme", value); } catch {}
      }, theme);
      const response = await page.goto(`${BASE}${route}`, { waitUntil: "domcontentloaded", timeout: 60000 });
      await page.waitForTimeout(900);
      const metrics = await page.evaluate(() => {
        const doc = document.documentElement;
        const verdictCards = [...document.querySelectorAll(".verdict-result")].map((card) => {
          const hero = card.querySelector(".verdict-hero");
          const badge = card.querySelector(".verdict-badge");
          const cardRect = card.getBoundingClientRect();
          const heroRect = hero?.getBoundingClientRect();
          const badgeRect = badge?.getBoundingClientRect();
          return {
            text: hero?.textContent?.trim(),
            contained: Boolean(heroRect && heroRect.left >= cardRect.left && heroRect.right <= cardRect.right),
            headOverlap: Boolean(heroRect && badgeRect && !(heroRect.bottom <= badgeRect.top || heroRect.top >= badgeRect.bottom || heroRect.right <= badgeRect.left || heroRect.left >= badgeRect.right)),
          };
        });
        const themeButton = document.querySelector('.site-header button[aria-label^="Theme:"]');
        const brandRect = document.querySelector(".brand-link")?.getBoundingClientRect();
        const themeRect = themeButton?.getBoundingClientRect();
        return {
          status: document.title,
          viewportWidth: window.innerWidth,
          documentWidth: doc.scrollWidth,
          horizontalOverflow: doc.scrollWidth > window.innerWidth + 1,
          headerOverlap: Boolean(brandRect && themeRect && !(brandRect.right <= themeRect.left || brandRect.left >= themeRect.right || brandRect.bottom <= themeRect.top || brandRect.top >= themeRect.bottom)),
          headerNetworks: document.querySelector(".site-header .brand-copy small")?.innerText.trim() ?? null,
          footerNetworks: document.querySelector(".footer-bottom span:last-child")?.innerText.trim() ?? null,
          themeControl: {
            label: themeButton?.getAttribute("aria-label") ?? null,
            hasSvg: Boolean(themeButton?.querySelector("svg")),
            text: themeButton?.textContent?.trim() ?? "",
          },
          agentFlowRows: document.querySelectorAll(".agent-flow-row").length,
          pulseDemoLabel: document.querySelector(".demo-tag")?.textContent?.trim() ?? null,
          verdictCards,
        };
      });
      report.push({ theme, viewport: viewportName, page: name, httpStatus: response?.status() ?? null, errors, ...metrics });
      await page.close();
    }
    await context.close();
  }
}

const mobile = await browser.newContext({ viewport: { width: 390, height: 844 } });
const mobilePage = await mobile.newPage();
await mobilePage.goto(`${BASE}/`, { waitUntil: "domcontentloaded", timeout: 60000 });
await mobilePage.getByRole("button", { name: "Toggle navigation menu" }).click();
await mobilePage.locator(".mobile-nav-panel").waitFor({ state: "visible" });
const mobileNav = {
  open: await mobilePage.locator(".mobile-nav-panel").isVisible(),
  bodyOverflow: await mobilePage.evaluate(() => document.body.style.overflow),
  links: await mobilePage.locator(".mobile-nav-link").count(),
};
await mobilePage.keyboard.press("Escape");
await mobilePage.locator(".mobile-nav-panel").waitFor({ state: "hidden" });
mobileNav.escapeCloses = !(await mobilePage.locator(".mobile-nav-panel").isVisible());
await mobile.close();

const reduced = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
const reducedPage = await reduced.newPage();
await reducedPage.goto(`${BASE}/design-system`, { waitUntil: "domcontentloaded", timeout: 60000 });
await reducedPage.locator(".pulse-packet").waitFor({ state: "attached" });
const motion = await reducedPage.evaluate(() => ({
  packet: getComputedStyle(document.querySelector(".pulse-packet")).animationName,
  node: getComputedStyle(document.querySelector(".pulse-nodes circle")).animationName,
}));
await reduced.close();
await browser.close();

await writeFile(OUT, JSON.stringify({ pages: report, mobileNav, motion }, null, 2));
const failures = report.filter((entry) => entry.httpStatus !== 200 || entry.errors.length || entry.horizontalOverflow || entry.headerOverlap || (entry.headerNetworks?.toLowerCase() !== entry.footerNetworks?.toLowerCase() && entry.headerNetworks?.toLowerCase() !== "5 chains") || !entry.footerNetworks?.toLowerCase().includes("robinhood") || !entry.themeControl.hasSvg || entry.themeControl.text || entry.verdictCards.some((card) => !card.contained || card.headOverlap));
console.log(`Layout checks: ${report.length}; failures: ${failures.length}`);
for (const failure of failures) console.log(failure.theme, failure.viewport, failure.page, failure.httpStatus, failure.errors, { overflow: failure.horizontalOverflow, headerOverlap: failure.headerOverlap, headerNetworks: failure.headerNetworks, footerNetworks: failure.footerNetworks }, failure.verdictCards);
console.log("Mobile nav:", mobileNav);
console.log("Reduced motion:", motion);
if (failures.length || !mobileNav.open || mobileNav.bodyOverflow !== "hidden" || mobileNav.links < 15 || !mobileNav.escapeCloses || motion.packet !== "none" || motion.node !== "none") {
  process.exitCode = 1;
}