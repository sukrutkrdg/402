/**
 * BUYER — pays for a marketplace service and returns the result + onchain proof.
 *
 * Flow:
 *   1. Resolve the service and build its protected URL.
 *   2. Call it with the payment-enabled fetch. On the 402, the SDK creates a
 *      USDC payment (with our client Builder Code `s`) and retries.
 *   3. Decode the `X-PAYMENT-RESPONSE` header to read the settlement tx hash.
 *   4. Log the payment so the dashboard can show attribution.
 */

import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { decodePaymentResponseHeader } from "@x402/fetch";
import { getPayingFetch } from "@/lib/x402-client";
import { getService } from "@/lib/services";
import { tierPrice } from "@/lib/credits";
import { recordPayment } from "@/lib/store";
import { getConfig, getSiteUrl } from "@/lib/config";
import { rateLimitKv, clientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
// The paying flow (402 → sign → settle → handler) exceeds the default
// serverless duration; without this the function 502s mid-payment.
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const cfg = getConfig();

  // 1) Master switch — disable spending entirely on public/showcase deploys.
  if (!cfg.enableBuyer) {
    return NextResponse.json(
      { error: "Buying is disabled on this deployment (view-only showcase)." },
      { status: 403 },
    );
  }

  let body: { serviceId?: string; params?: Record<string, string>; token?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const service = getService(body.serviceId || "");
  if (!service) {
    return NextResponse.json({ error: "Unknown service" }, { status: 404 });
  }

  if (service.id === "buy-credits") {
    return NextResponse.json(
      { error: "buy-credits cannot be purchased through the server buyer — use /api/x402/buy-credits." },
      { status: 403 },
    );
  }

  const production = process.env.VERCEL_ENV === "production" || process.env.NODE_ENV === "production";
  if (production && !cfg.buyAccessToken) {
    return NextResponse.json(
      { error: "BUY_ACCESS_TOKEN is required when the server buyer is enabled in production." },
      { status: 503 },
    );
  }

  // Header only (not body) so the secret doesn't end up in request logs.
  if (cfg.buyAccessToken) {
    const provided = Buffer.from(req.headers.get("x-buy-token") || "");
    const expected = Buffer.from(cfg.buyAccessToken);
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      return NextResponse.json({ error: "Invalid or missing access token." }, { status: 401 });
    }
  }

  // 3) Per-IP rate limit to blunt spamming of the spend endpoint. KV-backed so
  // the cap is shared across serverless instances (not `limit × instances`).
  const ip = clientIp(req);
  const rl = await rateLimitKv(`buy:${ip}`, 5, 60);
  if (!rl.ok) {
    return NextResponse.json(
      { error: `Rate limit: try again in ${Math.ceil(rl.retryAfterMs / 1000)}s.` },
      { status: 429, headers: { "retry-after": String(Math.ceil(rl.retryAfterMs / 1000)) } },
    );
  }

  // 4) Extra guard on the expensive/metered services. Without a configured
  // BUY_ACCESS_TOKEN a public URL lets anyone drive AI (Anthropic-cost) and
  // metered-upstream calls; cap those hard per IP so the public endpoint stays open for the
  // cheap onchain calls but the cost-drain vector is bounded. Setting
  // BUY_ACCESS_TOKEN or ENABLE_BUYER=false remains the full lockdown.
  if (!cfg.buyAccessToken && (service.category === "AI" || service.noFreeTier)) {
    const rlAi = await rateLimitKv(`buy-costly:${ip}`, 3, 3600);
    if (!rlAi.ok) {
      return NextResponse.json(
        {
          error:
            "This service is rate-limited without an access token. Set one for unrestricted use.",
        },
        { status: 429, headers: { "retry-after": String(Math.ceil(rlAi.retryAfterMs / 1000)) } },
      );
    }
  }

  // The amount that actually settles for a variable-price service (buy-credits is
  // priced by `tier`) differs from the base `service.price` shown in the catalog.
  // Log the real settled price so payment records / revenue estimates aren't wrong.
  const settledPrice = service.id === "buy-credits" ? tierPrice(body.params?.tier || "") : service.price;

  // Our own origin from config, never the request Host header (audit 2026-12-24).
  const origin = getSiteUrl();
  const target = new URL(`/api/x402/${service.id}`, origin);
  for (const p of service.params) {
    const v = body.params?.[p.name];
    // Cap each value so large AI inputs stay within URL length limits.
    if (v) target.searchParams.set(p.name, v.slice(0, 5000));
  }

  let payingFetch: ReturnType<typeof getPayingFetch>;
  try {
    payingFetch = getPayingFetch();
  } catch (err) {
    const message = err instanceof Error ? err.message : "Buyer misconfigured";
    return NextResponse.json({ error: message }, { status: 503 });
  }

  let res: Response;
  try {
    // Force the paid flow (skip free tier) so this endpoint always settles a real payment.
    res = await payingFetch(target.toString(), { headers: { "x-x402-force": "1" } });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Payment failed";
    return NextResponse.json({ error: `Payment failed: ${message}` }, { status: 502 });
  }

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    // Surface payment/verification headers so facilitator rejections are diagnosable.
    const hdrs: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      if (/payment|x402|error/i.test(k)) hdrs[k] = v.slice(0, 300);
    });
    return NextResponse.json(
      { error: `Upstream returned ${res.status}`, detail: text.slice(0, 500), headers: hdrs },
      { status: 502 },
    );
  }

  const result = await res.json();

  // Settlement details live in the PAYMENT-RESPONSE header (x402 v2 emits it
  // without the legacy `X-` prefix; accept both for safety).
  let txHash = "";
  let network = "";
  let payer: string | undefined;
  const settleHeader =
    res.headers.get("payment-response") || res.headers.get("x-payment-response");
  if (settleHeader) {
    try {
      const settle = decodePaymentResponseHeader(settleHeader);
      txHash = settle.transaction;
      network = settle.network;
      payer = settle.payer;
    } catch {
      // leave settlement fields blank if header can't be decoded
    }
  }

  if (txHash) {
    await recordPayment({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      serviceId: service.id,
      serviceName: service.name,
      price: settledPrice,
      txHash,
      network,
      payer,
      appCode: cfg.appBuilderCode,
      clientCode: cfg.clientBuilderCode,
      createdAt: new Date().toISOString(),
    });
  }

  return NextResponse.json({
    service: service.id,
    result,
    payment: {
      txHash,
      network,
      payer,
      price: settledPrice,
      appCode: cfg.appBuilderCode,
      clientCode: cfg.clientBuilderCode,
    },
  });
}
