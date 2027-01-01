/**
 * GET /api/cron/index-catchup — three extra refresh rounds a day, for one week.
 *
 * On 2027-01-01 every description, 22 prices and 207 example answers changed, and
 * Coinbase's index takes a change only when the service is paid for. At one round
 * a night that is 16 nights of agents reading old prices. With these it is about
 * four days.
 *
 * TEMPORARY. It stops by itself at CATCHUP_UNTIL and then does nothing. After that
 * date delete this route and its line in vercel.json.
 *
 * It is the nightly job (cron/index-all) with the same limits per round, and it
 * pays only for what is out of date, missing or about to leave.
 */

import { NextRequest, NextResponse } from "next/server";
import { GET as refresh } from "../index-all/route";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const CATCHUP_UNTIL = Date.parse("2027-01-08T00:00:00Z");

export async function GET(req: NextRequest) {
  if (Date.now() >= CATCHUP_UNTIL) return NextResponse.json({ skipped: "the catch-up of January 2027 is over" });
  const url = new URL(req.url);
  url.search = "?extra=1";
  return refresh(new NextRequest(url, { headers: req.headers }));
}
