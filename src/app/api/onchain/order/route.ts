/**
 * Signature-free Base on-chain service pre-order (POST /api/onchain/order).
 *
 * Lets restricted Base AI wallets (that disable arbitrary `personal_sign`) pay
 * per call on the `/api/onchain/[service]` rail via a plain Base USDC ERC-20
 * transfer without front-running risk.
 */

import { randomBytes, randomInt } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getConfig, getSiteUrl, USDC_BASE } from "@/lib/config";
import { effectivePriceFor } from "@/lib/effective-price";
import { kvConfigured, kvDel, kvSetChecked, kvSetNxResult } from "@/lib/kv";
import {
  ONCHAIN_ORDER_KEEP_SEC,
  ONCHAIN_ORDER_TTL_SEC,
  formatBaseUsdcMicro,
  hashOnchainOrderSecret,
  type OnchainServiceOrder,
} from "@/lib/onchain-order";
import { priceMills } from "@/lib/price";
import { clientIp, rateLimitKv } from "@/lib/rate-limit";
import { getService } from "@/lib/services";

export const dynamic = "force-dynamic";

const ZERO_ADDR = "0x0000000000000000000000000000000000000000";

export async function POST(req: NextRequest) {
  if (!kvConfigured()) {
    return NextResponse.json({ error: "On-chain pre-orders are unavailable (no durable store)." }, { status: 503 });
  }
  const cfg = getConfig();
  if (!cfg.payTo) {
    return NextResponse.json({ error: "Seller wallet not configured." }, { status: 503 });
  }

  const rl = await rateLimitKv(`onchain:order:rl:${clientIp(req)}`, 30, 60);
  if (!rl.ok) {
    return NextResponse.json({ error: `Rate limit — retry in ${Math.ceil(rl.retryAfterMs / 1000)}s.` }, { status: 429 });
  }

  let body: { service?: unknown; sender?: unknown; params?: Record<string, unknown> };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body: send {\"service\":\"token-verdict\",\"sender\":\"0x…\"}." }, { status: 400 });
  }

  const serviceId = String(body.service ?? "").trim();
  const service = getService(serviceId);
  if (!service) return NextResponse.json({ error: `Unknown service: ${serviceId}` }, { status: 404 });
  if (service.id === "buy-credits") {
    return NextResponse.json({ error: "buy-credits is not available on the on-chain rail — use x402 or /api/credits/ethereum." }, { status: 400 });
  }

  const sender = String(body.sender ?? "").trim().toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(sender) || sender === ZERO_ADDR) {
    return NextResponse.json({ error: "Pass sender: the 0x… Base wallet address that will send the USDC transfer." }, { status: 400 });
  }

  // Build a synthetic URL with the caller's intended service params so dynamic pricing matches redemption.
  const site = getSiteUrl();
  const qs = new URLSearchParams();
  if (body.params && typeof body.params === "object") {
    for (const [k, v] of Object.entries(body.params)) {
      if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
    }
  }
  const syntheticReq = new NextRequest(`${site}/api/onchain/${encodeURIComponent(service.id)}${qs.size ? `?${qs}` : ""}`);
  const requiredPrice = await effectivePriceFor(service, syntheticReq);
  const baseMicro = BigInt(priceMills(requiredPrice)) * 1_000n;

  let exactMicro: bigint | null = null;
  let tagKey = "";
  for (let attempt = 0; attempt < 8; attempt++) {
    const tag = BigInt(1 + randomInt(999)); // +0.000001 .. +0.000999 USDC (< $0.001)
    const candidate = baseMicro + tag;
    const candidateKey = `onchain:utag:${sender}:${candidate.toString()}`;
    const lock = await kvSetNxResult(candidateKey, ONCHAIN_ORDER_KEEP_SEC);
    if (lock === "error") {
      return NextResponse.json({ error: "Order storage temporarily unavailable — retry shortly." }, { status: 503 });
    }
    if (lock === "acquired") {
      exactMicro = candidate;
      tagKey = candidateKey;
      break;
    }
  }
  if (exactMicro === null) {
    return NextResponse.json({ error: "Too many open orders for this wallet and service; redeem or wait for expiry." }, { status: 409 });
  }

  const orderId = randomBytes(12).toString("hex");
  const orderSecret = `oos_${randomBytes(24).toString("hex")}`;
  const amountFormatted = formatBaseUsdcMicro(exactMicro);
  const order: OnchainServiceOrder = {
    orderId,
    service: service.id,
    sender,
    priceUsd: requiredPrice,
    exactMicro: exactMicro.toString(),
    amountFormatted,
    secretHash: hashOnchainOrderSecret(orderSecret),
    createdAtSec: Math.floor(Date.now() / 1000),
  };

  const stored = await kvSetChecked(`onchain:order:${orderId}`, JSON.stringify(order), ONCHAIN_ORDER_KEEP_SEC);
  if (!stored.ok) {
    await kvDel(tagKey).catch(() => {});
    return NextResponse.json({ error: "Could not persist order — retry shortly." }, { status: 503 });
  }

  return NextResponse.json(
    {
      orderId,
      orderSecret,
      service: service.id,
      sender,
      network: "eip155:8453",
      asset: "USDC",
      assetAddress: USDC_BASE,
      payTo: cfg.payTo,
      exactAmount: amountFormatted,
      exactAmountBaseUnits: order.exactMicro,
      expiresInSec: ONCHAIN_ORDER_TTL_SEC,
      redeemEndpoint: `${site}/api/onchain/${service.id}${qs.size ? `?${qs}&txHash=0x…` : "?txHash=0x…"}`,
      redeemHeaders: {
        "x-order-id": orderId,
        "x-order-secret": "<your orderSecret>",
      },
    },
    { headers: { "cache-control": "no-store" } },
  );
}
