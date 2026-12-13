import { chromium } from "playwright";
import { writeFile, mkdir } from "node:fs/promises";
import path from "node:path";

const BASE = process.env.REDESIGN_BASE_URL || "http://localhost:3100";
const OUT = path.join(process.cwd(), "docs", "redesign", "phase1", "contrast.json");
const pages = [
  ["design-system", "/design-system"],
  ["home", "/"],
  ["token-check", "/app"],
  ["agents", "/agents"],
  ["credits", "/credits"],
];
const selectors = [
  "body",
  ".design-system-intro p",
  ".section-eyebrow",
  ".section-heading p",
  ".label",
  ".brand-copy strong",
  ".brand-copy small",
  ".nav-trigger",
  ".pulse-head",
  ".agent-flow-head",
  ".agent-flow-row p",
  ".verdict-badge",
  ".verdict-hero",
  ".demo-tag",
  ".stat-value",
  ".stat-hint",
  ".field label",
  ".field-hint",
  ".pill",
  ".badge",
  ".code-block-head",
  ".tab-list button",
  ".footer-grid h2",
  ".footer-grid nav a",
  ".footer-bottom",
  ".btn-primary",
  ".btn-secondary",
  ".btn-ghost",
];
const shellSelectors = [
  "body",
  ".section-eyebrow",
  ".section-heading p",
  ".label",
  ".brand-copy strong",
  ".brand-copy small",
  ".nav-trigger",
  ".footer-grid h2",
  ".footer-grid nav a",
  ".footer-bottom",
];

function channel(value) {
  const n = Number(value) / 255;
  return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
}
function luminance([r, g, b]) {
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}
function ratio(a, b) {
  const l1 = luminance(a);
  const l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
function composite(fg, bg) {
  const a = fg[3] + bg[3] * (1 - fg[3]);
  if (!a) return [255, 255, 255, 1];
  return [0, 1, 2].map((i) => (fg[i] * fg[3] + bg[i] * bg[3] * (1 - fg[3])) / a).concat(a);
}

const browser = await chromium.launch();
const report = [];
for (const theme of ["dark", "light"]) {
  for (const [viewportName, viewport] of [["desktop", { width: 1440, height: 1000 }], ["mobile", { width: 390, height: 844 }]]) {
    const context = await browser.newContext({ viewport, colorScheme: theme });
    for (const [routeName, route] of pages) {
      const page = await context.newPage();
      await page.addInitScript((value) => {
        try { localStorage.setItem("theme", value); } catch {}
      }, theme);
      await page.goto(`${BASE}${route}`, { waitUntil: "domcontentloaded", timeout: 60000 });
      await page.waitForTimeout(700);
      for (const selector of routeName === "design-system" ? selectors : shellSelectors) {
        const samples = await page.locator(selector).evaluateAll((elements) =>
          elements
            .filter((element) => element.getClientRects().length > 0)
            .slice(0, 12)
            .map((element) => {
              const rgba = (value) => {
                const canvas = document.createElement("canvas");
                canvas.width = 1;
                canvas.height = 1;
                const ctx = canvas.getContext("2d");
                if (!ctx) return [0, 0, 0, 1];
                ctx.clearRect(0, 0, 1, 1);
                ctx.fillStyle = value;
                ctx.fillRect(0, 0, 1, 1);
                const d = ctx.getImageData(0, 0, 1, 1).data;
                return [d[0], d[1], d[2], d[3] / 255];
              };
              const style = getComputedStyle(element);
              const chain = [];
              let node = element;
              while (node) {
                const bg = getComputedStyle(node).backgroundColor;
                if (bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") chain.push(rgba(bg));
                node = node.parentElement;
              }
              return {
                text: (element.textContent || "").trim().replace(/\s+/g, " ").slice(0, 50),
                color: rgba(style.color),
                backgrounds: chain,
                fontSize: style.fontSize,
                fontWeight: style.fontWeight,
              };
            }),
        );
        for (const sample of samples) {
          if (!sample.text) continue;
          let bg = [255, 255, 255, 1];
          for (const value of sample.backgrounds.reverse()) bg = composite(value, bg);
          const fg = composite(sample.color, bg);
          const score = ratio(fg, bg);
          report.push({ theme, viewport: viewportName, route: routeName, selector, ...sample, ratio: +score.toFixed(2) });
        }
      }
      await page.close();
    }
    await context.close();
  }
}
await browser.close();
await mkdir(path.dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify(report, null, 2));
const failures = report.filter((r) => r.ratio < 4.5);
console.log(`Contrast samples: ${report.length}; below AA: ${failures.length}`);
for (const f of failures.slice(0, 30)) console.log(f.theme, f.viewport, f.route, f.selector, f.ratio, f.text, f.color, f.backgrounds.join(" | "));
process.exitCode = failures.length ? 1 : 0;