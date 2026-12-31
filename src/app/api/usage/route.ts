/** Per-service usage analytics — OWNER ONLY (STATS_TOKEN gated). */

import { NextRequest, NextResponse } from "next/server";
import { getConfig } from "@/lib/config";
import { getUsage, srcHash } from "@/lib/usage";
import { kvGetNumber, kvSoftBudgetExceeded } from "@/lib/kv";
import { SERVICES } from "@/lib/services";
import { safeEqual } from "@/lib/secure";
import { clientIp } from "@/lib/rate-limit";
import { creditsLedger } from "@/lib/credits";
import { nearRailLedger, nearOpenOrders } from "@/lib/near-intents";
import { nearSwapBook } from "@/lib/near-swap-ledger";

export const dynamic = "force-dynamic";
export const maxDuration = 30; // headroom for the per-service KV reads

export async function GET(req: NextRequest) {
  const cfg = getConfig();
  // Header only — never accept the token in the query string (it leaks into logs).
  const provided = req.headers.get("x-stats-token") || "";

  if (!cfg.statsToken) {
    return NextResponse.json({ error: "Locked. Set STATS_TOKEN to enable." }, { status: 503 });
  }
  if (!safeEqual(provided, cfg.statsToken)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const data = await getUsage(SERVICES.map((s) => s.id), cfg.ownerSources);
  // The source hash of whoever is viewing /stats right now → UI can highlight "you".
  const youSource = srcHash(clientIp(req));
  const nameById = Object.fromEntries(SERVICES.map((s) => [s.id, s.name]));
  const priceById = Object.fromEntries(
    SERVICES.map((s) => [s.id, parseFloat(s.price.replace(/[^0-9.]/g, "")) || 0]),
  );

  // Enrich each service row: display name, unit price, estimated revenue
  // (paid × price), and conversion rate (paid ÷ external non-internal calls) —
  // so the dashboard shows which services actually make money and which give
  // their value away for free.
  // buy-credits settles at the buyer's CHOSEN tier ($0.25-$20), so paid×listed-price
  // is wrong for it — the gateway records the real cents in a KV counter instead.
  const creditCents = await kvGetNumber("usage:revenue-cents:buy-credits");
  const per = data.per.map((r) => {
    const price = priceById[r.id] ?? 0;
    const external = Math.max(0, r.total - r.internal); // strip our own first-party calls
    return {
      ...r,
      name: nameById[r.id] ?? r.id,
      price,
      revenue: r.id === "buy-credits" ? +(creditCents / 100).toFixed(2) : +(r.paid * price).toFixed(4),
      conversionPct: external > 0 ? +((r.paid / external) * 100).toFixed(1) : 0,
      // Of those shown the 402 price, how many actually paid. Every successful
      // x402 purchase necessarily logs one pre-flight 402 first, so challenges
      // are the denominator (paid ⊆ challenged), not an addition to it — the
      // old paid/(challenge+paid) capped a perfect converter at 50%.
      challengePaidPct: r.challenge > 0 ? Math.min(100, +((r.paid / r.challenge) * 100).toFixed(1)) : 0,
    };
  });
  const totalRevenue = +per.reduce((a, r) => a + r.revenue, 0).toFixed(2);

  /**
   * The prepaid rail, reported apart from everything above.
   *
   * A credit spend counts as a paid call in `per` — correctly, it was paid for —
   * but no money moves at that moment, so it inflates call counts against flat
   * revenue and the two never reconcile. Worse, the interesting number is not in
   * either: how much sold credit is actually being drawn down. A pack bought and
   * never spent is revenue today and a customer who never came back.
   */
  const credits = await creditsLedger();
  // The NEAR Intents rail's own books (quotes → packs), so its conversion is
  // visible on its own rather than folded into the credit totals above.
  // Plus orders paid at 1Click but never claimed — money that arrived for credit
  // nobody has picked up. Asks 1Click about each open order, so it is cached.
  const nearLedger = await nearRailLedger();
  const nearCredits = nearLedger ? { ...nearLedger, open: await cachedNearOpenOrders() } : null;

  return NextResponse.json({
    ...data,
    // Call counting switched off to save database quota: its zeros mean "not counted".
    paused: kvSoftBudgetExceeded(),
    youSource,
    ownerSources: cfg.ownerSources,
    totalRevenue,
    credits,
    nearCredits,
    nearSwaps: await cachedNearSwapBook(),
    per,
    recent: data.recent.map((r) => ({ ...r, name: nameById[r.s] ?? r.s })),
  });
}

// One 1Click round trip per open order is fine for an owner page, not for every
// auto-refresh of it: reuse a result for five minutes per instance.
let openCache: { at: number; v: Awaited<ReturnType<typeof nearOpenOrders>> } | null = null;
async function cachedNearOpenOrders() {
  if (openCache && Date.now() - openCache.at < 300_000) return openCache.v;
  const v = await nearOpenOrders().catch(() => null);
  openCache = { at: Date.now(), v };
  return v;
}

// Same reasoning: one 1Click status call per recent swap plus on-chain reads.
let swapCache: { at: number; v: Awaited<ReturnType<typeof nearSwapBook>> | null } | null = null;
async function cachedNearSwapBook() {
  if (swapCache && Date.now() - swapCache.at < 300_000) return swapCache.v;
  const v = await nearSwapBook().catch(() => null);
  swapCache = { at: Date.now(), v };
  return v;
}
