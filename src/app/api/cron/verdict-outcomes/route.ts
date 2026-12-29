/**
 * Daily: measure paid verdicts 1, 7 and 30 days after we gave them, and rebuild
 * the public /accuracy summary. See src/lib/verdict-ledger.ts.
 *
 * Auth: Authorization: Bearer ${CRON_SECRET}
 */
import { NextRequest, NextResponse } from "next/server";
import { safeEqual } from "@/lib/secure";
import { measureDue } from "@/lib/verdict-ledger";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET not set" }, { status: 401 });
  const provided = (req.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!safeEqual(provided, secret)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let r: Awaited<ReturnType<typeof measureDue>>;
  try {
    r = await measureDue();
  } catch (e) {
    // The published summary stays as it was; the next run tries again.
    return NextResponse.json({ error: (e as Error).message }, { status: 503 });
  }
  return NextResponse.json({ measured: r.measured, failed: r.failed, tokens: r.summary.tokens, entries: r.summary.entries });
}
