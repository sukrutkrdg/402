/**
 * The cross-chain tab's live price: a dry NEAR Intents quote for one of the
 * page's chain/token pairs, with the same service fee the real quote carries,
 * so "you receive" while typing matches what the deposit address will pay.
 * Nothing is reserved and no address is asked for. Free, rate-limited per IP.
 */

import { NextRequest, NextResponse } from "next/server";
import { crossAsset } from "@/lib/cross-chain-page";
import { intentsTokens, parseUnits } from "@/lib/near-rpc";
import { dryQuote, resolveAsset } from "@/lib/near-swap-quote";
import { swapFee } from "@/lib/near-swap";
import { clientIp, rateLimit, globalCap } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const PREVIEWS_PER_DAY = 6000;

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const from = q.get("from") ?? "";
  const to = q.get("to") ?? "";
  const amount = (q.get("amount") ?? "").trim();
  const a = crossAsset(from);
  const b = crossAsset(to);
  if (!a || !b) return NextResponse.json({ error: "Pick a chain and token on both sides." }, { status: 400 });
  if (a.chain.key === b.chain.key && a.token.sym === b.token.sym) return NextResponse.json({ error: "Pick two different assets." }, { status: 400 });
  if (!/^\d*\.?\d+$/.test(amount) || Number(amount) <= 0) return NextResponse.json({ error: "Enter an amount." }, { status: 400 });

  const rl = rateLimit(`swapprev:${clientIp(req)}`, 30, 60_000);
  if (!rl.ok) return NextResponse.json({ error: "Too many price checks, slow down a moment." }, { status: 429, headers: { "retry-after": String(Math.ceil(rl.retryAfterMs / 1000)) } });
  const day = await globalCap("swapprev:all", PREVIEWS_PER_DAY, 86400);
  if (!day.ok) return NextResponse.json({ error: "Live prices are paused for today; you can still get a deposit address." }, { status: 429 });

  try {
    const tokens = await intentsTokens();
    if (!tokens) throw new Error("NEAR Intents token list unavailable, retry shortly");
    const fa = resolveAsset(tokens, from);
    const ta = resolveAsset(tokens, to);
    if ("error" in fa || "error" in ta) throw new Error(("error" in fa ? fa : (ta as { error: string })).error);
    const base = parseUnits(amount, fa.decimals);
    if (!base) throw new Error(`Enter an amount of ${a.token.sym} with at most ${fa.decimals} decimals.`);
    const fee = swapFee();
    const r = await dryQuote(fa, ta, base, fee ? [{ recipient: fee.recipient, fee: fee.bps }] : undefined);
    return NextResponse.json(
      {
        amountIn: r.amountIn,
        amountInUsd: r.amountInUsd,
        amountOut: r.amountOut,
        amountOutUsd: r.amountOutUsd,
        minAmountOut: r.minAmountOut,
        costPct: r.costPct,
        timeEstimateSec: r.timeEstimateSec,
        serviceFeeBps: fee?.bps ?? 0,
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (e) {
    const msg = (e as Error).message.replace(/ ?—? ?not charged,?/i, "").trim();
    const upstream = /unavailable|unreachable|retry shortly|retry in a few minutes/i.test(msg);
    return NextResponse.json({ error: msg.replace(/^No quote: /, "") }, { status: upstream ? 503 : 400 });
  }
}
