/**
 * Return unused prepaid credit principal back to the wallet that paid.
 *
 * GET  ?refundId=crf_…          → status of a refund (queued | submitted + txHash | sent = confirmed on-chain)
 * GET  (with x-credit-token)    → non-destructive quote of refundable principal
 * GET  (no args)                → instructions & rules
 * POST (with x-credit-token OR signed {address, issuedAt, signature})
 *      → atomically burns the parent credit token (stopping all Fleet children
 *        under it) and refunds unspent paid principal EXCLUSIVELY to the
 *        original paying wallet, retried until confirmed (src/lib/refund-payout.ts).
 */

import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createPublicClient, verifyMessage } from "viem";
import { base, mainnet } from "viem/chains";
import { baseTransport } from "@/lib/base-transport";
import { getSiteUrl } from "@/lib/config";
import {
  CreditRefundError,
  MIN_REFUND_CENTS_BASE,
  MIN_REFUND_CENTS_ETH,
  creditRefundMessage,
  getRefundStatus,
  quoteTokenRefund,
  refundByOwnerWallet,
  refundByToken,
} from "@/lib/credit-refund";
import { ethTransport } from "@/lib/eth-transport";
import { publicRefund } from "@/lib/refund-payout";
import { kvConfigured, kvDel, kvSetNxResult } from "@/lib/kv";
import { clientIp, rateLimitKv } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const WINDOW_MS = 10 * 60 * 1000;

export async function GET(req: NextRequest) {
  const site = getSiteUrl();
  const url = new URL(req.url);
  const refundId = (url.searchParams.get("refundId") || "").trim();
  const payoutNetwork = url.searchParams.get("payoutNetwork");

  if (refundId) {
    let rec;
    try {
      rec = await getRefundStatus(refundId);
    } catch (e) {
      if (e instanceof CreditRefundError) return NextResponse.json({ error: e.message }, { status: e.status });
      throw e;
    }
    if (!rec) return NextResponse.json({ error: "Unknown refundId." }, { status: 404 });
    return NextResponse.json(publicRefund(rec), { headers: { "cache-control": "no-store" } });
  }

  const token = (req.headers.get("x-credit-token") || "").trim();
  if (token) {
    try {
      const quote = await quoteTokenRefund(token, payoutNetwork);
      return NextResponse.json(quote, { headers: { "cache-control": "no-store" } });
    } catch (e) {
      if (e instanceof CreditRefundError) {
        return NextResponse.json({ error: e.message }, { status: e.status });
      }
      return NextResponse.json({ error: "Could not compute refund quote." }, { status: 500 });
    }
  }

  return NextResponse.json({
    endpoint: `${site}/api/credits/refund`,
    summary:
      "When an owner pauses or retires an agent, unused paid credit principal can be returned to the exact 0x… wallet that originally paid on-chain.",
    fleetNote:
      "Pausing a Fleet child token (PATCH /api/credits/fleet/<id> {\"status\":\"paused\"}) already leaves 100% of unspent credit on your parent token immediately — children hold no separate locked balance. Call this refund endpoint only when you want to close the parent balance and return unused paid USDC/USDT back to the paying wallet.",
    rules: [
      "Recipient is strictly locked to the original on-chain paying wallet (never a custom destination address).",
      "Refundable amount = min(remainingCredit, max(0, paidUsd - spentCreditUsd)). Promotional prepay bonus (+10% to +50%) is non-cash.",
      `Minimum on-chain refund: $${(MIN_REFUND_CENTS_BASE / 100).toFixed(2)} on Base (eip155:8453), $${(MIN_REFUND_CENTS_ETH / 100).toFixed(2)} on Ethereum L1 (eip155:1). Ethereum payers with <$1.00 left may pass {"payoutNetwork":"eip155:8453"} to receive Base USDC at the same 0x wallet.`,
      "Authorize with EITHER the parent `x-credit-token` header (no wallet signature required — ideal for restricted AI wallets) OR a personal_sign signature from the paying wallet.",
    ],
    preview: `GET ${site}/api/credits/refund with header x-credit-token: ck_…`,
    executeWithToken: `POST ${site}/api/credits/refund with header x-credit-token: ck_… (optional JSON body {"payoutNetwork":"eip155:8453"})`,
    executeWithSignature: `POST ${site}/api/credits/refund with JSON {"address":"0x…","issuedAt":"<ISO-8601>","signature":"0x…"}`,
  });
}

