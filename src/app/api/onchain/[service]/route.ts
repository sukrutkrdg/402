/**
 * ON-CHAIN pay rail (opt-in) — the leaderboard-friendly alternative to gasless x402.
 *
 * The default mini-app flow pays gaslessly (EIP-3009 signature settled by the
 * facilitator), so the buyer never broadcasts a transaction — which means the
 * Base App dashboard never counts them as a "transacting user". This route lets a
 * user instead broadcast a REAL USDC transfer from their own Base App wallet and
 * then redeem the report: the wallet is the on-chain sender, so it registers as a
 * Base App transacting user and can climb the App Rankings.
 *
 * Flow: client sends USDC transfer(payTo, price) → gets txHash → signs
 * onchainRedeemMessage(txHash) with the same wallet → POSTs both here
 * (?txHash=…, header x-payer-signature or ?sig=…).
 * We verify the transfer on-chain (success, to=payTo, value≥price, recent, not
 * already redeemed) and run the SAME service handler. Fully parallel to the x402
 * route — nothing about the gasless path changes.
 */

import { NextRequest, NextResponse } from "next/server";
import { createPublicClient, decodeEventLog, parseAbiItem } from "viem";
import { base } from "viem/chains";
import { baseTransport } from "@/lib/base-transport";
import { getService } from "@/lib/services";
import { getConfig, USDC_BASE } from "@/lib/config";
import { clientIp, rateLimitKv } from "@/lib/rate-limit";
import { logUsage, srcHash } from "@/lib/usage";
import { kvSetNxResult, kvDel, kvSetChecked } from "@/lib/kv";
import { saveSample } from "@/lib/sample-cache";
import { priceMills } from "@/lib/price";
import { claimCoupon, effectivePriceFor, paramsFrom } from "@/lib/effective-price";
import { isRefundable, withBaseReceipt } from "@/lib/envelope";
import { refusalView } from "@/lib/preview";
import { recordSettlement } from "@/lib/settlement-log";
import { onchainRedeemMessage } from "@/lib/onchain-proof";
import { ONCHAIN_MAX_PAYMENT_AGE_SEC, consumeOnchainOrder, lookupAndVerifyOnchainOrder, type OnchainServiceOrder } from "@/lib/onchain-order";
import { hasAuthorizationUsed, isSwapFeePayment, paidBeforeOrder, touchesPermit2Settlement } from "@/lib/settlement-guards";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
const RESERVE_SEC = 180; // > maxDuration
const USED_SEC = 60 * 60 * 24 * 30;

const TRANSFER = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
const USDC = USDC_BASE.toLowerCase();
const USDC_SET: ReadonlySet<string> = new Set([USDC]);

// priceMills, paramsFrom and effectivePriceFor are shared with the x402 and credit rails.

