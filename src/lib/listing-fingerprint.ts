import { createHash } from "node:crypto";
import { challengeDescription } from "./challenge-descriptions";
import { tagsFor } from "./tags";

/**
 * What the discovery index shows for a service, as one short hash.
 *
 * The CDP Bazaar index rewrites a listing only when that resource settles a
 * payment. Our keepalive cron settles each service at most once every 21 days,
 * so a renamed service or new tags could sit in the index in their old form for
 * three weeks. On 2026-12-25 PR #235 gave nine services the names agents search
 * for, and the index showed none of it until each was paid for by hand.
 *
 * Storing this hash next to the freshness key lets the cron see that what we
 * publish has changed since the index last saw it, and refresh that service on
 * its next run whatever its freshness says.
 *
 * Only fields that reach the index count. A change to a handler, a param label
 * or a comment is invisible there, and paying to refresh it would buy nothing.
 */
export function listingFingerprint(service: {
  id: string;
  name: string;
  description: string;
  price: string;
  category?: string;
}): string {
  const shown = [service.name, challengeDescription(service), service.price, tagsFor(service).join(",")];
  return createHash("sha256").update(shown.join("\u0000")).digest("hex").slice(0, 16);
}

/** Outlives the index's eviction window, like the seeded timestamp. */
export const LISTING_FP_SECONDS = 45 * 24 * 60 * 60;

export const listingFpKey = (serviceId: string) => `idx:fp:${serviceId}`;
