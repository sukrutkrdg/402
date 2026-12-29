/**
 * POST /api/wallet-check { address } — backs the free /wallet-check page.
 *
 * POST, so the address stays out of URLs and access logs. Nothing is stored; the
 * last answers are kept in this instance's memory for a minute. The limits are
 * tight because each check costs upstream quota: agents should call the paid
 * agent-wallet-audit or sol-wallet-audit instead.
 */
import { NextRequest, NextResponse } from "next/server";
import { clientIp, globalCap, rateLimitKv } from "@/lib/rate-limit";
import { EVM_ADDRESS, SOL_ADDRESS, walletCheck } from "@/lib/wallet-check";
import type { WalletCheck } from "@/lib/wallet-check-types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const TTL_MS = 60_000;
const recent = new Map<string, { at: number; value: Promise<WalletCheck> }>();
const reply = (body: object, status = 200, headers: Record<string, string> = {}) =>
  NextResponse.json(body, { status, headers: { "cache-control": "no-store", ...headers } });

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { address?: unknown } | null;
  const address = typeof body?.address === "string" ? body.address.trim() : "";
  if (!EVM_ADDRESS.test(address) && !SOL_ADDRESS.test(address)) {
    return reply({ error: "Paste a Base (0x…) or Solana wallet address." }, 400);
  }

  const rl = await rateLimitKv(`walletcheck:${clientIp(req)}`, 10, 600);
  if (!rl.ok) {
    return reply({ error: "That is 10 checks in 10 minutes. Please wait a little." }, 429, { "retry-after": String(Math.ceil(rl.retryAfterMs / 1000)) });
  }

  const key = address.startsWith("0x") ? address.toLowerCase() : address;
  const now = Date.now();
  for (const [k, v] of recent) if (now - v.at > TTL_MS) recent.delete(k);
  let hit = recent.get(key);
  if (!hit) {
    const cap = await globalCap("walletcheck", 1_000, 86_400);
    if (!cap.ok) return reply({ error: "Today's free checks are used up. Please try again tomorrow." }, 429, { "retry-after": String(Math.ceil(cap.retryAfterMs / 1000)) });
    hit = { at: now, value: walletCheck(address) };
    recent.set(key, hit);
  }
  try {
    return reply(await hit.value);
  } catch (err) {
    recent.delete(key);
    const message = err instanceof Error && /not a wallet/.test(err.message) ? err.message : null;
    if (!message) console.error("[wallet-check] failed:", err instanceof Error ? err.message.slice(0, 200) : "unknown");
    return reply({ error: message ?? "The wallet could not be read right now. Please try again shortly." }, message ? 400 : 503);
  }
}
