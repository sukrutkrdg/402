import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";

const BASE = process.env.REDESIGN_BASE_URL || "http://localhost:3100";
const BEFORE_BYTES = Number(process.env.BEFORE_SERVICES_HTML_BYTES || 128548);
const OUT = path.join(process.cwd(), "docs", "redesign", "phase2", "seo-html.json");

function curl(url) {
  return execFileSync("curl", ["-sS", url], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
}

function decodeEntities(value) {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'");
}

const catalog = JSON.parse(curl(`${BASE}/api/catalog`));
const html = curl(`${BASE}/services`);
const text = decodeEntities(html.replace(/<!--[\s\S]*?-->/g, ""));
const names = catalog.services.map((service) => service.name);
const missing = names.filter((name) => !text.includes(name));
const missingDescriptions = catalog.services.filter((service) => !text.includes(service.description)).map((service) => service.id);
const missingEndpoints = catalog.services.filter((service) => !text.includes(`/api/x402/${service.id}`)).map((service) => service.id);
const cards = (html.match(/class="[^"]*service-card-preview/g) || []).length;
const htmlBytes = Buffer.byteLength(html);
const result = {
  url: `${BASE}/services`,
  serviceCount: names.length,
  namesFound: names.length - missing.length,
  descriptionsFound: names.length - missingDescriptions.length,
  endpointsFound: names.length - missingEndpoints.length,
  cardsInHtml: cards,
  missing,
  missingDescriptions,
  missingEndpoints,
  beforeHtmlBytes: BEFORE_BYTES,
  htmlBytes,
  deltaBytes: htmlBytes - BEFORE_BYTES,
  deltaPercent: +(((htmlBytes - BEFORE_BYTES) / BEFORE_BYTES) * 100).toFixed(1),
};

await writeFile(OUT, JSON.stringify(result, null, 2));
console.log(`Services in catalog: ${result.serviceCount}`);
console.log(`Names found in /services HTML: ${result.namesFound}`);
console.log(`Descriptions found: ${result.descriptionsFound}`);
console.log(`Endpoints found: ${result.endpointsFound}`);
console.log(`Service cards in HTML: ${result.cardsInHtml}`);
console.log(`HTML bytes: ${result.htmlBytes} (before ${result.beforeHtmlBytes}, delta ${result.deltaBytes >= 0 ? "+" : ""}${result.deltaBytes} / ${result.deltaPercent >= 0 ? "+" : ""}${result.deltaPercent}%)`);
if (missing.length) console.log("Missing names:", missing);
if (missingDescriptions.length) console.log("Missing descriptions:", missingDescriptions);
if (missingEndpoints.length) console.log("Missing endpoints:", missingEndpoints);
if (missing.length || missingDescriptions.length || missingEndpoints.length || cards < names.length) process.exitCode = 1;