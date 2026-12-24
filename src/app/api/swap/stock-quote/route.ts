/**
 * The /swap page's stock quote: the same stock-safe-swap as the paid endpoint,
 * free for people signing with their own wallet on the page. Every rule holds:
 * the not-a-US-person statement, the US-request refusal (country from Vercel's
 * header, never from the query), stock checks GO, price vs reference, and the
 * transaction guards. STOP comes back with the failed rules and no transaction.
 *
 * Each quote costs upstream reads (LiFi, Chainlink, Base RPC), so it is limited
 * per IP and per day.
 */

import { NextRequest, NextResponse } from "next/server";
import { stockSafeSwap } from "@/lib/stock-safe-swap";
import { clientCountry, clientRegion, clientIp, rateLimit, globalCap } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const PER_DAY = 400;

export async function GET(req: NextRequest) {
  const ip = clientIp(req);
  const rl = rateLimit(`swapstock:${ip}`, 6, 60_000);
  if (!rl.ok) return NextResponse.json({ error: `Too many quotes — retry in ${Math.ceil(rl.retryAfterMs / 1000)}s` }, { status: 429 });
  const day = await globalCap("swapstock:all", PER_DAY, 86400);
  if (!day.ok) return NextResponse.json({ error: "The page has run today's stock checks — try again tomorrow, or use the stock-safe-swap API." }, { status: 429 });

  const p = req.nextUrl.searchParams;
  const params: Record<string, string> = {};
  for (const k of ["sell", "buy", "amount", "taker", "notUsPerson", "slippage"]) {
    const v = p.get(k);
    if (v) params[k] = v.slice(0, 100);
  }
  params.requestCountry = clientCountry(req);
  params.requestRegion = clientRegion(req);
  try {
    return NextResponse.json(await stockSafeSwap(params));
  } catch (e) {
    const msg = (e as Error).message.replace(/ ?—? ?not charged,?/i, "").trim();
    return NextResponse.json({ error: msg }, { status: /unavailable|unreachable|retry shortly/i.test(msg) ? 503 : 400 });
  }
}
