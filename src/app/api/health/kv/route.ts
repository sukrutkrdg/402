/**
 * GET /api/health/kv — is the KV store answering?
 *
 * Every money path (credits, fleet rules, rate limits, paymaster caps) fails
 * CLOSED when KV is down, and alertOwner() records incidents IN KV — so a KV
 * outage or an exhausted Upstash quota stops paid features and, at the same
 * time, silences the alerting that would report it. This probe is read by a
 * monitor that lives outside Vercel and outside KV (.github/workflows/
 * site-watch.yml), which opens a GitHub issue — and so sends the owner an email
 * — when it reports ok: false.
 *
 * One GET per probe, and the answer is CDN-cached for 10 minutes, so hitting
 * this URL in a loop costs the KV quota at most one read per region per 10
 * minutes. Always 200: the verdict is in the body, which keeps the cached copy
 * identical for up and down states and lets the monitor tell "KV down" (ok:
 * false) apart from "site down" (no JSON at all).
 */

import { NextResponse } from "next/server";
import { kvConfigured, kvGetResult } from "@/lib/kv";

export const dynamic = "force-dynamic";

export async function GET() {
  const headers = { "Cache-Control": "public, max-age=0, s-maxage=600, stale-while-revalidate=60" };
  if (!kvConfigured()) {
    return NextResponse.json({ ok: false, kv: "unconfigured", ts: new Date().toISOString() }, { headers });
  }
  const r = await kvGetResult("health:kv-probe");
  return NextResponse.json({ ok: r.ok, kv: r.ok ? "ok" : "down", ts: new Date().toISOString() }, { headers });
}
