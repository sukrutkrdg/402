/**
 * Address poisoning: a scammer sends a dust (or zero) USDC transfer from a
 * vanity address that shares the first and last hex characters of a wallet we
 * really use, hoping someone later copies the fake one from the history.
 *
 * On 2026-12-25 0xcdf2bd98…0c365 sent 0.000071 USDC to the seller wallet three
 * times, posing as our payer 0xcdf2676525…9c365. /stats counted it as an
 * external customer (16 payments, $0.00), next to a row that looked like ours.
 * These transfers are not purchases, so they never belong in demand figures.
 */

/** Below this a transfer cannot be a paid call (our cheapest is $0.001). */
export const DUST_MICRO_USDC = 1000n;

const norm = (a: string) => a.trim().toLowerCase();

/** Same first 4 and last 4 hex characters as `real`, but a different address. */
export function isLookalike(addr: string, real: string): boolean {
  const a = norm(addr);
  const r = norm(real);
  if (a === r || a.length !== 42 || r.length !== 42) return false;
  return a.slice(2, 6) === r.slice(2, 6) && a.slice(-4) === r.slice(-4);
}

export function lookalikeOf(addr: string, known: Iterable<string>): string | null {
  for (const k of known) if (isLookalike(addr, k)) return norm(k);
  return null;
}

export interface PoisonVerdict {
  spoof: boolean;
  reason?: "dust" | "lookalike";
  imitates?: string;
}

/**
 * A wallet is ignored when everything it sent that day is dust, or when it
 * imitates a wallet we know (ours, or a real payer the same day).
 */
export function classifyPayer(addr: string, totalMicro: bigint, known: Iterable<string>): PoisonVerdict {
  const imitates = lookalikeOf(addr, known);
  if (imitates) return { spoof: true, reason: "lookalike", imitates };
  if (totalMicro < DUST_MICRO_USDC) return { spoof: true, reason: "dust" };
  return { spoof: false };
}
