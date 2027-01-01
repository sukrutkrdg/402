/**
 * The payment lock's stand-in for when KV does not answer.
 *
 * A paid call must not be turned away because KV is down, so without the KV lock
 * the route went on with none: one payment sent N times at once then ran the
 * handler N times and settled once. This keeps the same lock in the memory of
 * the server instance. It cannot see other instances, so it stops most copies
 * and not all of them. While KV answers, KV alone decides.
 */

const MAX_ENTRIES = 5000;
const held = new Map<string, number>();

/** True when this call now holds the key; false when another call on this instance does. */
export function claimLocally(key: string, ttlSeconds: number, now = Date.now()): boolean {
  const until = held.get(key);
  if (until !== undefined && until > now) return false;
  held.delete(key); // so the new entry goes to the end, where the youngest are
  if (held.size >= MAX_ENTRIES) {
    for (const [k, t] of held) if (t <= now) held.delete(k);
    // Still full: drop the oldest.
    for (const k of held.keys()) {
      if (held.size < MAX_ENTRIES) break;
      held.delete(k);
    }
  }
  held.set(key, now + ttlSeconds * 1000);
  return true;
}

/** Only the call that got `true` may release. */
export function releaseLocally(key: string): void {
  held.delete(key);
}
