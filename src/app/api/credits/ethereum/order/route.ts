/**
 * Signature-free Ethereum credit pre-order (POST /api/credits/ethereum/order).
 *
 * WHY: restricted AI agent wallets (e.g. LCX AI wallets) can execute normal
 * ERC-20 USDC/USDT transfers on Ethereum L1, but often disable arbitrary
 * off-chain `personal_sign` messages so an agent cannot be tricked into signing
 * an off-chain permit.
 *
 * HOW IT STAYS UN-FRONTRUNNABLE (even against Ethereum mempool watchers):
 *   1. Before broadcasting the transfer, the caller registers `{sender, usd}`.
 *   2. We lock a unique 4-digit sub-cent micro-unit tag (`0.000001`–`0.009999`)
 *      under `(sender, exactMicro)` via Redis `SET NX` and return a one-time
 *      `orderSecret` (only its SHA-256 hash is stored).
 *   3. Even if a mempool bot sees the pending `transfer(payTo, exactMicro)` from
 *      `sender`, `(sender, exactMicro)` is already locked to this `orderId`, and
 *      the bot does not know `orderSecret`.
 *   4. The AI wallet sends a normal ERC-20 `transfer(payTo, exactAmount)` and
 *      claims with `{txHash, orderId, orderSecret}` — zero `personal_sign`.
 *      (+1 spendable cent is added on claim so the buyer never loses the sub-cent tag.)
 */

import { randomBytes, randomInt } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getConfig, getSiteUrl } from "@/lib/config";
import { kvConfigured, kvDel, kvSetChecked, kvSetNxResult } from "@/lib/kv";
import { clientIp, rateLimitKv } from "@/lib/rate-limit";
import {
  ETH_NETWORK,
  ETH_ORDER_KEEP_SEC,
  ETH_ORDER_TTL_SEC,
  MIN_CONFIRMATIONS,
  MIN_USD,
  ethCreditsOn,
  formatMicroUsdc,
  hashOrderSecret,
  type EthCreditOrder,
} from "@/lib/eth-credits";

export const dynamic = "force-dynamic";

const ZERO_ADDR = "0x0000000000000000000000000000000000000000";
const MAX_ORDER_USD = 10_000;

export async function POST(req: NextRequest) {
  if (!ethCreditsOn()) {
    return NextResponse.json({ error: "Paying with USDC or USDT on Ethereum is not enabled on this deployment." }, { status: 404 });
  }
  if (!kvConfigured()) {
    return NextResponse.json({ error: "Credits are unavailable (no durable store)." }, { status: 503 });
  }
  const cfg = getConfig();
  if (!cfg.payTo) {
    return NextResponse.json({ error: "Seller wallet not configured." }, { status: 503 });
  }

  const rl = await rateLimitKv(`ethcredit:order:rl:${clientIp(req)}`, 20, 300);
  if (!rl.ok) {
    return NextResponse.json({ error: `Rate limit: try again in ${Math.ceil(rl.retryAfterMs / 1000)}s.` }, { status: 429 });
  }

  let body: { sender?: unknown; usd?: unknown; tier?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body: send {\"sender\":\"0x…\",\"usd\":5}." }, { status: 400 });
  }

  const senderRaw = String(body.sender ?? "").trim();
  const sender = senderRaw.toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(sender) || sender === ZERO_ADDR) {
    return NextResponse.json({ error: "Pass sender: the 0x… Ethereum wallet address that will send the USDC or USDT transfer." }, { status: 400 });
  }

  const rawAmount = body.usd ?? body.tier;
  const usdNum = Number(rawAmount);
  if (rawAmount === undefined || rawAmount === null || rawAmount === "" || !Number.isFinite(usdNum) || usdNum < MIN_USD || usdNum > MAX_ORDER_USD) {
    return NextResponse.json(
      { error: `Pass usd between ${MIN_USD} and ${MAX_ORDER_USD} (e.g. 1, 5, 20, 50, 100, 250).` },
      { status: 400 },
    );
  }
  const cents = Math.round(usdNum * 100);
  if (Math.abs(cents - usdNum * 100) > 1e-6) {
    return NextResponse.json({ error: "usd may have at most 2 decimal places (cents)." }, { status: 400 });
  }

  const baseMicro = BigInt(cents) * 10_000n;
  let exactMicro: bigint | null = null;
  let tagKey = "";
  for (let attempt = 0; attempt < 8; attempt++) {
    const tag = BigInt(1 + randomInt(9999)); // 0.000001 .. 0.009999
    const candidate = baseMicro + tag;
    const candidateKey = `ethcredit:utag:${sender}:${candidate.toString()}`;
    const lock = await kvSetNxResult(candidateKey, ETH_ORDER_KEEP_SEC);
    if (lock === "error") {
      return NextResponse.json({ error: "Credits are temporarily unavailable (storage error): retry shortly." }, { status: 503 });
    }
    if (lock === "acquired") {
      exactMicro = candidate;
      tagKey = candidateKey;
      break;
    }
  }
  if (exactMicro === null) {
    return NextResponse.json(
      { error: "Too many open orders for this wallet and amount; complete an existing order or try another USD amount." },
      { status: 409 },
    );
  }

  const orderId = randomBytes(12).toString("hex");
  const orderSecret = `eos_${randomBytes(24).toString("hex")}`;
  const amountFormatted = formatMicroUsdc(exactMicro);
  const order: EthCreditOrder = {
    orderId,
    sender,
    usd: cents / 100,
    exactMicro: exactMicro.toString(),
    amountFormatted,
    secretHash: hashOrderSecret(orderSecret),
    createdAtSec: Math.floor(Date.now() / 1000),
  };

  const stored = await kvSetChecked(`ethcredit:order:${orderId}`, JSON.stringify(order), ETH_ORDER_KEEP_SEC);
  if (!stored.ok) {
    await kvDel(tagKey).catch(() => {});
    return NextResponse.json({ error: "Could not persist order right now: retry shortly." }, { status: 503 });
  }

  const site = getSiteUrl();
  return NextResponse.json(
    {
      orderId,
      orderSecret,
      sender,
      payTo: cfg.payTo,
      network: ETH_NETWORK,
      usd: order.usd,
      exactAmount: amountFormatted,
      exactAmountBaseUnits: order.exactMicro,
      acceptedAssets: [
        { symbol: "USDC", address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", decimals: 6 },
        { symbol: "USDT", address: "0xdAC17F958D2ee523a2206206994597C13D831ec7", decimals: 6 },
      ],
      minConfirmations: MIN_CONFIRMATIONS,
      expiresInSec: ETH_ORDER_TTL_SEC,
      claimEndpoint: `${site}/api/credits/ethereum`,
      how: [
        `1. From ${sender} on Ethereum mainnet, send EXACTLY ${amountFormatted} USDC or USDT (${order.exactMicro} base units) to ${cfg.payTo} with a standard ERC-20 transfer.`,
        `2. Wait ${MIN_CONFIRMATIONS} blocks (~30 s), then POST ${site}/api/credits/ethereum with {"txHash":"0x…","orderId":"${orderId}","orderSecret":"<your orderSecret>"} — no personal_sign needed.`,
        "3. Save orderSecret privately until claimed (shown once). You receive +1 bonus cent to more than cover the sub-cent micro-tag.",
      ],
    },
    { headers: { "cache-control": "no-store" } },
  );
}
