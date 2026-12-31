/**
 * Address structure + geocoding over OpenStreetMap data: Geoapify when GEOAPIFY_API_KEY is
 * set, otherwise the public Nominatim server.
 *
 * Geoapify confirmed by mail on 2026-12-31 that answering our own paying callers is allowed, on the
 * free plan too (3,000 credits a day, 5 requests a second for the whole account), if the key stays
 * with us and every answer carries both attributions below.
 */

import "server-only";
import { assertSafeUrl } from "./ssrf";

const UA = "x402-bazaar/1.0 (+https://402.com.tr; paid API on behalf of a caller)";
const TIMEOUT_MS = 10_000;

const at = () => new Date().toISOString();

const OSM = { text: "© OpenStreetMap contributors", url: "https://www.openstreetmap.org/copyright" };
const GEOAPIFY = { text: "Powered by Geoapify", url: "https://www.geoapify.com/" };
/** Must stay in every answer that uses the geocoder. */
export const geoAttribution = () => (process.env.GEOAPIFY_API_KEY?.trim() ? [GEOAPIFY, OSM] : [OSM]);

/** Cheap structural checks per country — not postal delivery proof. */
export function addressCheck(params: Record<string, string>) {
  const country = (params.country || "").trim().toUpperCase();
  const line1 = (params.line1 || params.street || "").trim();
  const city = (params.city || "").trim();
  const postal = (params.postal || params.zip || "").trim();
  const line2 = (params.line2 || "").trim();
  if (!country || !/^[A-Z]{2}$/.test(country)) throw new Error("Provide country= as ISO-2, e.g. TR");
  if (!line1) throw new Error("Provide line1= (street address)");
  if (!city) throw new Error("Provide city=");

  const issues: string[] = [];
  const POSTAL: Record<string, RegExp> = {
    US: /^\d{5}(-\d{4})?$/,
    TR: /^\d{5}$/,
    GB: /^[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}$/i,
    DE: /^\d{5}$/,
    FR: /^\d{5}$/,
    NL: /^\d{4}\s*[A-Z]{2}$/i,
    BE: /^\d{4}$/,
    ES: /^\d{5}$/,
    IT: /^\d{5}$/,
    PL: /^\d{2}-?\d{3}$/,
    CA: /^[A-Z]\d[A-Z]\s*\d[A-Z]\d$/i,
    AU: /^\d{4}$/,
  };

  if (postal) {
    const re = POSTAL[country];
    if (re && !re.test(postal)) issues.push(`postal '${postal}' does not match ${country} pattern`);
  } else {
    issues.push("postal code missing");
  }
  if (line1.length < 3) issues.push("line1 looks too short");
  if (/\b(P\.?\s*O\.?\s*Box|Postfach)\b/i.test(line1) && country === "TR") {
    issues.push("PO Box style line — confirm delivery rules for this country");
  }

  const normalised = {
    country,
    line1,
    line2: line2 || null,
    city,
    postal: postal || null,
    singleLine: [line1, line2, postal, city, country].filter(Boolean).join(", "),
  };

  return {
    valid: issues.length === 0,
    issues,
    address: normalised,
    note:
      "Offline structure only. Does not prove the address exists, is deliverable, or matches a resident.",
    checkedAt: at(),
  };
}

/** Recent answers, so a repeated question does not reach the source again (both sources ask for this). */
const answers = new Map<string, { until: number; data: unknown }>();
const ANSWER_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ANSWERS = 500;

const PARTS = ["housenumber", "street", "suburb", "city", "county", "state", "postcode", "country", "country_code"] as const;

/** A Geoapify row in the shape Nominatim uses, so callers see one format whichever source answered. */
function fromGeoapify(h: Record<string, unknown>): Record<string, unknown> {
  return {
    display_name: h.formatted,
    lat: h.lat,
    lon: h.lon,
    type: h.result_type,
    importance: (h.rank as { importance?: number } | undefined)?.importance,
    address: Object.fromEntries(PARTS.filter((k) => h[k]).map((k) => [k === "housenumber" ? "house_number" : k, h[k]])),
  };
}

export async function geocode(params: Record<string, string>) {
  const q = (params.q || params.address || "").trim();
  const lat = (params.lat || "").trim();
  const lon = (params.lon || params.lng || "").trim();
  const mode = lat && lon ? "reverse" : "forward";

  if (mode === "forward" && !q) throw new Error("Provide q= (address text) or lat=+lon= for reverse");
  if (mode === "reverse") {
    if (!/^-?\d+(\.\d+)?$/.test(lat) || !/^-?\d+(\.\d+)?$/.test(lon)) {
      throw new Error("lat= and lon= must be decimal degrees");
    }
  }

  const key = process.env.GEOAPIFY_API_KEY?.trim();
  const source = key ? "Geoapify, © OpenStreetMap contributors" : "OpenStreetMap Nominatim";
  const url = key
    ? mode === "reverse"
      ? `https://api.geoapify.com/v1/geocode/reverse?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}&format=json&apiKey=${encodeURIComponent(key)}`
      : `https://api.geoapify.com/v1/geocode/search?text=${encodeURIComponent(q)}&limit=5&format=json&apiKey=${encodeURIComponent(key)}`
    : mode === "reverse"
      ? `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}&addressdetails=1`
      : `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(q)}&limit=5&addressdetails=1`;

  const cacheKey = `${source}|${mode === "reverse" ? `${lat},${lon}` : q.toLowerCase()}`;
  const known = answers.get(cacheKey);
  let data: unknown;
  if (known && known.until > Date.now()) data = known.data;
  else {
    await assertSafeUrl(url, "geocode");
    try {
      const res = await fetch(url, {
        headers: { "user-agent": UA, accept: "application/json" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      data = await res.json();
    } catch (e) {
      // The address carries the key, so only the reason is passed on.
      const reason = key ? (e as Error).message.replaceAll(key, "…") : (e as Error).message;
      throw Object.assign(new Error(`Geocoder unavailable: ${reason}`), { status: 502 });
    }
    if (key) {
      const rows = ((data as { results?: Record<string, unknown>[] }).results ?? []).map(fromGeoapify);
      data = mode === "reverse" ? rows[0] : rows;
    }
    if (answers.size >= MAX_ANSWERS) answers.delete(answers.keys().next().value as string);
    answers.set(cacheKey, { until: Date.now() + ANSWER_TTL_MS, data });
  }

  const mapHit = (h: Record<string, unknown>) => ({
    displayName: String(h.display_name ?? ""),
    lat: Number(h.lat),
    lon: Number(h.lon),
    type: h.type ?? null,
    importance: h.importance ?? null,
    address: h.address ?? null,
  });

  if (mode === "reverse") {
    const h = data as Record<string, unknown>;
    if (!h || !h.lat) {
      return { mode, found: false, result: null, note: "No reverse result", checkedAt: at(), source, attribution: geoAttribution() };
    }
    return { mode, found: true, result: mapHit(h), note: "Reverse geocode", checkedAt: at(), source, attribution: geoAttribution() };
  }

  const list = Array.isArray(data) ? data : [];
  return {
    mode,
    found: list.length > 0,
    count: list.length,
    results: list.slice(0, 5).map((h) => mapHit(h as Record<string, unknown>)),
    note: "Forward geocode — community data, not a postal authority",
    checkedAt: at(),
    source,
    attribution: geoAttribution(),
  };
}
