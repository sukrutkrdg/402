import { describe, it, expect } from "vitest";
import { evmTableServices } from "./helpers/evm-table";
import { readFileSync, readdirSync } from "node:fs";
import { exampleInputFor } from "../src/lib/discovery-examples";
import { priceCents } from "../src/lib/price";
import { INDEX_FRESH_SECONDS, indexFreshKey } from "../src/lib/index-freshness";

/**
 * The index-refresh cron is the only scheduled thing in this project that spends
 * money, so what is worth locking is the ceiling and the input — not the
 * behaviour, which is one paid call in a loop.
 *
 * Its previous parameter map handed the USDC contract to every address-shaped
 * field. Against the B20 endpoints that produces "not a B20 token", an error
 * settles nothing, and a call that settles nothing indexes nothing — so the run
 * would have burned the wallet on calls that bought exactly zero listings.
 */
const cron = readFileSync(new URL("../src/app/api/cron/index-all/route.ts", import.meta.url), "utf8");
const paid = readFileSync(new URL("../src/app/api/x402/[service]/route.ts", import.meta.url), "utf8");
const vercel = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8")) as {
  crons: { path: string; schedule: string }[];
};

function services(): { id: string; category: string; price: string; params: { name: string; label: string; placeholder: string; required?: boolean }[] }[] {
  const dir = new URL("../src/lib/catalog/", import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith(".ts") && f !== "types.ts" && f !== "index.ts");
  const out: ReturnType<typeof services> = [];
  for (const file of files) {
    const src = readFileSync(new URL(file, dir), "utf8");
    for (const chunk of src.split(/\r?\n {2}\{\r?\n/).slice(1)) {
      const body = chunk.split(/\r?\n {2}\},?\r?\n/)[0];
      const id = body.match(/^\s*id:\s*"([\w-]+)",/m)?.[1];
      const category = body.match(/^\s*category:\s*"([^"]+)"/m)?.[1];
      const price = body.match(/^\s*price:\s*"([^"]+)"/m)?.[1];
      if (!id || !category || !price || /^\s*\/\//.test(body)) continue;
      const params = [...body.matchAll(/\{[^{}]*\bname:\s*"(\w+)"[^{}]*\}/g)].map((m) => ({
        name: m[1],
        label: m[0].match(/label:\s*"([^"]*)"/)?.[1] ?? "",
        placeholder: m[0].match(/placeholder:\s*"([^"]*)"/)?.[1] ?? "",
        required: /required:\s*true/.test(m[0]),
      }));
      out.push({ id, category, price, params });
    }
  }
  // The table-built EVM arm (catalog/evm.ts) has no literal entries to parse.
  for (const t of evmTableServices()) if (!t.hidden) out.push(t);
  return out;
}