export async function POST(req: NextRequest) {
  if (!kvConfigured()) {
    return NextResponse.json({ error: "Credits are unavailable (no durable store)." }, { status: 503 });
  }

  const rl = await rateLimitKv(`credit:refund:rl:${clientIp(req)}`, 6, 300);
  if (!rl.ok) {
    return NextResponse.json({ error: `Rate limit: try again in ${Math.ceil(rl.retryAfterMs / 1000)}s.` }, { status: 429 });
  }

  let body: { address?: string; issuedAt?: string; signature?: string; payoutNetwork?: string } = {};
  try {
    const text = await req.text();
    if (text.trim()) body = JSON.parse(text) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const site = getSiteUrl();
  const token = (req.headers.get("x-credit-token") || "").trim();

  // Path 1: Authenticated by the parent x-credit-token header (zero wallet signature needed;
  // payout is strictly locked to the verified original on-chain payer).
  if (token) {
    try {
      const rec = await refundByToken(token, body.payoutNetwork);
      return NextResponse.json(
        {
          ...publicRefund(rec),
          checkStatus: `${site}/api/credits/refund?refundId=${rec.refundId}`,
          note:
            rec.status === "sent"
              ? `Sent $${rec.refundedUsd.toFixed(2)} ${rec.asset} on ${rec.payoutNetwork} back to paying wallet ${rec.recipient}.`
              : rec.status === "submitted"
                ? `$${rec.refundedUsd.toFixed(2)} ${rec.asset} to paying wallet ${rec.recipient} is broadcast on ${rec.payoutNetwork} and waiting for confirmation. Poll checkStatus until status is "sent".`
                : `Credit token burned atomically and $${rec.refundedUsd.toFixed(2)} ${rec.asset} refund queued exclusively to paying wallet ${rec.recipient} on ${rec.payoutNetwork}. Poll checkStatus for txHash.`,
        },
        { headers: { "cache-control": "no-store" } },
      );
    } catch (e) {
      if (e instanceof CreditRefundError) {
        return NextResponse.json({ error: e.message }, { status: e.status });
      }
      return NextResponse.json({ error: "Could not complete the refund. Check your balance before retrying." }, { status: 500 });
    }
  }

  // Path 2: Authenticated by a signature from the paying wallet (works even if the ck_ token was lost).
  const address = String(body.address ?? "").trim();
  const issuedAt = String(body.issuedAt ?? "").trim();
  const signature = String(body.signature ?? "").trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(address) || !/^0x[0-9a-fA-F]+$/.test(signature)) {
    return NextResponse.json(
      {
        error:
          "Authenticate with EITHER the parent `x-credit-token` header OR JSON {\"address\":\"0x…\",\"issuedAt\":\"<ISO>\",\"signature\":\"0x…\"} signed by the wallet that paid.",
      },
      { status: 401 },
    );
  }

  const issued = Date.parse(issuedAt);
  if (!Number.isFinite(issued) || Math.abs(Date.now() - issued) > WINDOW_MS) {
    return NextResponse.json({ error: "This signed refund request expired. Sign again with a fresh issuedAt timestamp." }, { status: 400 });
  }

  const message = creditRefundMessage(address, issuedAt);
  let valid = false;
  try {
    valid = await verifyMessage({ address: address as `0x${string}`, message, signature: signature as `0x${string}` });
  } catch {
    valid = false;
  }
  if (!valid) {
    const clients = [
      createPublicClient({ chain: base, transport: baseTransport(8000) }),
      createPublicClient({ chain: mainnet, transport: ethTransport(8000) }),
    ];
    for (const c of clients) {
      try {
        if (await c.verifyMessage({ address: address as `0x${string}`, message, signature: signature as `0x${string}` })) {
          valid = true;
          break;
        }
      } catch {
        /* try next chain */
      }
    }
  }
  if (!valid) {
    return NextResponse.json({ error: "Signature does not match that address.", message }, { status: 401 });
  }

  const canonicalSig = `0x${signature.replace(/^0x/i, "").toLowerCase()}`;
  const sigId = createHash("sha256").update(canonicalSig).digest("hex").slice(0, 32);
  const sigKey = `credit:refund:sig:${sigId}`;
  const lock = await kvSetNxResult(sigKey, 3600);
  if (lock === "error") {
    return NextResponse.json({ error: "Refund storage temporarily unavailable — retry shortly." }, { status: 503 });
  }
  if (lock === "held") {
    return NextResponse.json({ error: "This signature was already used. Sign again." }, { status: 409 });
  }

  try {
    const refunds = await refundByOwnerWallet(address, body.payoutNetwork);
    const totalUsd = +refunds.reduce((s, r) => s + r.refundedUsd, 0).toFixed(2);
    return NextResponse.json(
      {
        recipient: address.toLowerCase(),
        totalRefundedUsd: totalUsd,
        tokensRefunded: refunds.length,
        refunds: refunds.map((r) => ({ ...publicRefund(r), checkStatus: `${site}/api/credits/refund?refundId=${r.refundId}` })),
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (e) {
    await kvDel(sigKey).catch(() => {});
    if (e instanceof CreditRefundError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    return NextResponse.json({ error: "Could not complete the refund. Check your balance before retrying." }, { status: 500 });
  }
}
