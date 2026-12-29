/**
 * Every 15 minutes: ask the chain about credit purchases whose settlement was
 * reported as failed, and grant the ones that were paid. See src/lib/unconfirmed-purchase.ts.
 *
 * Auth: Authorization: Bearer ${CRON_SECRET}
 */
import { NextRequest, NextResponse } from "next/server";
import { kvConfigured } from "@/lib/kv";
import { safeEqual } from "@/lib/secure";
import { reconcilePurchases } from "@/lib/unconfirmed-purchase";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET not set" }, { status: 401 });
  const provided = (req.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!safeEqual(provided, secret)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!kvConfigured()) return NextResponse.json({ error: "no durable store" }, { status: 503 });
  const r = await reconcilePurchases();
  return NextResponse.json(r, { status: r.ok ? 200 : 503 });
}
