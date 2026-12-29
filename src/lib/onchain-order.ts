/**
 * Signature-free Base on-chain payment pre-order helpers.
 *
 * Mirrors the Ethereum mainnet pre-order mechanism (`eth-credits.ts`) for the
 * Base `/api/onchain/[service]` rail (`docs/followups.md` Item 3):
 *   1. Restricted AI wallets or session-key smart accounts that cannot call
 *      `personal_sign` register `{service, sender}` at `POST /api/onchain/order`.
 *   2. We lock a unique sub-mill micro-USDC tag (`1..999` base units =
 *      `$0.000001..$0.000999`) under `onchain:utag:<sender>:<exactMicro>` via
 *      Redis `SET NX` and return `orderId` + one-time `orderSecret` (`oos_...`,
 *      SHA-256 hashed at rest).
 *   3. Caller sends a standard Base USDC `transfer(payTo, exactMicro)` and
 *      redeems `POST /api/onchain/<service>?txHash=0x...` with headers
 *      `x-order-id` and `x-order-secret` — zero `personal_sign`, and un-frontrunnable
 *      because both `(sender, exactMicro)` and `orderSecret` are pre-locked.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import * as kv from "./kv";

export const ONCHAIN_ORDER_TTL_SEC = 60 * 60; // 1 hour to pay
/** A payment may be redeemed for this long after its block. */
export const ONCHAIN_MAX_PAYMENT_AGE_SEC = 2 * 60 * 60;
/** Kept long enough that a payment sent in the order's last minute can still be redeemed. */
export const ONCHAIN_ORDER_KEEP_SEC = ONCHAIN_ORDER_TTL_SEC + ONCHAIN_MAX_PAYMENT_AGE_SEC;

export interface OnchainServiceOrder {
  orderId: string;
  service: string;
  sender: string;
  priceUsd: string;
  exactMicro: string;
  amountFormatted: string;
  secretHash: string;
  createdAtSec: number;
}

export function hashOnchainOrderSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

export function verifyOnchainOrderSecret(secret: string, expectedHash: string): boolean {
  if (!/^oos_[0-9a-f]{48}$/.test(secret) || !/^[0-9a-f]{64}$/.test(expectedHash)) return false;
  const a = Buffer.from(hashOnchainOrderSecret(secret), "hex");
  const b = Buffer.from(expectedHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function formatBaseUsdcMicro(micro: bigint): string {
  const whole = micro / 1_000_000n;
  const frac = (micro % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

export type OrderLookupResult =
  | { ok: true; order: OnchainServiceOrder }
  | { ok: false; status: number; error: string };

/**
 * Validate `orderId` + `orderSecret` BEFORE acquiring `onchain:tx:<txHash>`, so
 * invalid credential probes never hold a payment hash lock.
 */
export async function lookupAndVerifyOnchainOrder(
  orderIdRaw: string,
  orderSecretRaw: string,
  expectedServiceId: string,
): Promise<OrderLookupResult> {
  const orderId = orderIdRaw.trim().toLowerCase();
  const orderSecret = orderSecretRaw.trim();
  if (!/^[0-9a-f]{24}$/.test(orderId) || !/^oos_[0-9a-f]{48}$/.test(orderSecret)) {
    return {
      ok: false,
      status: 401,
      error: "Pass valid x-order-id and x-order-secret headers (from POST /api/onchain/order), or sign with x-payer-signature. Payment was NOT consumed.",
    };
  }

  let rawValue: string | null = null;
  if (typeof kv.kvGetResult === "function") {
    const r = await kv.kvGetResult(`onchain:order:${orderId}`);
    if (!r.ok) {
      return { ok: false, status: 503, error: "Order storage temporarily unavailable — retry shortly (not consumed)." };
    }
    rawValue = r.value;
  } else if (typeof kv.kvGet === "function") {
    rawValue = await kv.kvGet(`onchain:order:${orderId}`);
  }

  if (!rawValue) {
    return {
      ok: false,
      status: 404,
      error: "Order not found, already redeemed, or expired (pay within 1 h, redeem within 2 h of paying). You can still redeem with x-payer-signature (not consumed).",
    };
  }

  let parsed: OnchainServiceOrder | null = null;
  try {
    parsed = JSON.parse(rawValue) as OnchainServiceOrder;
  } catch {
    parsed = null;
  }
  if (!parsed || !verifyOnchainOrderSecret(orderSecret, parsed.secretHash)) {
    return { ok: false, status: 401, error: "Invalid orderSecret for this orderId. Payment was NOT consumed." };
  }
  if (parsed.service !== expectedServiceId) {
    return {
      ok: false,
      status: 400,
      error: `Order ${orderId} was created for service '${parsed.service}', not '${expectedServiceId}'. Payment was NOT consumed.`,
    };
  }
  return { ok: true, order: parsed };
}

export async function consumeOnchainOrder(order: OnchainServiceOrder): Promise<void> {
  if (typeof kv.kvDel !== "function") return;
  await Promise.all([
    kv.kvDel(`onchain:order:${order.orderId}`).catch(() => {}),
    kv.kvDel(`onchain:utag:${order.sender}:${order.exactMicro}`).catch(() => {}),
  ]);
}
