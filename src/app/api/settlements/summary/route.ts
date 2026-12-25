/**
 * Sales by service for the /stats chart — OWNER ONLY (STATS_TOKEN gated).
 *
 * Today, last 7 days, last 30 days and all time, per service, plus a 30-day
 * daily series. ?ours=1 includes our own wallets (default: external only).
 * One read costs ~31 KV commands and runs only when the owner opens /stats.
 */

import { NextRequest, NextResponse } from "next/server";
import { getConfig } from "@/lib/config";
import { safeEqual } from "@/lib/secure";
import { SERVICES } from "@/lib/services";
import { kvGet, kvPipeline, kvSetNx } from "@/lib/kv";
import { isOwnPayer, listSettlements } from "@/lib/settlement-log";
import { SINCE_KEY, foldSales, lastDays, readAll, readDays, saleCommands } from "@/lib/sales-by-service";

export const dynamic = "force-dynamic";

/** One-time: count settlement-log rows that predate the aggregates. */
async function backfillOnce(): Promise<void> {
  if (!(await kvSetNx("settlement:agg:seeded", 400 * 86400))) return;
  const since = await kvGet(SINCE_KEY);
  const rows = (await listSettlements(1000)).filter((r) => !since || r.at < since);
  const cmds = rows.flatMap((r) => saleCommands(r.at, r.service, r.price, isOwnPayer(r.payer)).filter((c) => c[0] !== "SET"));
  for (let i = 0; i < cmds.length; i += 200) await kvPipeline(cmds.slice(i, i + 200));
}

export async function GET(req: NextRequest) {
  const cfg = getConfig();
  if (!cfg.statsToken) return NextResponse.json({ error: "Locked. Set STATS_TOKEN to enable." }, { status: 503 });
  if (!safeEqual(req.headers.get("x-stats-token") || "", cfg.statsToken)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const includeOurs = new URL(req.url).searchParams.get("ours") === "1";
  await backfillOnce().catch(() => {});

  const days = lastDays(30);
  const [dayHashes, all] = await Promise.all([readDays(days), readAll()]);
  const name = Object.fromEntries(SERVICES.map((s) => [s.id, s.name]));
  const named = (rows: ReturnType<typeof foldSales>) => rows.map((r) => ({ ...r, name: name[r.service] ?? r.service }));

  return NextResponse.json(
    {
      since: (await kvGet(SINCE_KEY).catch(() => null)) ?? null,
      includeOurs,
      periods: {
        day: named(foldSales(dayHashes.slice(-1), includeOurs)),
        week: named(foldSales(dayHashes.slice(-7), includeOurs)),
        month: named(foldSales(dayHashes, includeOurs)),
        all: named(foldSales([all], includeOurs)),
      },
      daily: days.map((date, i) => {
        const rows = foldSales([dayHashes[i]], includeOurs);
        return {
          date,
          calls: rows.reduce((n, r) => n + r.calls, 0),
          usd: +rows.reduce((n, r) => n + r.usd, 0).toFixed(4),
          services: named(rows),
        };
      }),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
