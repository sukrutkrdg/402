import { createHmac, timingSafeEqual } from "node:crypto";
import { getSiteUrl } from "./config";

/**
 * Signed links to the shareable verdict card (/brand/verdict).
 *
 * The card route only draws what its query string says, so an unsigned link let
 * anyone print an official-looking 402.com.tr "SAFE" card for any token with any
 * reason text — a ready-made prop for a rug. Every card we hand out is now signed
 * over exactly what it shows; a card whose signature does not check out is drawn
 * as the generic product card, never with the caller's token, verdict or text.
 */
const FIELDS = ["v", "addr", "conf", "size", "reason"] as const;
type CardFields = Partial<Record<(typeof FIELDS)[number], string | number | null | undefined>>;

function secret(): string {
  return process.env.CARD_SIGNING_SECRET || process.env.CRON_SECRET || "";
}

function canonical(get: (k: string) => string): string {
  return FIELDS.map((k) => `${k}=${get(k)}`).join("&");
}

function mac(text: string): string {
  return createHmac("sha256", secret()).update(`verdict-card|${text}`).digest("hex").slice(0, 24);
}

export function signedCardUrl(fields: CardFields): string {
  const q = new URLSearchParams();
  for (const k of FIELDS) {
    const v = fields[k];
    if (v !== undefined && v !== null && String(v) !== "") q.set(k, String(v));
  }
  if (secret()) q.set("sig", mac(canonical((k) => q.get(k) ?? "")));
  return `${getSiteUrl()}/brand/verdict?${q.toString()}`;
}

/** True iff the query carries a valid signature over every field it shows. */
export function cardSignatureOk(q: URLSearchParams): boolean {
  const s = secret();
  const sig = q.get("sig") || "";
  if (!s || !/^[0-9a-f]{24}$/.test(sig)) return false;
  const want = Buffer.from(mac(canonical((k) => q.get(k) ?? "")));
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}
