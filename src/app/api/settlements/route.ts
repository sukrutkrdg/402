/**
 * Who bought what — OWNER ONLY (STATS_TOKEN gated).
 *
 * Every settled payment we recorded (x402 on Base/Solana, and the on-chain
 * rail): wallet, service, price, and the settlement tx, with explorer links so
 * each row can be checked on-chain. Rows exist from 24 Dec 2026 on; older
 * payments are on-chain (see /api/payers) but were not tagged with a service.
 */

import { NextRequest, NextResponse } from "next/server";
import { getConfig } from "@/lib/config";
import { safeEqual } from "@/lib/secure";
import { explorerAddress, explorerTx, listSettlements } from "@/lib/settlement-log";
import { getBuyerAddress } from "@/lib/x402-client";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const cfg = getConfig();
  if (!cfg.statsToken) return NextResponse.json({ error: "Locked. Set STATS_TOKEN to enable." }, { status: 503 });
  if (!safeEqual(req.headers.get("x-stats-token") || "", cfg.statsToken)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const limit = Math.min(1000, Math.max(1, Number(new URL(req.url).searchParams.get("limit")) || 200));
  const rows = await listSettlements(limit);
  const own = new Set(cfg.ownWallets.map((w) => w.toLowerCase()));
  const buyer = getBuyerAddress();
  if (buyer) own.add(buyer.toLowerCase());
  const settlements = rows.map((r) => ({
    ...r,
    ours: own.has(r.payer.toLowerCase()),
    txUrl: explorerTx(r.network, r.tx),
    payerUrl: r.payer ? explorerAddress(r.network, r.payer) : null,
  }));
  return NextResponse.json(
    { count: settlements.length, since: "2026-12-24", settlements },
    { headers: { "Cache-Control": "no-store" } },
  );
}