describe("index refresh spends inside a ceiling", () => {
  it("caps both the call count and the money per run", () => {
    const perRun = Number(cron.match(/MAX_PER_RUN = (\d+)/)?.[1]);
    const capCents = Number(cron.match(/MAX_SPEND_CENTS = (\d+)/)?.[1]);
    expect(perRun).toBeGreaterThan(0);
    expect(capCents).toBeGreaterThan(0);
    expect(capCents, "a daily cap this large is a wallet drain, not a refresh").toBeLessThanOrEqual(100);
    // The spend check must run BEFORE the payment, not be a report afterwards.
    expect(cron).toMatch(/const overCap = !exempt && spent \+ cents > MAX_SPEND_CENTS;/);
    expect(cron).toMatch(/if \(settled >= MAX_PER_RUN \|\| attempts >= MAX_ATTEMPTS \|\| overCap \|\| /);
    // `&& spent > 0` is deliberate, not a slip: a price above the whole per-run
    // budget used to be deferred at spent = 0 on every run, forever, which
    // quietly excluded both $0.75 reports from keepalive entirely. See
    // test/cron-spend-cap.test.ts. Worst case is still cap + one price.
  });

  it("still obeys the global spend kill-switch", () => {
    expect(cron).toMatch(/if \(!getConfig\(\)\.enableBuyer\)/);
  });

  it("buys only the smallest credit pack, never the listed one", () => {
    // Skipped until 2027-01-01, which left the one listing nothing would ever renew.
    expect(cron).toMatch(/s\.id === "buy-credits" \? "0\.25" : null/);
  });

  it("uses the published example, not a guessed parameter map", () => {
    expect(cron).toMatch(/exampleInputFor\(s\)/);
    expect(cron, "the old USDC-for-everything map must be gone").not.toMatch(/function sample\(/);
  });

  it("a real customer payment counts as a refresh", () => {
    // This is what makes the bill fall as demand rises: an endpoint someone
    // actually bought is already inside the window and must not be paid for.
    expect(paid).toMatch(/kvSet\(indexFreshKey\(service\.id\), "1", INDEX_FRESH_SECONDS\)/);
    expect(indexFreshKey("token-risk")).toBe("idx:token-risk");
    // Comfortably inside the index's ~30-day window, so one missed run is safe.
    expect(INDEX_FRESH_SECONDS).toBeLessThan(30 * 24 * 3600);
    expect(INDEX_FRESH_SECONDS).toBeGreaterThan(7 * 24 * 3600);
  });

  it("is actually scheduled", () => {
    const job = vercel.crons.find((c) => c.path === "/api/cron/index-all");
    expect(job, "the cron exists but nothing runs it — the state this was in for months").toBeDefined();
    expect(job!.schedule).toMatch(/^\S+ \S+ \S+ \S+ \S+$/);
  });

  it("every service it would pay for has a runnable example", () => {
    // A service whose declared example cannot fill its required params is one
    // the cron cannot refresh AND an agent cannot call. Same defect, two costs.
    const broken: string[] = [];
    for (const s of services()) {
      const ex = exampleInputFor(s) ?? {};
      const missing = s.params.filter((p) => p.required && !ex[p.name]).map((p) => p.name);
      if (missing.length) broken.push(`${s.id} (${missing.join(",")})`);
    }
    expect(broken, `no runnable example: ${broken.join("; ")}`).toEqual([]);
  });

  it("a full sweep of the catalog stays affordable", () => {
    // The number worth knowing before scheduling anything: what it costs if
    // literally nothing sells and every listing needs refreshing. Mirrors what
    // the cron actually pays for — buy-credits is skipped, and at $5.00 it would
    // otherwise be half the bill on its own.
    const payable = services().filter((s) => s.id !== "buy-credits");
    const total = payable.reduce((n, s) => n + priceCents(s.price), 0);
    // $8.15 since 2026-10-14: $7.98 of catalogue plus pre-trade-bundle ($0.15);
    // $8.21 since 2026-10-17 with stock-fair-value ($0.02) and stock-collateral-risk ($0.04).
    // $8.24 since 2026-11-18 with token-verdict ($0.03), the focused SAFE/CAUTION/AVOID hero.
    // $8.27 since 2026-11-19 with oracle-staleness ($0.03), the BaseTime oracle-freshness check.
    // $8.30 since 2026-11-19 with sol-token-verdict ($0.03), the hero on Solana (SPL).
    // $8.45 since 2026-11-20 with the Solana safety suite: sol-pre-trade-gate ($0.04),
    // sol-token-risk/sellability/lp-check/liquidity ($0.02 each), sol-holder-concentration
    // ($0.03) and sol-price ($0.01) — the services Solana trading agents call every trade.
    // $8.53 since 2026-11-20 with the Arbitrum arm: arb-token-verdict ($0.03),
    // arb-sellability ($0.02), arb-token-risk ($0.02) — token-safety on the biggest EVM L2.
    // $8.60 since 2026-11-20 with sol-pre-trade-bundle ($0.05, whole stack one call)
    // and sol-new-pairs ($0.02, the fresh-launch feed sniper bots watch).
    // $8.66 since 2026-11-20 with sol-safe-launches ($0.06, the fresh-launch feed
    // with a built-in clean/risky/danger screen — the ax1.vc-style poll product).
    // $8.662 since 2026-11-25 with log-analyze ($0.002, self-hosted vLLM log triage).
    // $8.68 since 2026-11-27 with rh-stock-verify ($0.02, Robinhood Chain
    // tokenized-stock authenticity — early-mover on chain 4663).
    // $8.70 since 2026-11-27 with rh-stock-price ($0.02, on-chain price/liquidity).
    // $8.78 since 2026-11-27 with rh-stock-peg ($0.03, on-chain vs real-equity
    // de-peg) and rh-stock-bundle ($0.05, authenticity+price+peg+liquidity one call).
    // $8.86 since 2026-12-16 with safe-swap ($0.04) and sol-safe-swap ($0.04): check, then swap.
    // $8.92 since 2026-12-18 with stock-safe-swap ($0.05): check, then trade a Coinbase tokenized stock.
    // $8.96 since 2026-12-18 with arb-safe-swap ($0.04): safe-swap on Arbitrum (0x + LCX Liberty DEX).
    // $9.24 since 2026-12-22 with the EVM chain table: eth-/op-/bsc-/polygon- token-verdict ($0.03)
    // and safe-swap ($0.04) — safe-swap on Ethereum, Optimism, BNB Chain and Polygon.
    // $9.52 since 2026-12-22 with EVM batch 2 (avax-/linea-/unichain-/sonic-, +$0.28).
    // $9.73 since 2026-12-22 with EVM batch 3 (scroll-/bera-/world-, +$0.21).
    // $9.76 since 2026-12-23 with stock-liquidity-map ($0.02) and incentive-check ($0.01).
    // $9.83 since 2026-12-24 with Robinhood Chain rh-token-verdict ($0.03) + rh-safe-swap ($0.04).
    // .86 since 2026-12-24 with sol-stablecoin-accept-check ($0.03); stablecoin-peg cut to $0.003.
    // $9.90 since 2026-12-24 with stable-swap ($0.04).
    // $9.93 since 2026-12-25 with honeypot-check ($0.03, token-verdict under the searched name).
    // $9.96 since 2026-12-29 with safe-earn ($0.03).
    // $9.99 since 2026-12-29 with sol-wallet-audit ($0.03).
    // Raise it only for a listed service, never to absorb drift.
    expect(total / 100, `worst-case cycle is ${(total / 100).toFixed(2)}`).toBeLessThan(10.02);
    // And the daily cap must be able to clear that inside one 21-day cycle, or
    // the refresh silently falls behind the window it exists to stay inside.
    const capCents = Number(cron.match(/MAX_SPEND_CENTS = (\d+)/)?.[1]);
    expect(capCents * 21).toBeGreaterThan(total);
  });
});
