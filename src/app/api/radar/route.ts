/**
 * GET /api/radar — cross-DEX spreads for a fixed Base watchlist (src/lib/radar.ts,
 * the real dexSpread logic, cached 60s), recently fired alerts as recorded at
 * the moment they fired, and the latest token-scout scans as recorded by the
 * cron (both src/lib/live-events.ts).
 *
 * No invented events: an empty `alerts` or `scans` list means nothing was recorded recently.
 */

import { NextResponse } from "next/server";
import { radarSpreads } from "@/lib/radar";
import { publicScan, readAlertFirings, readScans } from "@/lib/live-events";
import { RADAR_CACHE_SEC, RADAR_METHOD } from "@/lib/radar-method";

export const dynamic = "force-dynamic";

const RADAR_SCANS = 25;

export async function GET() {
  const [spreads, alerts, scans] = await Promise.all([
    radarSpreads().catch(() => null),
    readAlertFirings(20).catch(() => []),
    readScans(RADAR_SCANS).catch(() => []),
  ]);
  return NextResponse.json(
    { spreads, alerts, scans: scans.map(publicScan), method: RADAR_METHOD },
    { headers: { "Cache-Control": `public, s-maxage=${RADAR_CACHE_SEC}, stale-while-revalidate=${RADAR_CACHE_SEC}` } },
  );
}
