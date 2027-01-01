/**
 * The payment lock's stand-in for when KV does not answer.
 *
 * A paid call must not be turned away because KV is down, so without the KV lock
 * the route went on with none: one payment sent N times at once then ran the
 * handler N times and settled once. This keeps the same lock in the memory of
 * the server instance. It cannot see other instances, so it stops most copies
 * and not all of them. While KV answers, KV decides, with one exception: it knows
 * nothing of a payment that was let through while it was down, so a copy that
 * arrives after it recovers is still refused here.
 */

const MAX_ENTRIES = 5000;

interface Claim {
  until: number;
  /**
   * "fallback": the claiming call went on without KV. "in-kv": the same, and a
   * later copy has since put the lock in KV. "copy-ran": a copy got the KV lock
   * while the claiming call was still waiting for KV.
   */
  state?: "fallback" | "in-kv" | "copy-ran";
}
const held = new Map<string, Claim>();

/** True when this call now holds the key; false when another call on this instance does. */
export function claimLocally(key: string, ttlSeconds: number, now = Date.now()): boolean {
  const claim = held.get(key);
  if (claim && claim.until > now) return false;
  held.delete(key); // so the new entry goes to the end, where the youngest are
  if (held.size >= MAX_ENTRIES) {
    for (const [k, c] of held) if (c.until <= now) held.delete(k);
    // Still full: drop the oldest.
    for (const k of held.keys()) {
      if (held.size < MAX_ENTRIES) break;
      held.delete(k);
    }
  }
  held.set(key, { until: now + ttlSeconds * 1000 });
  return true;
}

/** Only the call that got `true` may release. */
export function releaseLocally(key: string): void {
  held.delete(key);
}

/** The claiming call got no answer from KV. False when a copy got the KV lock meanwhile: that one runs. */
export function goOnWithoutKv(key: string): boolean {
  const claim = held.get(key);
  if (claim?.state === "copy-ran") return false;
  if (claim) claim.state = "fallback";
  return true;
}

/**
 * A call without the local claim has just taken the KV lock. True when the claim
 * belongs to a payment let through during an outage: refuse this copy and leave
 * the lock in KV, where the other instances see it.
 */
export function refuseAfterOutage(key: string, now = Date.now()): boolean {
  const claim = held.get(key);
  if (!claim || claim.until <= now) return false;
  const refuse = claim.state === "fallback" || claim.state === "in-kv";
  claim.state = refuse ? "in-kv" : "copy-ran";
  return refuse;
}

/** True when a copy put the claiming call's lock in KV: that call then looks after it. */
export function lockReachedKv(key: string): boolean {
  return held.get(key)?.state === "in-kv";
}
