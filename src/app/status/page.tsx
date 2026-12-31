/**
 * Public service status: how each endpoint actually behaved over the last week,
 * measured on real calls (src/lib/health.ts). Agents and directories judge a
 * seller on reliability; this is ours, unedited. JSON at /api/status.
 */

import { Activity } from "lucide-react";
import { readHealth } from "@/lib/health";
import { kvSoftBudgetExceeded } from "@/lib/kv";
import { snapshot } from "@/lib/snapshot";
import { SERVICES } from "@/lib/services";
import { PageHero } from "@/components/ui/PageHero";
import { pageMetadata } from "@/lib/page-metadata";

export const metadata = pageMetadata({
  path: "/status",
  title: "Status — x402 Bazaar",
  description: "Live reliability of every x402 Bazaar endpoint over the last 7 days: calls, success rate and latency, measured on the calls themselves.",
});

// Render on demand, not at build: readHealth() does a raw KV read that throws on
// failure (same build-time risk as /leaderboard under an Upstash rate limit).
export const dynamic = "force-dynamic";

const tone = (pct: number | null) =>
  pct === null ? "page-muted" : pct >= 99 ? "text-[color:var(--success)]" : pct >= 95 ? "text-[color:var(--warning)]" : "text-[color:var(--danger)]";

export default async function StatusPage() {
  // One KV read per instance per 5 minutes; last good snapshot on failure.
  // On a cold instance during a KV outage there is no last-good snapshot, so the
  // read rethrows. Catch it and degrade to an empty week (mirrors /api/status)
  // rather than 500 the page — the reliability page must not be the broken one.
  let h: Awaited<ReturnType<typeof readHealth>>;
  let degraded = false;
  try {
    ({ value: h } = await snapshot("page:status", 300_000, () => readHealth(7)));
  } catch {
    h = { from: "", to: "", services: [] };
    degraded = true;
  }
  // Paused on purpose (KV_ANALYTICS=off or the quota guard) reads differently from a failed read.
  const paused = degraded && kvSoftBudgetExceeded();
  const byId = new Map(SERVICES.filter((s) => !s.hidden).map((s) => [s.id, s]));
  const rows = h.services.filter((s) => byId.has(s.service)).sort((a, b) => b.calls - a.calls);
  const ok = rows.reduce((s, x) => s + x.ok, 0);
  const fail = rows.reduce((s, x) => s + x.fail, 0);
  const overall = ok + fail ? +((ok / (ok + fail)) * 100).toFixed(1) : null;
  const quiet = [...byId.keys()].filter((id) => !rows.some((r) => r.service === id));
  const failing = rows.filter((r) => r.lastDay.fail > 0 && r.successPct !== null && r.successPct < 95);

  return (
    <div className="flex flex-col">
      <PageHero
        icon={Activity}
        eyebrow="Status"
        title="How every endpoint behaved this week"
        description={
          <>
            Measured on every call that runs a service, including our own daily check-calls that keep each endpoint listed.
            Success counts our own failures only — a request refused for bad input is the caller&apos;s; an answer we had to
            refuse because a data feed was down counts as a failure. Failed calls are never charged. Refreshed every 5 minutes;
            machine-readable at <a className="page-link" href="/api/status">/api/status</a>.
          </>
        }
      />

      {degraded && (
        <section className="page-panel mb-4 text-[color:var(--warning)]">
          {paused
            ? "Reliability statistics are paused to save database quota. This is not an outage: the paid services do not depend on them."
            : "Reliability data is temporarily unavailable: the metrics store did not answer in time. This does not reflect endpoint health."}
        </section>
      )}

      {/* Without data, zeros and "not called this week" would be false claims. */}
      {!degraded && (<>
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="page-panel">
          <div className="label">Success, 7 days</div>
          <div className={`mt-1 font-mono text-2xl font-bold ${tone(overall)}`}>{overall === null ? "—" : `${overall}%`}</div>
        </div>
        <div className="page-panel">
          <div className="label">Calls, 7 days</div>
          <div className="mt-1 font-mono text-2xl font-bold">{rows.reduce((s, x) => s + x.calls, 0)}</div>
        </div>
        <div className="page-panel">
          <div className="label">Endpoints called</div>
          <div className="mt-1 font-mono text-2xl font-bold">
            {rows.length}<span className="text-sm page-muted"> / {byId.size}</span>
          </div>
        </div>
        <div className="page-panel">
          <div className="label">Degraded now</div>
          <div className={`mt-1 font-mono text-2xl font-bold ${failing.length ? "text-[color:var(--danger)]" : "text-[color:var(--success)]"}`}>{failing.length}</div>
          <div className="page-small page-muted">under 95% with failures in the last day</div>
        </div>
      </section>

      <section className="page-panel">
        <div className="overflow-x-auto">
          <table className="page-table">
            <thead>
              <tr>
                <th>Endpoint</th><th className="text-right">Calls</th><th className="text-right">Success</th><th className="text-right">Our failures</th><th className="text-right">Refused input</th><th className="text-right">Median</th><th className="text-right">p90</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.service}>
                  <td>
                    {byId.get(r.service)?.name ?? r.service}
                    <div className="font-mono text-[10px] page-muted">{r.service}</div>
                  </td>
                  <td className="text-right font-mono">{r.calls}</td>
                  <td className={`text-right font-mono ${tone(r.successPct)}`}>{r.successPct === null ? "—" : `${r.successPct}%`}</td>
                  <td className="text-right font-mono">{r.fail}</td>
                  <td className="text-right font-mono page-muted">{r.input}</td>
                  <td className="text-right font-mono">{r.p50 ?? "—"}</td>
                  <td className="text-right font-mono">{r.p90 ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {quiet.length > 0 && (
        <p className="page-small page-muted">
          Not called this week ({quiet.length}): {quiet.sort().join(", ")}.
        </p>
      )}
      </>)}
    </div>
  );
}