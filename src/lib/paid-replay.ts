/**
 * Hand a paid answer over again when it was lost on the way.
 *
 * The replay lock refused every second request with the same payment for 15
 * minutes. That is right for a copy that wants a second run, and wrong for the
 * buyer whose payment settled and whose connection then dropped: the money was
 * gone, the retry got a 409, and only a second payment got the answer.
 *
 * So once a payment has SETTLED, the lock's value becomes the answer itself. The
 * same payment header for the same request gets those exact bytes back: no
 * handler run, no settlement, no second charge.
 *
 * The match is strict on purpose. An EIP-3009 authorization is public once it is
 * on chain, so the payment alone must not be enough to read what was bought: the
 * header bytes and the request's parameters have to match as well. Answers that
 * ARE a credential (NEVER_REPLAYED) are not kept at all.
 */

import { createHash } from "node:crypto";
import { kvGet, kvSet } from "@/lib/kv";

/** How long the payment lock, and with it a kept answer, lives. */
export const REPLAY_SECONDS = 900;
/** A swap or bridge answer carries a quote: older than this it must not be signed. */
export const QUOTE_REPLAY_SECONDS = 60;
/** Larger answers are not kept; their retry gets the 409 it always got. */
export const MAX_REPLAY_BYTES = 256 * 1024;

/** The answer is a secret or spendable. Credits have their own way back: /api/credits/recover. */
const NEVER_REPLAYED = new Set(["buy-credits", "secure-token", "file-slot"]);

export const replayWindow = (serviceId: string): number =>
  NEVER_REPLAYED.has(serviceId) ? 0 : /swap|bridge/.test(serviceId) ? QUOTE_REPLAY_SECONDS : REPLAY_SECONDS;

/** Payment header + service + parameters, in an order-independent form. */
export function requestFingerprint(serviceId: string, url: string, rawPayment: string): string {
  const params = [...new URL(url).searchParams.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return createHash("sha256").update(JSON.stringify([serviceId, params, rawPayment])).digest("hex");
}

interface Kept {
  v: 1;
  /** requestFingerprint of the call that was paid for. */
  f: string;
  /** When it settled, ms. */
  at: number;
  /** The settlement header, so a client can still read its transaction. */
  s: string;
  body: string;
}

/** Keep a settled 200 answer under its payment lock. Never throws: the buyer is waiting for the original. */
export async function keepPaidAnswer(key: string, serviceId: string, fingerprint: string, res: Response, settlement: string): Promise<void> {
  try {
    if (!replayWindow(serviceId) || res.status !== 200) return;
    if (!(res.headers.get("content-type") || "").includes("application/json")) return;
    const body = await res.clone().text();
    if (Buffer.byteLength(body, "utf8") > MAX_REPLAY_BYTES) return;
    const kept: Kept = { v: 1, f: fingerprint, at: Date.now(), s: settlement, body };
    // The key never leaves the store: this SET replaces the lock's "1" and restarts its clock.
    await kvSet(key, JSON.stringify(kept), REPLAY_SECONDS);
  } catch {
    /* the retry then gets the 409 it always got */
  }
}

/** The kept answer for this very request, or null (still running, other request, too old, unreadable). */
export async function replayPaidAnswer(key: string, serviceId: string, fingerprint: string): Promise<Response | null> {
  try {
    const window = replayWindow(serviceId);
    if (!window) return null;
    const raw = await kvGet(key);
    if (!raw || !raw.startsWith("{")) return null;
    const kept = JSON.parse(raw) as Kept;
    if (kept.v !== 1 || kept.f !== fingerprint || typeof kept.body !== "string") return null;
    if (!(Date.now() - kept.at <= window * 1000)) return null;
    return new Response(kept.body, {
      status: 200,
      headers: {
        "content-type": "application/json",
        "cache-control": "no-store",
        "payment-response": kept.s,
        "x-replayed": "true",
        "x-replayed-from": new Date(kept.at).toISOString(),
      },
    });
  } catch {
    return null;
  }
}
