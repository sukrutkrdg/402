/**
 * Our own daily sample for the verdict record (/accuracy).
 *
 * Paid verdicts alone are far too few to say how good the verdicts are. Once a day we run the
 * same token-verdict our customers buy on a few Base tokens and record the answer, to be
 * measured later like any other. It posts nothing, signs nothing on-chain and costs nothing.
 *
 * The selection must not flatter us, so it is a fixed rule, published on the page: tokens in
 * the order GeckoTerminal lists them, with at least $5,000 of liquidity, not recorded before.
 * New pools show whether we spot the bad ones, trending pools whether we cry wolf. What the
 * verdict says never decides whether it is recorded; only an UNKNOWN is skipped, because it
 * is a refusal (customers get that money back), not a judgement.
 */
import "server-only";
import { kvMode } from "./kv-budget";
import { tokenVerdict } from "./token-verdict";
import { listVerdictsChecked, recordVerdict } from "./verdict-ledger";

export const SAMPLE_MIN_LIQUIDITY_USD = 5_000;
export const SAMPLE_PER_FEED = 6;
const FEEDS = [
  { path: "new_pools", pages: 3 },
  { path: "trending_pools", pages: 1 },
];
const BUDGET_MS = 200_000;
const PAUSE_MS = process.env.VITEST ? 0 : 4_000;

/** Token addresses of one feed, in its own order, that are liquid enough to measure. */
async function feedTokens(path: string, pages: number): Promise<string[]> {
  const out: string[] = [];
  for (let page = 1; page <= pages; page++) {
    try {
      const r = await fetch(`https://api.geckoterminal.com/api/v2/networks/base/${path}?page=${page}`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) continue;
      const j = (await r.json()) as { data?: { attributes?: { reserve_in_usd?: string }; relationships?: { base_token?: { data?: { id?: string } } } }[] };
      for (const p of j.data ?? []) {
        const address = String(p.relationships?.base_token?.data?.id ?? "").split("_")[1] ?? "";
        if (/^0x[0-9a-fA-F]{40}$/.test(address) && Number(p.attributes?.reserve_in_usd) >= SAMPLE_MIN_LIQUIDITY_USD) out.push(address.toLowerCase());
      }
    } catch {
      /* the other pages and feeds still count */
    }
  }
  return out;
}

export async function sampleVerdicts(): Promise<{ picked: number; recorded: number; unknown: number; failed: number; skipped?: string }> {
  const result = { picked: 0, recorded: 0, unknown: 0, failed: 0 };
  if (kvMode() !== "normal") return { ...result, skipped: "saving database quota" };
  const known = await listVerdictsChecked();
  if (!known) return { ...result, skipped: "verdict record unreadable" };
  const seen = new Set(known.filter((e) => e.chain === "base").map((e) => e.address.toLowerCase()));

  // One at a time with a pause: the free upstreams limit bursts, and paying callers share them.
  for (const { path, pages } of FEEDS) {
    const until = Date.now() + BUDGET_MS / FEEDS.length;
    let taken = 0;
    for (const address of await feedTokens(path, pages)) {
      if (taken >= SAMPLE_PER_FEED || Date.now() > until) break;
      if (seen.has(address)) continue;
      seen.add(address);
      if (result.picked++) await new Promise((done) => setTimeout(done, PAUSE_MS));
      try {
        const v = await tokenVerdict({ address });
        // The next token takes its place, so unanswerable ones cannot fill the day.
        if (v.verdict === "UNKNOWN") {
          result.unknown++;
          continue;
        }
        await recordVerdict({ at: new Date().toISOString(), service: "token-verdict", chain: "base", address: v.address, verdict: v.verdict, confidence: v.confidence, source: "sample", reason: v.reasons[0] ?? null });
        result.recorded++;
        taken++;
      } catch {
        result.failed++;
      }
    }
  }
  return result;
}
