/**
 * Is anyone still able to find us? — daily, and it says so when the answer is no.
 *
 * `/api/index-health` has been able to answer this for weeks. Nothing read it.
 * That is the same shape as the Anthropic outage of 2026-08-20: the detector
 * existed, it was correct, and it was never put on a schedule, so a real fault
 * sat in production until a call happened to fail. On 2026-09-04 `web-extract`
 * was found absent from discovery only because someone ran the check by hand.
 *
 * So this runs it and raises an incident when the answer needs a person. The
 * incident lands in KV and renders at the top of the stats panel, which is the
 * surface the operator actually reads — delivery beyond that is off by design
 * (see alert-owner.ts).
 *
 * WHY A CRON AND NOT A CLOUD ROUTINE
 * ----------------------------------
 * A scheduled cloud agent was tried first, on 2026-09-04, and cannot do this at
 * all: the sandbox's egress proxy refuses outbound connections to both
 * `api.cdp.coinbase.com` and `402.com.tr` — `connect_rejected` for curl,
 * `EGRESS_BLOCKED` for WebFetch. The allowlist is Anthropic's own APIs and
 * package registries. Our own cron has no such restriction and already holds the
 * credentials, so the check belongs here.
 *
 * Runs at 07:00 UTC, four hours after cron/index-all re-settles, then again at
 * 12:00, 17:00 and 22:00.
 *
 * WHY FOUR HOURS AND NOT ONE
 * --------------------------
 * It used to run at 04:00 on the reasoning that one hour was "late enough that
 * anything the keepalive fixed overnight is already fixed". That reasoning is
 * contradicted by the ingestion lag described below: a settlement takes roughly
 * 60–90 minutes to reach the discovery record, so the 04:00 run read the index
 * as it stood BEFORE the 03:00 repairs landed — every single morning.
 *
 * The alert was never wrong, which is what made it hard to see. It described a
 * real moment that had already passed, and because alertOwner overwrites the
 * body on every run, that pre-repair snapshot is what sat on the stats panel.
 * Measured on 2026-09-14: the panel listed six services leaving the index, five
 * of which the 03:00 keepalive had already re-settled. Live state was two, worth
 * $0.004 to fix.
 *
 * An operator who reads "six services are falling out" and finds four of them
 * healthy stops reading the panel. Four hours clears the ingestion window with
 * margin, so the first run of the day reports what is actually still wrong.
 *
 * WHY FOUR TIMES AND NOT ONCE
 * ---------------------------
 * This is the only thing that CLEARS an index incident, so on a daily schedule
 * a problem fixed at 08:00 stayed on the operator's panel until 04:00 the next
 * morning. That happened twice in two days and both times the panel was telling
 * the truth about a moment that had already passed — which is how a panel stops
 * being read, the same failure the alert thresholds were tuned to avoid.
 *
 * Six-hourly also fits the thing being measured. A discovery record takes
 * roughly 60–90 minutes to ingest a settlement, so a check that runs minutes
 * after a repair cannot see it; one that runs within six hours can. The run is
 * read-only — it queries discovery and spends nothing — and a degraded sweep
 * already refuses to draw any conclusion, so the extra runs cannot raise a
 * false alarm if the API rate-limits us.
 *
 * Auth: Authorization: Bearer ${CRON_SECRET}
 */

import { NextRequest, NextResponse } from "next/server";
import { getConfig, getSiteUrl } from "@/lib/config";
import { safeEqual } from "@/lib/secure";
import { checkIndexHealth, indexHealthProblems, indexHealthRepair } from "@/lib/index-health";
import { alertOwner, clearAlert } from "@/lib/alert-owner";
import { kvSet } from "@/lib/kv";
import { MISSING_KEY, OUTDATED_KEY } from "@/lib/index-freshness";

export const dynamic = "force-dynamic";
// Three pages of our own rows, each tried up to three times.
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET not set" }, { status: 401 });
  const provided = (req.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!safeEqual(provided, secret)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const cfg = getConfig();
  if (!cfg.payTo) return NextResponse.json({ error: "PAY_TO_ADDRESS is not set" }, { status: 503 });

  const health = await checkIndexHealth(cfg.payTo, getSiteUrl());

  // Queries that failed tell us nothing. Raising an incident from a partial read
  // would report our own network blip as a delisting — the exact mistake the
  // measurement itself refuses to make.
  if (health.degraded) {
    return NextResponse.json({
      ok: false,
      skipped: "degraded",
      reason: `${health.uncheckedCount} service(s) could not be queried; no conclusion drawn.`,
      checkedAt: health.checkedAt,
    });
  }

  /**
   * Hand the keepalive the one fact it cannot work out for itself.
   *
   * cron/index-all decides what to refresh from OUR freshness key — set every
   * time we settle — and the index has its own opinion, formed only when a
   * settlement actually produces a record. The two drift, and when they do the
   * conveyor is blind in the direction that matters: on 2026-09-14 eleven
   * services were absent from discovery and all eleven were marked `fresh`, so
   * the cron was never going to touch any of them. We had paid to keep them
   * alive, the payment had kept nothing alive, and nothing would ever retry.
   *
   * This check already knows the answer four times a day and costs nothing
   * extra to record, so it writes the list down and index-all forces those
   * services back into its stale set regardless of what our own key says.
   *
   * Written on every non-degraded run, including the empty case — an empty list
   * is the signal that clears a stale one. Failure here is swallowed: this is a
   * detector, and it must not be able to break the run it is reporting on.
   */
  try {
    await kvSet(MISSING_KEY, health.missing.map((m) => m.id).join(","), 60 * 60 * 26);
    await kvSet(OUTDATED_KEY, health.outdated.map((m) => m.id).join(","), 60 * 60 * 26);
  } catch {
    /* the alert below is the point; this is a convenience for the other cron */
  }

  const problems = indexHealthProblems(health);

  if (problems.length === 0) {
    const cleared = await clearAlert("index-gap", "Discovery index is consistent with the catalogue again.");
    return NextResponse.json({
      ok: true,
      ...(cleared.fired ? { recovered: true } : {}),
      catalog: health.catalog,
      indexedSeen: health.indexedSeen,
      // Reported, never alerted on: this drains itself one settlement at a time.
      staleNetworksCount: health.staleNetworksCount,
      outdatedCount: health.outdatedCount,
      checkedAt: health.checkedAt,
    });
  }

  // Price the problems above, not the whole backlog. See indexHealthRepair.
  const repair = indexHealthRepair(health);
  const alert = await alertOwner(
    "index-gap",
    `${problems.join("\n\n")}\n\nOne paid call per affected service repairs all of it — ${repair.count} service(s), about $${repair.costUsd}. cron/index-all does this on its own schedule, oldest-settled first, so anything close to eviction is what the next run buys; trigger it sooner if this is costing sales.`,
  );

  return NextResponse.json(
    {
      ok: false,
      problems,
      missingCount: health.missingCount,
      underQuotedCount: health.underQuotedCount,
      expiringSoonCount: health.expiringSoonCount,
      wrongPayToCount: health.wrongPayTo.length,
      outdatedCount: health.outdatedCount,
      // What the problems above cost to fix…
      repairCount: repair.count,
      repairCostUsd: repair.costUsd,
      // …versus bringing the entire index up to date, which includes the stale
      // network rows this deliberately does not alert on.
      reseedCount: health.reseedCount,
      reseedCostUsd: health.reseedCostUsd,
      alert,
      checkedAt: health.checkedAt,
    },
    { status: 503 },
  );
}
