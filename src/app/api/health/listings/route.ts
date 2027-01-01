/**
 * GET /api/health/listings — is any of our listings about to leave Coinbase's index?
 *
 * Agents find us there, and a listing leaves 30 days after its last payment. The
 * nightly refresh (cron/index-all) keeps them in. This is the check from outside
 * that it really does: the in-app alerts are kept in KV and shown on a page
 * somebody has to open, so on a night KV or the refresh is down they say nothing.
 * The monitor (.github/workflows/site-watch.yml) opens an issue when `ok` is not
 * true, and GitHub e-mails the owner.
 *
 * Not being able to read the index counts as a problem too. The old check stayed
 * silent in that case, and for weeks it could not read it at all (2027-01-01).
 *
 * No KV. Says what is wrong and no more: the full report is /api/index-health,
 * for the owner. CDN-cached for 10 minutes.
 */

import { NextResponse } from "next/server";
import { checkBuyerFunds, runwayDays } from "@/lib/buyer-funds";
import { getConfig, getSiteUrl } from "@/lib/config";
import { checkIndexHealth, EVICTION_DAYS, EXPIRING_ALERT_DAYS } from "@/lib/index-health";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** A few services have nothing to sell on some days and cannot be paid for then. */
const MISSING_ALERT = 6;
/** Time to top the refresh wallet up before the refresh stops. */
const RUNWAY_ALERT_DAYS = 5;

const DAY_MS = 86_400_000;

export async function GET() {
  const { payTo } = getConfig();
  const [index, funds] = await Promise.all([
    payTo ? checkIndexHealth(payTo, getSiteUrl()).catch(() => null) : null,
    checkBuyerFunds().catch(() => null),
  ]);
  const problems: string[] = [];
  const daysLeft = Object.values(index?.settledAt ?? {}).map((at) => Math.floor(EVICTION_DAYS - (Date.now() - Date.parse(at)) / DAY_MS));
  const leaving = daysLeft.filter((d) => d <= EXPIRING_ALERT_DAYS).length;

  if (!index || index.degraded) {
    problems.push("Coinbase's index could not be read, so nobody knows whether the listings are safe.");
  } else if (index.missingCount > MISSING_ALERT) {
    problems.push(`${index.missingCount} services are not in the index.`);
  }
  if (leaving) problems.push(`${leaving} listing(s) leave within ${EXPIRING_ALERT_DAYS} days: the nightly refresh is not reaching them.`);
  const days = funds ? runwayDays(funds.usdc) : null;
  if (days !== null && days < RUNWAY_ALERT_DAYS) problems.push(`The refresh wallet lasts ${days} more day(s). Send it USDC on Base.`);

  return NextResponse.json(
    {
      ok: problems.length === 0,
      problems,
      services: index?.catalog ?? null,
      listed: index?.indexedSeen ?? null,
      soonestDaysLeft: daysLeft.length ? Math.min(...daysLeft) : null,
      ts: new Date().toISOString(),
    },
    { headers: { "Cache-Control": "public, max-age=0, s-maxage=600, stale-while-revalidate=60" } },
  );
}
