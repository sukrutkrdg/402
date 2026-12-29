/**
 * Public leaderboard JSON: what outside payers actually bought, counted at
 * settlement from the payer's address with our own wallets excluded
 * (src/lib/settlement-log.ts). Counts only — no revenue, no addresses.
 */

import { NextResponse } from "next/server";
import { externalLeaderboard } from "@/lib/settlement-log";
import { snapshot } from "@/lib/snapshot";
import { SERVICES } from "@/lib/services";

// Live KV-backed counts: render on demand, never prerender at build. A build-time
// prerender calls Upstash, so a rate-limited KV turned a transient hiccup into a
// failed deploy (2026-11-06, HGETALL external:calls:svc). The Cache-Control header
// below still gives the CDN its 30-minute window.
export const dynamic = "force-dynamic";

export async function GET() {
  // Coalesced per instance (30 min, shared with the page) with a last-good fallback — a crawler storm
  // or a KV outage costs at most one read per window, never a 500.
  const snap = await snapshot("leaderboard", 1_800_000, externalLeaderboard);
  const lb = snap.value;
  const names = new Map(SERVICES.map((s) => [s.id, s.name]));
  return NextResponse.json(
    {
      ...lb,
      // Unread is null, not 0.
      ...(lb.counting ? {} : { externalCalls: null, distinctPayers: null }),
      ...(snap.stale ? { stale: true, asOf: snap.at } : {}),
      services: lb.services.map((s) => ({ ...s, name: names.get(s.id) ?? s.id, listed: names.has(s.id) })),
      method:
        "Paid calls from wallets that are not ours, counted at settlement on every chain, from a log of the newest 1000 payments. Our own test and indexing purchases are excluded. Calls paid from prepaid credits are not included.",
    },
    { headers: { "Cache-Control": "public, s-maxage=1800, stale-while-revalidate=3600" } },
  );
}