/** Same honest error mapping as the x402 route: 400 bad input, 502 upstream, else 500. */
function handlerErrorResponse(err: unknown): NextResponse {
  const raw = err instanceof Error ? err.message : "Service error";
  const message = raw.replace(/https?:\/\/\S+/g, "[upstream]").slice(0, 300);
  const m = raw.toLowerCase();
  const status = /provide|missing|valid|invalid|required|no .*found|no .*data|no .*available|no price/.test(m)
    ? 400
    : /unavailable|failed|responded \d|timeout|fetch/.test(m)
      ? 502
      : 500;
  return NextResponse.json({ error: message }, { status });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ service: string }> }) {
  const { service: serviceId } = await ctx.params;
  const service = getService(serviceId);
  if (!service) return NextResponse.json({ error: `Unknown service: ${serviceId}` }, { status: 404 });
  // buy-credits mints spendable balance — it must only be bought through a real
  // x402 settlement, never this redemption rail.
  if (service.id === "buy-credits") {
    return NextResponse.json({ error: "buy-credits is not available on the on-chain rail — use x402." }, { status: 400 });
  }

  const rl = await rateLimitKv(`onchain:${clientIp(req)}`, 30, 60);
  if (!rl.ok) {
    return NextResponse.json(
      { error: `Rate limit — retry in ${Math.ceil(rl.retryAfterMs / 1000)}s` },
      { status: 429, headers: { "retry-after": String(Math.ceil(rl.retryAfterMs / 1000)) } },
    );
  }

  const cfg = getConfig();
  if (!cfg.payTo) return NextResponse.json({ error: "Seller wallet not configured." }, { status: 503 });
  const payTo = cfg.payTo.toLowerCase();

  const url = new URL(req.url);
  const txHash = (url.searchParams.get("txHash") || "").trim().toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(txHash)) {
    return NextResponse.json({ error: "Provide the on-chain payment txHash (?txHash=0x…)." }, { status: 400 });
  }

  // Optional signature-free pre-order verification BEFORE touching onchain:tx:<txHash>,
  // so invalid order probes can never hold the txHash lock.
  const orderIdRaw = (req.headers.get("x-order-id") || url.searchParams.get("orderId") || "").trim();
  const orderSecretRaw = (req.headers.get("x-order-secret") || url.searchParams.get("orderSecret") || "").trim();
  let viaOrder: OnchainServiceOrder | null = null;
  if (orderIdRaw || orderSecretRaw) {
    const check = await lookupAndVerifyOnchainOrder(orderIdRaw, orderSecretRaw, service.id);
    if (!check.ok) {
      return NextResponse.json({ error: check.error }, { status: check.status });
    }
    viaOrder = check.order;
  }

  // One report per settlement tx. Reserve the hash ATOMICALLY (SET NX) so N
  // concurrent submits of the same txHash can't all pass the check before any
  // writes — otherwise one $1 payment could redeem many reports at once. The
  // reservation is released below only if we never actually serve (verification
  // fails / handler throws). Fails closed: if KV is down, no reservation is
  // granted and redemption is refused rather than served for free.
  //
  // The first hold is short (RESERVE_SEC, longer than maxDuration): if the
  // function is killed mid-call the release below never runs, and a 30-day hold
  // would burn a valid payment. It is extended to 30 days once the report is
  // ready, before it is handed over.
  const usedKey = `onchain:tx:${txHash}`;
  const lock = await kvSetNxResult(usedKey, RESERVE_SEC);
  if (lock === "error") {
    return NextResponse.json({ error: "Redemption is temporarily unavailable (storage error) — retry shortly (not consumed)." }, { status: 503 });
  }
  if (lock === "held") {
    return NextResponse.json({ error: "This payment was already redeemed (or is being redeemed) — you were not charged again." }, { status: 409 });
  }

  // True once the hash is marked spent for good: nothing may open it again.
  let spent = false;
  try {
    const client = createPublicClient({ chain: base, transport: baseTransport(8000) });

    // Wait (don't just look up once) — the client's RPC may have seen the receipt
    // a beat before ours, so a bare getTransactionReceipt races and 404s a valid
    // payment. waitForTransactionReceipt returns instantly if we already have it,
    // otherwise polls until it appears or the short timeout elapses.
    let receipt;
    try {
      receipt = await client.waitForTransactionReceipt({ hash: txHash as `0x${string}`, timeout: 25000, pollingInterval: 2000, confirmations: 1 });
    } catch {
      await kvDel(usedKey); // truly not mined yet — let the client retry with the same hash
      return NextResponse.json({ error: "Transaction not confirmed yet — wait a few seconds and retry (you were NOT charged again)." }, { status: 400 });
    }
    if (receipt.status !== "success") {
      await kvDel(usedKey);
      return NextResponse.json({ error: "That transaction failed on-chain — you were not charged for a report." }, { status: 400 });
    }

    // Recency guard: only a freshly-broadcast payment can be redeemed, so an old
    // unrelated transfer to the seller (e.g. a prior x402 settlement) can't be reused.
    // Fail closed if the block timestamp cannot be read.
    let paidAtSec: number;
    try {
      const block = await client.getBlock({ blockNumber: receipt.blockNumber });
      paidAtSec = Number(block.timestamp);
      const ageSec = Math.floor(Date.now() / 1000) - Number(block.timestamp);
      if (ageSec > ONCHAIN_MAX_PAYMENT_AGE_SEC) {
        await kvDel(usedKey);
        return NextResponse.json({ error: "Payment is too old to redeem — make a fresh payment and retry." }, { status: 400 });
      }
    } catch {
      await kvDel(usedKey);
      return NextResponse.json({ error: "Could not verify payment timestamp right now — retry shortly (not consumed)." }, { status: 503 });
    }

    // Refuse an x402 settlement. This rail authorises a report by txHash alone,
    // and an x402 settlement is a USDC Transfer to payTo like any other — but its
    // hash is PUBLIC the moment it lands, and payTo is published in every 402
    // challenge. So without this, watching the seller wallet and replaying a
    // customer's fresh settlement hash bought a stranger a free report, at
    // exactly the rate our real customers pay. The recency window below was
    // meant to stop replays, but a settlement is only reusable while it is
    // fresh, so age was the wrong thing to check.
    //
    // A settlement is EIP-3009 `transferWithAuthorization`, which USDC always
    // accompanies with AuthorizationUsed(authorizer, nonce) in the same receipt.
    // A wallet's own `transfer` — the only thing this rail is for — never emits
    // it. Read from the receipt we already have, so this costs no extra call.
    if (hasAuthorizationUsed(receipt.logs, USDC_SET)) {
      await kvDel(usedKey);
      return NextResponse.json(
        { error: "That transaction is an x402 settlement, not a wallet transfer — it cannot be redeemed here. Send a normal USDC transfer to the seller and redeem that hash." },
        { status: 400 },
      );
    }

    // Same for a Permit2 settlement: x402 also settles through Permit2 (the
    // facilitator calls the x402 Permit2 proxy, which pulls USDC via Permit2),
    // and that leaves a plain Transfer with no AuthorizationUsed — so one x402
    // payment could be redeemed here a second time (audit 2026-12-23). A wallet
    // transfer never touches these contracts.
    if (touchesPermit2Settlement(receipt)) {
      await kvDel(usedKey);
      return NextResponse.json(
        { error: "That transaction is an x402 (Permit2) settlement, not a wallet transfer — it cannot be redeemed here. Send a normal USDC transfer to the seller and redeem that hash." },
        { status: 400 },
      );
    }

    // Sum USDC transfers to the seller in this tx; also capture the payer (from).
    // Uses the same dynamic effectivePriceFor() rule as x402 and credits.
    const requiredPrice = await effectivePriceFor(service, req);
    const needMicro = BigInt(priceMills(requiredPrice)) * 1_000n; // mills → 6-dp USDC micro
    let paidMicro = 0n;
    let payer = "";
    const senders = new Set<string>();
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== USDC) continue;
      try {
        const ev = decodeEventLog({ abi: [TRANSFER], data: log.data, topics: log.topics });
        if (ev.eventName === "Transfer" && String(ev.args.to).toLowerCase() === payTo) {
          paidMicro += ev.args.value as bigint;
          payer = String(ev.args.from).toLowerCase();
          senders.add(payer);
        }
      } catch {
        /* not a Transfer we can decode — ignore */
      }
    }
    // One payer per redemption: in a batched tx (4337 bundle, multicall) another wallet's
    // transfer must not count toward this signer's payment (audit 2026-12-24).
    if (senders.size > 1) {
      await kvDel(usedKey);
      return NextResponse.json(
        { error: "That transaction pays the seller from more than one wallet; redeem a transaction with a single payer." },
        { status: 402 },
      );
    }
    if (paidMicro < needMicro) {
      await kvDel(usedKey);
      return NextResponse.json(
        {
          error: "No matching USDC payment to the seller wallet in that transaction (or amount below price).",
          needUsd: +(Number(needMicro) / 1e6).toFixed(2),
          paidUsd: +(Number(paidMicro) / 1e6).toFixed(2),
        },
        { status: 402 },
      );
    }

    if (viaOrder) {
      if (paidBeforeOrder(paidAtSec, viaOrder.createdAtSec) || isSwapFeePayment(receipt.to, payer)) {
        await kvDel(usedKey);
        return NextResponse.json(
          { error: "An order only covers a plain transfer sent after it was created. Redeem this one with x-payer-signature instead (not consumed)." },
          { status: 401 },
        );
      }
      if (payer.toLowerCase() !== viaOrder.sender.toLowerCase()) {
        await kvDel(usedKey);
        return NextResponse.json(
          {
            error: `Order ${viaOrder.orderId} is locked to sender ${viaOrder.sender}, but this transfer came from ${payer}. The payment was NOT consumed.`,
            expectedSender: viaOrder.sender,
            actualPayer: payer,
          },
          { status: 401 },
        );
      }
      if (paidMicro !== BigInt(viaOrder.exactMicro)) {
        await kvDel(usedKey);
        return NextResponse.json(
          {
            error: `Order ${viaOrder.orderId} expected an exact Base USDC transfer of ${viaOrder.amountFormatted} (${viaOrder.exactMicro} base units), but got ${paidMicro.toString()} base units. Redeem with x-payer-signature instead (not consumed).`,
            expectedBaseUnits: viaOrder.exactMicro,
            actualBaseUnits: paidMicro.toString(),
          },
          { status: 402 },
        );
      }
    } else {
      // Only the wallet that paid may redeem: the hash is public, the signature is not.
      // Checked against the Transfer's sender (EOA, or a smart wallet via ERC-1271/6492).
      const sig = (req.headers.get("x-payer-signature") || url.searchParams.get("sig") || "").trim();
      let signedByPayer = false;
      if (/^0x[0-9a-fA-F]{130,}$/.test(sig) && /^0x[0-9a-f]{40}$/.test(payer)) {
        try {
          signedByPayer = await client.verifyMessage({
            address: payer as `0x${string}`,
            message: onchainRedeemMessage(txHash),
            signature: sig as `0x${string}`,
          });
        } catch {
          signedByPayer = false;
        }
      }
      if (!signedByPayer) {
        await kvDel(usedKey); // not consumed: the real payer can still redeem it
        return NextResponse.json(
          {
            error: "Sign the redemption with the wallet that paid: personal_sign of the message below, sent as the x-payer-signature header (or ?sig=) — or pre-register a signature-free order at POST /api/onchain/order before sending. The payment was NOT consumed.",
            message: onchainRedeemMessage(txHash),
            payer,
          },
          { status: 401 },
        );
      }
    }

    // The AI report's coupon price is for one report. The other rails take the coupon; so does this one.
    let couponKey = "";
    if (service.id === "ai-token-report" && paidMicro < BigInt(priceMills(service.price)) * 1_000n) {
      const coupon = await claimCoupon(req, service);
      if (!coupon.claimed) {
        await kvDel(usedKey);
        return NextResponse.json(
          { error: `The ${requiredPrice} coupon price for this report was already used or has expired. The full price is ${service.price} (this payment was NOT consumed).` },
          { status: 402 },
        );
      }
      couponKey = coupon.key;
    }
    const giveCouponBack = async () => {
      if (couponKey) await kvSetChecked(couponKey, "1", 3600).catch(() => {});
    };

    // Payment verified → run the same handler the x402/credit paths run.
    const callParams = paramsFrom(req, service);
    let data: unknown;
    try {
      data = await service.handler(callParams);
    } catch (err) {
      await giveCouponBack();
      await kvDel(usedKey); // paid but couldn't deliver → let them retry the redemption
      return handlerErrorResponse(err);
    }
    if (isRefundable(data)) {
      await giveCouponBack();
      await kvDel(usedKey);
      return NextResponse.json(
        {
          service: service.id,
          builderCode: cfg.appBuilderCode,
          data: refusalView(data),
          paidVia: "onchain",
          refunded: true,
          txHash,
          refundReason: "Refusal (core data feed unavailable) — payment hash was NOT consumed; retry when the feed is back.",
        },
        { status: 502, headers: { "x-refunded": "true" } },
      );
    }

    const answer = NextResponse.json({
      service: service.id,
      builderCode: cfg.appBuilderCode,
      data: withBaseReceipt(data, service.id, callParams),
      paidVia: "onchain",
      txHash,
    });

    // Spent for 30 days, written while the report is ready and not yet handed over.
    // Handing it over unmarked let the 180 s hold lapse and the hash buy a second
    // report. Marking before the handler would cost a payer their money whenever
    // the function is killed in a slow report: the hash would outlast its 2 h window.
    const markSpent = () => kvSetChecked(usedKey, "1", USED_SEC).then((r) => r.ok).catch(() => false);
    if (!(await markSpent()) && !(await markSpent())) {
      // If a write did land and the release below does not, this hash needs a hand.
      console.error(`[onchain] ${txHash}: the spent mark was not confirmed, report not delivered`);
      await giveCouponBack();
      await kvDel(usedKey);
      return NextResponse.json({ error: "Redemption is temporarily unavailable (storage error): retry in a few minutes (not consumed)." }, { status: 503 });
    }
    spent = true;

    // Bookkeeping: the payer's only copy of the report is `answer`, so nothing here may cost them it.
    const book = (what: string, p: Promise<unknown>) =>
      p.catch((err) => console.error(`[onchain] ${txHash}: ${what} failed: ${(err as Error).message}`));
    if (viaOrder) await book("order cleanup", consumeOnchainOrder(viaOrder));
    await book("sample", saveSample(service.id, data));
    await book("settlement log", recordSettlement({
      at: new Date().toISOString(),
      service: service.id,
      serviceName: service.name,
      price: requiredPrice,
      payer,
      tx: txHash,
      network: "eip155:8453",
      rail: "onchain",
    }));
    await book("usage", logUsage(
      service.id,
      true,
      srcHash(clientIp(req)),
      req.headers.get("user-agent") || "",
      req.headers.get("referer") || "",
      false,
      false,
      false,
      payer && /^0x[0-9a-f]{40}$/.test(payer) ? srcHash(payer) : "",
    ));

    return answer;
  } catch (err) {
    if (!spent) await kvDel(usedKey);
    const message = err instanceof Error ? err.message : "Server error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
