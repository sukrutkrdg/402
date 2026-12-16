/**
 * The /swap page's Base quote: the same 0x swap as the paid base-swap endpoint
 * (sellability check, integrator fee), free for people signing with their own
 * wallet on the page. The fee inside the swap is the revenue; rate-limited per IP.
 *
 * A pasted token address (not in the page lists) goes through safe-swap instead:
 * the token verdict first, and only on GO a quote. STOP comes back with the reason
 * and no transaction, so the page can never hand a person a swap into an AVOID or
 * UNKNOWN token. It costs our upstream reads, so it has its own tighter limits.
 */

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const CUSTOM_PER_DAY = 600;

import { NextRequest, NextResponse } from "next/server";
import { baseSwap } from "@/lib/base-swap";
import { safeSwap } from "@/lib/safe-swap";
import { clientIp, rateLimitKv } from "@/lib/rate-limit";
import { onBasePage, PAGE_QUOTES_PER_DAY } from "@/lib/swap-page-tokens";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const rl = await rateLimitKv(`swapbase:${clientIp(req)}`, 20, 60);
  if (!rl.ok) return NextResponse.json({ error: `Too many quotes — retry in ${Math.ceil(rl.retryAfterMs / 1000)}s` }, { status: 429 });
  const p = req.nextUrl.searchParams;
  const params: Record<string, string> = {};
  for (const k of ["sell", "buy", "amount", "taker", "slippage"]) {
    const v = p.get(k);
    if (v) params[k] = v;
  }
  const known = (t: string | undefined) => onBasePage(t) || ADDR.test(t ?? "");
  if (!(known(params.sell) && known(params.buy))) {
    return NextResponse.json({ error: "Pick a listed token or paste a Base token address (0x…)." }, { status: 400 });
  }
  if (!(onBasePage(params.sell) && onBasePage(params.buy))) {
    const ip = await rateLimitKv(`swapsafe:${clientIp(req)}`, 8, 60);
    if (!ip.ok) return NextResponse.json({ error: `Too many checks — retry in ${Math.ceil(ip.retryAfterMs / 1000)}s` }, { status: 429 });
    const all = await rateLimitKv("swapsafe:all", CUSTOM_PER_DAY, 86400);
    if (!all.ok) return NextResponse.json({ error: "The page has run today's token checks — try again tomorrow, or use the safe-swap API." }, { status: 429 });
    try {
      const r = (await safeSwap(params)) as unknown as { decision: string; reason: string; quote?: object; quotePreview?: object; verdict: unknown };
      const q = r.quote ?? r.quotePreview;
      if (q) return NextResponse.json({ ...q, decision: r.decision, reason: r.reason, verdict: r.verdict, insufficientBalance: !r.quote });
      return NextResponse.json({ decision: r.decision, reason: r.reason, verdict: r.verdict, blocked: true });
    } catch (e) {
      const msg = (e as Error).message.replace(/ ?—? ?not charged,?/i, "").trim();
      return NextResponse.json({ error: msg }, { status: /unavailable|unreachable|retry shortly|not configured/i.test(msg) ? 503 : 400 });
    }
  }
  const day = await rateLimitKv("swapbase:all", PAGE_QUOTES_PER_DAY, 86400);
  if (!day.ok) return NextResponse.json({ error: "The page has handed out today's quotes — try again tomorrow, or use the paid API." }, { status: 429 });
  try {
    return NextResponse.json(await baseSwap(params));
  } catch (e) {
    const msg = (e as Error).message.replace(/ ?—? ?not charged,?/i, "").trim();
    return NextResponse.json({ error: msg }, { status: /unavailable|unreachable|retry shortly|not configured/i.test(msg) ? 503 : 400 });
  }
}
