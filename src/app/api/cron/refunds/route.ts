/**
 * Every 30 minutes: retry credit refunds that are not confirmed on-chain yet,
 * and alert the owner about any that stay unpaid. See src/lib/refund-payout.ts.
 *
 * Auth: Authorization: Bearer ${CRON_SECRET}
 */
import { NextRequest, NextResponse } from "next/server";
import { kvConfigured } from "@/lib/kv";
import { sweepRefunds } from "@/lib/refund-payout";
import { safeEqual } from "@/lib/secure";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET not set" }, { status: 401 });
  const provided = (req.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!safeEqual(provided, secret)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!kvConfigured()) return NextResponse.json({ error: "no durable store" }, { status: 503 });
  const r = await sweepRefunds();
  return NextResponse.json(r, { status: r.ok ? 200 : 503 });
}
