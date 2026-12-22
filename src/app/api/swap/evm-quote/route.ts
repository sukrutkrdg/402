/**
 * The /swap page's quote on Arbitrum and the EVM chains of evm-chains.ts: the
 * same as /api/swap/base-quote, one chain picker away. A listed major on both
 * sides gets the plain guarded quote (swapOn); any other token address goes
 * through safe-swap, so the page never hands a person a swap into an AVOID or
 * UNKNOWN token. Unlisted chains (listed: false) are refused. Shares the Base
 * page's per-IP and daily limits.
 */

import { NextRequest, NextResponse } from "next/server";
import type { SwapChain } from "@/lib/base-swap";
import { guardedSwapOn, safeSwapOn, type SafeSwapChain } from "@/lib/safe-swap";
import { ARB_SAFE } from "@/lib/arb-swap";
import { EVM_CHAINS } from "@/lib/evm-chains";
import { safeChainOf } from "@/lib/evm-swap";
import { clientIp, rateLimitKv } from "@/lib/rate-limit";
import { PAGE_QUOTES_PER_DAY } from "@/lib/swap-page-tokens";

export const dynamic = "force-dynamic";

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const CUSTOM_PER_DAY = 600;

function pageChain(key: string): SafeSwapChain | null {
  if (key === "arbitrum") return ARB_SAFE;
  const def = EVM_CHAINS.find((d) => d.key === key && d.listed);
  return def ? safeChainOf(def) : null;
}

const isMajor = (chain: SwapChain, address: string) =>
  Object.values(chain.majors).some((m) => m.address.toLowerCase() === address.toLowerCase());

const errorResponse = (e: unknown) => {
  const msg = (e as Error).message.replace(/ ?—? ?not charged,?/i, "").trim();
  return NextResponse.json({ error: msg }, { status: /unavailable|unreachable|retry shortly|not configured/i.test(msg) ? 503 : 400 });
};

export async function GET(req: NextRequest) {
  const rl = await rateLimitKv(`swapbase:${clientIp(req)}`, 20, 60);
  if (!rl.ok) return NextResponse.json({ error: `Too many quotes — retry in ${Math.ceil(rl.retryAfterMs / 1000)}s` }, { status: 429 });
  const p = req.nextUrl.searchParams;
  const cfg = pageChain(p.get("chain") ?? "");
  if (!cfg) return NextResponse.json({ error: "Pick a chain the page serves (see /api/chains)." }, { status: 400 });
  const params: Record<string, string> = {};
  for (const k of ["sell", "buy", "amount", "taker", "slippage"]) {
    const v = p.get(k);
    if (v) params[k] = v;
  }
  // The page sends addresses only: a symbol here would be a copy of the paid API's naming.
  if (!(ADDR.test(params.sell ?? "") && ADDR.test(params.buy ?? ""))) {
    return NextResponse.json({ error: `Pick a listed token or paste a ${cfg.chain.name} token address (0x…).` }, { status: 400 });
  }
  if (!(isMajor(cfg.chain, params.sell) && isMajor(cfg.chain, params.buy))) {
    const ip = await rateLimitKv(`swapsafe:${clientIp(req)}`, 8, 60);
    if (!ip.ok) return NextResponse.json({ error: `Too many checks — retry in ${Math.ceil(ip.retryAfterMs / 1000)}s` }, { status: 429 });
    const all = await rateLimitKv("swapsafe:all", CUSTOM_PER_DAY, 86400);
    if (!all.ok) return NextResponse.json({ error: "The page has run today's token checks — try again tomorrow, or use the safe-swap API." }, { status: 429 });
    try {
      const r = (await safeSwapOn(cfg, params)) as unknown as { decision: string; reason: string; quote?: object; quotePreview?: object; verdict: unknown };
      const q = r.quote ?? r.quotePreview;
      if (q) return NextResponse.json({ ...q, decision: r.decision, reason: r.reason, verdict: r.verdict, insufficientBalance: !r.quote });
      return NextResponse.json({ decision: r.decision, reason: r.reason, verdict: r.verdict, blocked: true });
    } catch (e) {
      return errorResponse(e);
    }
  }
  const day = await rateLimitKv("swapbase:all", PAGE_QUOTES_PER_DAY, 86400);
  if (!day.ok) return NextResponse.json({ error: "The page has handed out today's quotes — try again tomorrow, or use the paid API." }, { status: 429 });
  try {
    return NextResponse.json(await guardedSwapOn(cfg.chain, params));
  } catch (e) {
    return errorResponse(e);
  }
}
