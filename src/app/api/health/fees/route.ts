/**
 * GET /api/health/fees — are our swap fees switched on?
 *
 * Every swap fee is read from env at call time, and a missing or mistyped value
 * turns that fee OFF without an error: the swap still works, it just pays us
 * nothing (baseSwapFee() → null, swapFee() → null, no Solana payout wallet → 0
 * bps). Nothing would ever notice. This reports on/off and the rate — both are
 * public anyway (visible in every swap transaction) — and the outside monitor
 * (.github/workflows/site-watch.yml) opens an issue when one is off.
 *
 * No KV, no upstream call: it reads env only, so it answers even while KV or a
 * provider is down. CDN-cached for 10 minutes.
 */

import { NextResponse } from "next/server";
import { baseSwapFee } from "@/lib/base-swap";
import { swapFee } from "@/lib/near-swap";
import { solSwapFeeBps } from "@/lib/sol-safe-swap";
import { getSolanaPayTo } from "@/lib/config";

export const dynamic = "force-dynamic";

export function GET() {
  const base = baseSwapFee();
  const near = swapFee();
  const solBps = getSolanaPayTo() ? solSwapFeeBps() : 0;
  const fees = {
    // Base and Arbitrum swaps share BASE_SWAP_FEE_BPS / the same recipient.
    base: { on: !!base, bps: base?.bps ?? 0 },
    near: { on: !!near, bps: near?.bps ?? 0 },
    solana: { on: solBps > 0, bps: solBps },
  };
  const off = Object.entries(fees).filter(([, f]) => !f.on).map(([k]) => k);
  return NextResponse.json(
    { ok: off.length === 0, off, fees, ts: new Date().toISOString() },
    { headers: { "Cache-Control": "public, max-age=0, s-maxage=600, stale-while-revalidate=60" } },
  );
}
