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
 * One PING per probe, and the answer is CDN-cached for 10 minutes, so hitting
 * this URL in a loop costs the KV quota at most one command per region per 10
 * minutes. Always 200: the verdict is in the body, which keeps the cached copy
 * identical for up and down states and lets the monitor tell "KV down" (ok:
 * false) apart from "site down" (no JSON at all). `detail` says why a PING
 * failed (HTTP status / Upstash error / timeout), never a credential.
 */

import { NextResponse } from "next/server";
import { kvPing } from "@/lib/kv";

export const dynamic = "force-dynamic";

export async function GET() {
  const headers = { "Cache-Control": "public, max-age=0, s-maxage=600, stale-while-revalidate=60" };
  const r = await kvPing();
  const kv = r.ok ? "ok" : r.detail === "unconfigured" ? "unconfigured" : "down";
  return NextResponse.json(
    { ok: r.ok, kv, ms: r.ms, ...(r.ok ? {} : { detail: r.detail }), ts: new Date().toISOString() },
    { headers },
  );
}
