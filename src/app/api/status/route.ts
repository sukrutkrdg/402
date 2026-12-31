/**
 * Service health as JSON, for agents choosing whether to call us: per service,
 * calls, success rate (our failures only — a refused input is the caller's),
 * and median / 90th-percentile latency over the last 7 days, from real calls.
 */

import { NextResponse } from "next/server";
import { readHealth, readFailures } from "@/lib/health";
import { kvSoftBudgetExceeded } from "@/lib/kv";
import { snapshot } from "@/lib/snapshot";
import { SERVICES } from "@/lib/services";
import { goPlusAuthState } from "@/lib/goplus-auth";
import { getConfig } from "@/lib/config";

// Live KV-backed health: render on demand, never prerender at build (a build-time
// prerender depends on Upstash being up — see api/leaderboard). The Cache-Control
// header below keeps the CDN's 5-minute window.
export const dynamic = "force-dynamic";

export async function GET() {
  // Coalesced per instance (5 min) with a last-good fallback — see src/lib/snapshot.ts.
  // On a cold instance during a KV outage there is no last-good snapshot, so the
  // read rethrows; answer with a 200 "degraded" rather than a 500 error page so
  // agents (and the owner dashboard) still get something readable.
  const { appBuilderCode } = getConfig();
  try {
    const { value, stale } = await snapshot("api:status", 300_000, async () =>
      Promise.all([readHealth(7), readFailures(), goPlusAuthState()]),
    );
    const [h, failures, goplus] = value;
  const visible = new Set(SERVICES.filter((s) => !s.hidden).map((s) => s.id));
  const services = h.services
    .filter((s) => visible.has(s.service))
    .sort((a, b) => b.calls - a.calls)
    // Why it failed, from the last 200 failures across the catalogue — the
    // message the caller got, URLs scrubbed. Absent when nothing failed recently.
    .map((s) => (failures[s.service] ? { ...s, recentFailureReasons: failures[s.service] } : s));
  const ok = services.reduce((s, x) => s + x.ok, 0);
  const fail = services.reduce((s, x) => s + x.fail, 0);
  return NextResponse.json(
    {
      ...(stale ? { stale: true } : {}),
      appBuilderCode,
      window: { from: h.from, to: h.to, days: 7 },
      overall: { calls: services.reduce((s, x) => s + x.calls, 0), successPct: ok + fail ? +((ok / (ok + fail)) * 100).toFixed(1) : null },
      method: "Recorded on every handler run. successPct = answered ÷ (answered + our failures); a refused input (400) is the caller's and not counted. Latency is the bucket holding the median / 90th-percentile answered call. recentFailureReasons: the most frequent of the last 200 failures across all services, as the caller saw them.",
      // How the security feed is reached: our registered quota, or the shared anonymous one.
      upstreams: { goplus },
      services,
      notCalledThisWeek: [...visible].filter((id) => !services.some((s) => s.service === id)).sort(),
    },
    { headers: { "cache-control": "public, max-age=60, s-maxage=300" } },
    );
  } catch {
    // Switched off to save database quota is not an outage: do not report it as one.
    if (kvSoftBudgetExceeded()) {
      return NextResponse.json(
        { paused: true, note: "Reliability statistics are paused to save database quota. This is not an outage: the paid services do not depend on them.", window: null, overall: { calls: null, successPct: null }, services: [], appBuilderCode },
        { status: 200, headers: { "cache-control": "public, max-age=60, s-maxage=300" } },
      );
    }
    return NextResponse.json(
      { degraded: true, error: "health data temporarily unavailable", window: null, overall: { calls: 0, successPct: null }, services: [], appBuilderCode },
      { status: 200, headers: { "cache-control": "no-store" } },
    );
  }
}
