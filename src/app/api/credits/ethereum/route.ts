/**
 * Credit pack paid with USDC or USDT on Ethereum mainnet. See src/lib/eth-credits.ts.
 *
 * GET  → how to pay (payTo, asset, message format, signature-free order flow, rates).
 * POST {txHash, signature} → verifies the transfer on Ethereum and that the
 *      paying wallet signed the claim, then mints a credit token (shown once).
 * POST {txHash, orderId, orderSecret} → verifies the transfer matches a pre-locked
 *      signature-free order (sender + exact 6-dp micro-tag + secret), then mints.
 *
 * Kill switch: ETH_CREDITS=off.
 */

import { NextRequest, NextResponse } from "next/server";
import { createPublicClient } from "viem";
import { mainnet } from "viem/chains";
import { getConfig, getSiteUrl } from "@/lib/config";
import { recordCreditPurchaseMeta } from "@/lib/credit-refund";
import { ethTransport } from "@/lib/eth-transport";
import { mintCredits, linkCreditOwner } from "@/lib/credits";
import { kvConfigured, kvGetResult, kvSetNxResult, kvDel, kvSetChecked } from "@/lib/kv";
import { clientIp, rateLimitKv } from "@/lib/rate-limit";
import { recordSettlement } from "@/lib/settlement-log";
import { isSwapFeePayment, paidBeforeOrder } from "@/lib/settlement-guards";
import {
  ethCreditsOn,
  ethCreditClaimMessage,
  ethCreditsInfo,
  readEthPayment,
  creditsForPayment,
  formatMicroUsdc,
  verifyOrderSecret,
  MAX_AGE_SEC,
  MIN_CONFIRMATIONS,
  MIN_USD,
  ETH_NETWORK,
  type EthCreditOrder,
} from "@/lib/eth-credits";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
const RESERVE_SEC = 180; // > maxDuration
const CLAIMED_SEC = 60 * 60 * 24 * 7; // > MAX_AGE_SEC, so an old hash can never be claimed twice

const off = () => NextResponse.json({ error: "Paying with USDC or USDT on Ethereum is not enabled on this deployment." }, { status: 404 });

function client() {
  return createPublicClient({ chain: mainnet, transport: ethTransport(10_000) });
}

export function GET() {
  if (!ethCreditsOn()) return off();
  const cfg = getConfig();
  if (!cfg.payTo) return NextResponse.json({ error: "Seller wallet not configured." }, { status: 503 });
  return NextResponse.json(ethCreditsInfo(getSiteUrl(), cfg.payTo), { headers: { "access-control-allow-origin": "*" } });
}

