#!/usr/bin/env node
/**
 * Base Token Safety Report — scans the newest token launches on Base and counts
 * how many carry a sell trap or an owner "sell switch".
 *
 *   node scripts/base-safety-report.mjs [--source top|new] [--pages 10] [--out <dir>]
 *
 * Sources (free, no keys):
 *   - GeckoTerminal /networks/base/new_pools (20 pools a page, newest first)
 *   - GoPlus token_security on chain 8453, one address per call
 *
 * Writes <out>/report.json (every row, as read) and <out>/report.md (summary).
 * Categories match what safe-swap acts on (src/lib/safe-swap.ts SELL_SWITCH_FLAGS):
 *   trap        honeypot, can't sell full balance, or sell tax >= 30%
 *   sellSwitch  owner can still raise tax / pause / blacklist / edit balances / reclaim
 *   noData      GoPlus has no row yet (very new tokens) — reported, never counted as clean
 * Nothing here is a verdict that a token is a scam: it is GoPlus data at scan time.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const arg = (k, d) => {
  const i = args.indexOf(k);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const PAGES = Math.min(10, Math.max(1, Number(arg("--pages", "10"))));
const OUT = arg("--out", "report-out");
const SOURCE = arg("--source", "top"); // top = most-traded pools (24h volume), new = newest pools
const POOLS_URL = (p) => SOURCE === "new"
  ? `https://api.geckoterminal.com/api/v2/networks/base/new_pools?page=${p}`
  : `https://api.geckoterminal.com/api/v2/networks/base/pools?sort=h24_volume_usd_desc&page=${p}`;

const SELL_SWITCH = [
  "slippage_modifiable", "personal_slippage_modifiable", "transfer_pausable", "is_blacklisted",
  "cannot_sell_all", "anti_whale_modifiable", "owner_change_balance", "hidden_owner", "can_take_back_ownership",
];
const QUOTES = new Set([
  "0x4200000000000000000000000000000000000006", // WETH
  "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", // USDC
  "0xfde4c96c8593536e31f229ea8f37b2ada2699bb2", // USDT
  "0x50c5725949a6f0c72e6c4a641f24049a917db0cb", // DAI
]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t = (v) => v === 1 || v === "1" || v === true;
const num = (v) => {
  const x = parseFloat(String(v ?? ""));
  return Number.isFinite(x) ? x : null;
};

async function getJson(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15000) });
      if (r.status === 429) { await sleep(8000 * (i + 1)); continue; }
      if (!r.ok) return null;
      return await r.json();
    } catch {
      await sleep(1500);
    }
  }
  return null;
}

// 1. Newest pools → unique launched tokens.
const tokens = new Map();
let oldest = null, newest = null;
for (let p = 1; p <= PAGES; p++) {
  const j = await getJson(POOLS_URL(p), 6);
  if (!j?.data?.length) break;
  for (const pool of j.data) {
    const a = pool.attributes || {};
    const rel = pool.relationships || {};
    let addr = (rel.base_token?.data?.id || "").replace(/^base_/, "").toLowerCase();
    const parts = String(a.name || "").split(" / ");
    let poolSymbol = parts[0] || null;
    if (QUOTES.has(addr)) { addr = (rel.quote_token?.data?.id || "").replace(/^base_/, "").toLowerCase(); poolSymbol = parts[1] || null; }
    if (!/^0x[0-9a-f]{40}$/.test(addr) || QUOTES.has(addr) || tokens.has(addr)) continue;
    const created = a.pool_created_at || null;
    if (created) {
      if (!oldest || created < oldest) oldest = created;
      if (!newest || created > newest) newest = created;
    }
    tokens.set(addr, { token: addr, poolSymbol, pool: a.name || null, created, liquidityUsd: num(a.reserve_in_usd), volume24hUsd: num(a.volume_usd?.h24), dex: rel.dex?.data?.id || null });
  }
  await sleep(6000); // GeckoTerminal free tier is strict in practice; 429s back off above
}
console.error(`pools scanned → ${tokens.size} unique tokens (${oldest} … ${newest})`);

// 2. GoPlus, one token per call.
const rows = [];
let i = 0;
let goplusFailed = 0;
for (const row of tokens.values()) {
  i++;
  // GoPlus answers 200 with a non-1 code when rate-limited: retry those, so a limit is never reported as "no data".
  let j = null;
  for (let k = 0; k < 5; k++) {
    j = await getJson(`https://api.gopluslabs.io/api/v1/token_security/8453?contract_addresses=${row.token}`);
    if (j && j.result && Object.keys(j.result[row.token] || {}).length) break; // code 1 = full, 3 = partial; both carry data
    if (j && j.code !== 4029 && k >= 1) break; // answered twice with no row and no rate limit: genuinely no data yet
    j = null;
    await sleep(8000 * (k + 1));
  }
  if (!j) goplusFailed++;
  const gp = j?.result?.[row.token];
  if (!gp || !Object.keys(gp).length) {
    rows.push({ ...row, status: j ? "noData" : "error" });
  } else {
    const sellTax = num(gp.sell_tax) !== null ? Math.round(num(gp.sell_tax) * 100) : null;
    const buyTax = num(gp.buy_tax) !== null ? Math.round(num(gp.buy_tax) * 100) : null;
    const trapReasons = [];
    if (t(gp.is_honeypot)) trapReasons.push("honeypot");
    if (t(gp.cannot_sell_all)) trapReasons.push("cannot_sell_all");
    if (sellTax !== null && sellTax >= 30) trapReasons.push(`sell_tax_${sellTax}`);
    const switches = SELL_SWITCH.filter((f) => t(gp[f]));
    const other = ["is_mintable", "is_proxy", "external_call", "trading_cooldown"].filter((f) => t(gp[f]));
    const status = trapReasons.length ? "trap" : switches.length ? "sellSwitch" : "clear";
    rows.push({ ...row, symbol: gp.token_symbol || null, status, trapReasons, switches, other, sellTax, buyTax,
      ownerRenounced: /^0x0{40}$/.test(gp.owner_address || "") || gp.owner_address === "", openSource: t(gp.is_open_source) });
  }
  if (i % 20 === 0) console.error(`  goplus ${i}/${tokens.size}`);
  await sleep(1100);
}

// 3. Summary.
const count = (f) => rows.filter(f).length;
const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : 0);
const checked = rows.filter((r) => r.status !== "noData" && r.status !== "error");
const liquid = checked.filter((r) => (r.liquidityUsd ?? 0) >= 1000);
const flagCounts = {};
for (const r of checked) for (const f of [...(r.trapReasons || []), ...(r.switches || [])]) {
  const k = f.startsWith("sell_tax_") ? "sell_tax_>=30" : f;
  flagCounts[k] = (flagCounts[k] || 0) + 1;
}
const summary = {
  generatedAt: new Date().toISOString(),
  source: SOURCE,
  window: { oldestPool: oldest, newestPool: newest },
  launches: rows.length,
  checked: checked.length,
  noData: count((r) => r.status === "noData"),
  trap: count((r) => r.status === "trap"),
  sellSwitch: count((r) => r.status === "sellSwitch"),
  clear: count((r) => r.status === "clear"),
  refusedBySafeSwapRule: count((r) => r.status === "trap" || r.status === "sellSwitch"),
  liquid: {
    min: 1000, checked: liquid.length,
    trap: liquid.filter((r) => r.status === "trap").length,
    sellSwitch: liquid.filter((r) => r.status === "sellSwitch").length,
  },
  goplusFailed,
  copycats: (() => {
    const norm = (x) => String(x || "").replace(/[^\p{L}\p{N}]/gu, "").toUpperCase();
    const g = {};
    for (const r of rows) { const k = norm(r.symbol || r.poolSymbol); if (k) (g[k] ||= []).push(r.token); }
    return Object.fromEntries(Object.entries(g).filter(([, v]) => v.length > 1).map(([k, v]) => [k, v.length]).sort((a, b) => b[1] - a[1]));
  })(),
  flagCounts: Object.fromEntries(Object.entries(flagCounts).sort((a, b) => b[1] - a[1])),
};
summary.pct = {
  trap: pct(summary.trap, summary.checked),
  sellSwitch: pct(summary.sellSwitch, summary.checked),
  refused: pct(summary.refusedBySafeSwapRule, summary.checked),
  clear: pct(summary.clear, summary.checked),
  liquidRefused: pct(summary.liquid.trap + summary.liquid.sellSwitch, summary.liquid.checked),
};

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, "report.json"), JSON.stringify({ summary, rows }, null, 2));
const md = [
  `# Base Token Safety Report — ${summary.generatedAt.slice(0, 10)}`,
  ``,
  `Source: ${SOURCE === "new" ? `newest pools, created ${oldest} → ${newest}` : "most-traded Base pools by 24h volume"} (GeckoTerminal, ${PAGES} pages).`,
  `Tokens: ${summary.launches} · checked by GoPlus: ${summary.checked} · no data yet: ${summary.noData} · GoPlus failed: ${summary.goplusFailed}`,
  `Same ticker on several addresses: ${Object.entries(summary.copycats).map(([k, v]) => `${k} ×${v}`).join(", ") || "none"}`,
  ``,
  `| Result | Tokens | Share of checked |`,
  `|---|---|---|`,
  `| Sell trap (honeypot / can't sell all / sell tax ≥30%) | ${summary.trap} | ${summary.pct.trap}% |`,
  `| Owner sell switch (tax / pause / blacklist / balance edit) | ${summary.sellSwitch} | ${summary.pct.sellSwitch}% |`,
  `| **Refused by safe-swap's sell rule** | **${summary.refusedBySafeSwapRule}** | **${summary.pct.refused}%** |`,
  `| No sell flag | ${summary.clear} | ${summary.pct.clear}% |`,
  ``,
  `With ≥ $1k liquidity: ${summary.liquid.checked} checked, ${summary.liquid.trap + summary.liquid.sellSwitch} refused (${summary.pct.liquidRefused}%).`,
  ``,
  `Flag counts: ${Object.entries(summary.flagCounts).map(([k, v]) => `${k} ${v}`).join(", ")}`,
  ``,
  `GoPlus data at scan time; not a verdict that any token is a scam.`,
].join("\n");
writeFileSync(join(OUT, "report.md"), md);
console.log(md);
