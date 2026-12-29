/**
 * Public leaderboard: what outside agents actually paid for, from the ledger the
 * x402 path writes at settlement (src/lib/keepalive-economics.ts). Our own
 * buyer's purchases — keepalive and indexing — never enter it. Small numbers
 * are shown as they are. JSON at /api/leaderboard.
 */

import { Trophy } from "lucide-react";
import { externalLeaderboard } from "@/lib/keepalive-economics";
import { readHealth } from "@/lib/health";
import { snapshot } from "@/lib/snapshot";
import { SERVICES } from "@/lib/services";
import { PageHero } from "@/components/ui/PageHero";
import { ServiceIcon } from "@/components/ServiceIcon";
import { pageMetadata } from "@/lib/page-metadata";

export const metadata = pageMetadata({
  path: "/leaderboard",
  title: "Leaderboard — x402 Bazaar",
  description: "Which x402 Bazaar services outside agents actually pay for, counted at settlement with our own purchases excluded.",
});

// Render on demand, not at build: externalLeaderboard()/readHealth() do raw KV
// reads that throw on failure, so a build-time prerender died when Upstash was
// rate-limited (2026-11-06). Matches /api/leaderboard.
export const dynamic = "force-dynamic";

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "—");

export default async function LeaderboardPage() {
  // One KV read per instance per 30 minutes, whoever asks (mostly crawlers) —
  // and the last good snapshot when KV is down, instead of a 500.
  const [{ value: lb }, { value: health }] = await Promise.all([
    snapshot("leaderboard", 1_800_000, externalLeaderboard),
    snapshot("page:leaderboard:health", 1_800_000, () => readHealth(7).catch(() => null)),
  ]);
  const count = (n: number) => (lb.counting ? n : "—");
  const byId = new Map(SERVICES.map((s) => [s.id, s]));
  const success = new Map((health?.services ?? []).map((h) => [h.service, h.successPct]));
  const rows = lb.services.slice(0, 25);
  const listedCount = SERVICES.filter((s) => !s.hidden).length;

  return (
    <div className="flex flex-col">
      <PageHero
        icon={Trophy}
        eyebrow="Leaderboard"
        title="What outside agents actually pay for"
        description={
          <>
            Every number here is a paid x402 call whose signer was <em>not</em> us, counted when it settled. Our own
            keepalive and indexing purchases are excluded, and so is any payer we can&apos;t read. No revenue figures,
            no wallet addresses. Refreshed every 30 minutes; JSON at <a className="page-link" href="/api/leaderboard">/api/leaderboard</a>.
          </>
        }
      />

      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="page-panel">
          <div className="label">Outside paid calls</div>
          <div className="mt-1 font-mono text-2xl font-bold">{count(lb.externalCalls)}</div>
          <div className="mt-1 page-small page-muted">since {day(lb.since)}</div>
        </div>
        <div className="page-panel">
          <div className="label">Distinct outside buyers</div>
          <div className="mt-1 font-mono text-2xl font-bold">{count(lb.distinctPayers)}</div>
          <div className="mt-1 page-small page-muted">since {day(lb.since)}</div>
        </div>
        <div className="page-panel">
          <div className="label">Services bought</div>
          <div className="mt-1 font-mono text-2xl font-bold">
            {count(lb.services.length)}<span className="text-sm page-muted"> / {listedCount}</span>
          </div>
        </div>
        <div className="page-panel">
          <div className="label">Ranked since</div>
          <div className="mt-1 font-mono text-2xl font-bold">{day(lb.since)}</div>
        </div>
      </section>

      <section className="page-panel">
        {rows.length === 0 ? (
          <p className="p-6 page-small page-muted">
            {lb.counting
              ? "No outside purchase has been counted yet. This table fills in as agents buy."
              : "The counters are paused right now, so these figures are unknown, not zero."}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="page-table">
              <thead>
                <tr>
                  <th>#</th><th>Service</th><th className="text-right">Outside paid calls</th><th className="text-right">Price</th><th className="text-right">Success, 7d</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const svc = byId.get(r.id);
                  const pct = success.get(r.id) ?? null;
                  return (
                    <tr key={r.id}>
                      <td className="font-mono page-muted">{i + 1}</td>
                      <td>
                        <span className="inline-flex items-center gap-2">
                          {svc ? <ServiceIcon category={svc.category} id={svc.id} size={14} /> : null}
                          <span className="font-medium">{svc?.name ?? r.id}</span>
                        </span>
                        {!svc && <span className="ml-2 page-small page-muted">(no longer listed)</span>}
                      </td>
                      <td className="text-right font-mono">{r.calls}</td>
                      <td className="text-right font-mono page-muted">{svc?.price ?? "—"}</td>
                      <td className="text-right font-mono page-muted">{pct === null ? "—" : `${pct}%`}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <p className="page-small page-muted">
        {lb.since ? `Counting started ${day(lb.since)}. ` : ""}Calls paid from prepaid credits are not counted here yet.
      </p>
    </div>
  );
}