export async function POST(req: NextRequest) {
  if (!ethCreditsOn()) return off();
  if (!kvConfigured()) return NextResponse.json({ error: "Credits are unavailable (no durable store)." }, { status: 503 });
  const cfg = getConfig();
  if (!cfg.payTo) return NextResponse.json({ error: "Seller wallet not configured." }, { status: 503 });

  const rl = await rateLimitKv(`ethcredit:${clientIp(req)}`, 10, 300);
  if (!rl.ok) {
    return NextResponse.json({ error: `Rate limit: try again in ${Math.ceil(rl.retryAfterMs / 1000)}s.` }, { status: 429 });
  }

  let body: { txHash?: string; signature?: string; orderId?: string; orderSecret?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON body: send {\"txHash\":\"0x…\",\"signature\":\"0x…\"} or {\"txHash\":\"0x…\",\"orderId\":\"…\",\"orderSecret\":\"eos_…\"}." },
      { status: 400 },
    );
  }
  const txHash = String(body.txHash ?? "").trim().toLowerCase();
  const signature = String(body.signature ?? "").trim();
  const orderId = String(body.orderId ?? "").trim().toLowerCase();
  const orderSecret = String(body.orderSecret ?? "").trim();
  if (!/^0x[0-9a-f]{64}$/.test(txHash)) return NextResponse.json({ error: "Pass txHash: the 0x… hash of your USDC or USDT transfer on Ethereum." }, { status: 400 });

  // Optional signature-free pre-order verification BEFORE touching the txHash lock,
  // so anyone probing invalid order credentials can never hold ethcredit:tx:<hash>.
  let viaOrder: EthCreditOrder | null = null;
  if (orderId || orderSecret) {
    if (!/^[0-9a-f]{24}$/.test(orderId) || !/^eos_[0-9a-f]{48}$/.test(orderSecret)) {
      return NextResponse.json(
        { error: "Pass both a valid orderId and orderSecret (from POST /api/credits/ethereum/order), or claim with a wallet signature. Payment was NOT consumed." },
        { status: 401 },
      );
    }
    const orderRead = await kvGetResult(`ethcredit:order:${orderId}`);
    if (!orderRead.ok) {
      return NextResponse.json(
        { error: "Credits are temporarily unavailable (storage error): retry shortly (not consumed)." },
        { status: 503 },
      );
    }
    if (!orderRead.value) {
      return NextResponse.json(
        { error: "Order not found, already used, or expired (orders last 24 h). You can still claim this payment with a personal_sign signature from the paying wallet (not consumed)." },
        { status: 404 },
      );
    }
    let parsedOrder: EthCreditOrder | null = null;
    try {
      parsedOrder = JSON.parse(orderRead.value) as EthCreditOrder;
    } catch {
      parsedOrder = null;
    }
    if (!parsedOrder || !verifyOrderSecret(orderSecret, parsedOrder.secretHash)) {
      return NextResponse.json(
        { error: "Invalid orderSecret for this orderId. The payment was NOT consumed." },
        { status: 401 },
      );
    }
    viaOrder = parsedOrder;
  }

  // One claim per hash. Short hold first (killed function must not burn a payment).
  // Distinguish a KV outage (503) from an already-claimed payment (409).
  const usedKey = `ethcredit:tx:${txHash}`;
  const lock = await kvSetNxResult(usedKey, RESERVE_SEC);
  if (lock === "error") {
    return NextResponse.json(
      { error: "Credits are temporarily unavailable (storage error): retry shortly (not consumed)." },
      { status: 503 },
    );
  }
  if (lock === "held") {
    return NextResponse.json(
      { error: "This payment was already claimed (or is being claimed). Lost the token? POST /api/credits/recover signed by the paying wallet." },
      { status: 409 },
    );
  }
  let sold = false;
  // Once credits exist for this hash, nothing may open it again.
  const release = async () => {
    if (!sold) await kvDel(usedKey).catch(() => {});
  };

  try {
    const c = client();
    let receipt;
    try {
      receipt = await c.getTransactionReceipt({ hash: txHash as `0x${string}` });
    } catch {
      await release();
      return NextResponse.json({ error: "Transaction not found on Ethereum yet: wait for it to be mined and retry (not consumed)." }, { status: 400 });
    }

    const [head, block] = await Promise.all([c.getBlockNumber(), c.getBlock({ blockNumber: receipt.blockNumber })]).catch(() => [null, null] as const);
    if (head === null || block === null) {
      await release();
      return NextResponse.json({ error: "Could not read Ethereum right now: retry shortly (not consumed)." }, { status: 503 });
    }
    if (head - receipt.blockNumber < BigInt(MIN_CONFIRMATIONS)) {
      await release();
      return NextResponse.json({ error: `Wait ${MIN_CONFIRMATIONS} blocks after the transfer (about 30 s) and retry (not consumed).` }, { status: 400 });
    }
    if (Math.floor(Date.now() / 1000) - Number(block.timestamp) > MAX_AGE_SEC) {
      await release();
      return NextResponse.json({ error: "Payment is older than 24 h and cannot be claimed. Contact contact@402.com.tr with the hash." }, { status: 400 });
    }

    const pay = readEthPayment(receipt, cfg.payTo);
    if (!pay.ok) {
      await release();
      return NextResponse.json({ error: pay.error, payTo: cfg.payTo }, { status: pay.status });
    }

    if (viaOrder) {
      if (paidBeforeOrder(Number(block.timestamp), viaOrder.createdAtSec) || isSwapFeePayment(receipt.to, pay.payer)) {
        await release();
        return NextResponse.json(
          { error: `An order only covers a plain transfer sent after it was created. Claim this one with a personal_sign signature from ${pay.payer} instead. The payment was NOT consumed.` },
          { status: 401 },
        );
      }
      if (pay.payer.toLowerCase() !== viaOrder.sender.toLowerCase()) {
        await release();
        return NextResponse.json(
          {
            error: `Order ${viaOrder.orderId} is locked to sender ${viaOrder.sender}, but this transfer came from ${pay.payer}. The payment was NOT consumed.`,
            expectedSender: viaOrder.sender,
            actualPayer: pay.payer,
          },
          { status: 401 },
        );
      }
      if (pay.paidMicro !== BigInt(viaOrder.exactMicro)) {
        await release();
        return NextResponse.json(
          {
            error: `Order ${viaOrder.orderId} expected an exact transfer of ${viaOrder.amountFormatted} (${viaOrder.exactMicro} base units), but this transaction sent ${formatMicroUsdc(pay.paidMicro)} (${pay.paidMicro.toString()} base units). Claim with a personal_sign signature from ${pay.payer} instead. The payment was NOT consumed.`,
            expectedBaseUnits: viaOrder.exactMicro,
            actualBaseUnits: pay.paidMicro.toString(),
          },
          { status: 402 },
        );
      }
    }

    const credit = creditsForPayment(pay.paidMicro, viaOrder !== null);
    if (!credit) {
      await release();
      return NextResponse.json({ error: `The smallest pack on Ethereum is ${MIN_USD} USD (USDC or USDT).`, paidUsd: Number(pay.paidMicro) / 1e6 }, { status: 402 });
    }

    if (!viaOrder) {
      // Only the wallet that paid may claim: the hash is public, the signature is not.
      let signed = false;
      if (/^0x[0-9a-fA-F]{130,}$/.test(signature)) {
        try {
          signed = await c.verifyMessage({ address: pay.payer as `0x${string}`, message: ethCreditClaimMessage(txHash), signature: signature as `0x${string}` });
        } catch {
          signed = false;
        }
      }
      if (!signed) {
        await release();
        return NextResponse.json(
          {
            error: "Sign the claim with the wallet that paid (personal_sign of the message below) and send it as signature — or pre-register a signature-free order at POST /api/credits/ethereum/order before sending. The payment was NOT consumed.",
            message: ethCreditClaimMessage(txHash),
            payer: pay.payer,
          },
          { status: 401 },
        );
      }
    }

    // Marked before minting: when this came after it and failed, the short hold ran
    // out and the same payment could be claimed a second time.
    const mark = () => kvSetChecked(usedKey, "1", CLAIMED_SEC).then((r) => r.ok).catch(() => false);
    if (!(await mark()) && !(await mark())) {
      // If the write did land and the release below does not, this hash needs a hand.
      console.error(`[eth-credits] ${txHash}: the claimed mark was not confirmed, nothing minted`);
      await release();
      return NextResponse.json({ error: "Credits are temporarily unavailable (storage error): retry in a few minutes (not consumed)." }, { status: 503 });
    }

    let minted;
    try {
      minted = await mintCredits(credit.cents, credit.paidUsd);
      sold = true;
    } catch (err) {
      await release();
      return NextResponse.json({ error: (err as Error).message }, { status: 503 });
    }
    if (viaOrder) {
      await Promise.all([
        kvDel(`ethcredit:order:${viaOrder.orderId}`).catch(() => {}),
        kvDel(`ethcredit:utag:${viaOrder.sender}:${viaOrder.exactMicro}`).catch(() => {}),
      ]);
    }
    await linkCreditOwner(pay.payer, minted.creditToken).catch((err) => {
      console.error(`[eth-credits] ${txHash}: minted but owner index failed for ${pay.payer}: ${(err as Error).message}`);
    });
    await recordCreditPurchaseMeta(minted.creditToken, {
      paidCents: Math.round(credit.paidUsd * 100),
      mintedCents: credit.cents,
      payer: pay.payer,
      network: ETH_NETWORK,
      asset: pay.asset,
      tx: txHash,
      verified: true,
    }).catch((err) => {
      console.error(`[eth-credits] ${txHash}: minted but purchase meta write failed: ${(err as Error).message}`);
    });
    await recordSettlement({
      at: new Date().toISOString(),
      service: "buy-credits",
      serviceName: `Credit pack (Ethereum ${pay.asset})`,
      price: `$${credit.paidUsd.toFixed(2)}`,
      payer: pay.payer,
      tx: txHash,
      network: ETH_NETWORK,
      rail: "onchain",
    });

    return NextResponse.json(
      {
        ...minted,
        paidVia: "ethereum",
        claimMethod: viaOrder ? "order" : "signature",
        asset: pay.asset,
        network: ETH_NETWORK,
        txHash,
        payer: pay.payer,
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    await release();
    console.error("[eth-credits]", (err as Error).message);
    return NextResponse.json({ error: sold ? "The credits were issued but the answer failed: get the token with POST /api/credits/recover, signed by the paying wallet." : "Could not complete the claim: retry (not consumed)." }, { status: 500 });
  }
}
