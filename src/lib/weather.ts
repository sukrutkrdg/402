/**
 * Weather by city or coordinates: now plus a daily outlook.
 *
 * SOURCE: MET Norway Locationforecast (worldwide). Its data is CC BY 4.0, so a
 * paid service may use it with credit — Open-Meteo's free tier, the usual
 * choice, is for non-commercial use only. MET asks for an identifying
 * User-Agent, at most four decimals in coordinates and respect for `Expires`;
 * all three are done here.
 */

import "server-only";
import { geoAttribution, geocode } from "./business-geo";
import { assertSafeUrl } from "./ssrf";

const UA = "x402-bazaar/1.0 (+https://402.com.tr)";
const TIMEOUT_MS = 10_000;
const MAX_CACHED = 500;

interface Period { summary?: { symbol_code?: string }; details?: { precipitation_amount?: number } }
interface Step {
  time: string;
  data: { instant: { details: Record<string, number | undefined> }; next_1_hours?: Period; next_6_hours?: Period };
}
interface Forecast { updatedAt: string | null; steps: Step[] }

const forecasts = new Map<string, { until: number; value: Forecast }>();
const places = new Map<string, { lat: number; lon: number; name: string }>();

function remember<T>(map: Map<string, T>, key: string, value: T) {
  if (map.size >= MAX_CACHED) map.delete(map.keys().next().value as string);
  map.set(key, value);
}

function fail(message: string, status: number): Error {
  return Object.assign(new Error(message), { status });
}

const round = (n: number) => Math.round(n * 10) / 10;

async function locate(params: Record<string, string>) {
  const lat = (params.lat || "").trim();
  const lon = (params.lon || "").trim();
  if (lat || lon) {
    const y = Number(lat);
    const x = Number(lon);
    if (!lat || !lon || !(Math.abs(y) <= 90) || !(Math.abs(x) <= 180)) {
      throw new Error("lat= and lon= must both be decimal degrees, e.g. lat=41.01&lon=28.98");
    }
    return { lat: y, lon: x, name: null as string | null };
  }
  const city = (params.city || "").trim();
  if (!city) throw new Error("Provide city= (e.g. Istanbul) or lat= and lon=");
  const key = city.toLowerCase();
  const known = places.get(key);
  if (known) return known;
  const found = await geocode({ q: city });
  const hit = "results" in found ? found.results?.[0] : undefined;
  if (!hit || !Number.isFinite(hit.lat) || !Number.isFinite(hit.lon)) throw fail(`No place found for city=${city.slice(0, 80)}`, 404);
  const place = { lat: hit.lat, lon: hit.lon, name: hit.displayName };
  remember(places, key, place);
  return place;
}

async function forecastAt(lat: string, lon: string): Promise<Forecast> {
  const key = `${lat},${lon}`;
  const cached = forecasts.get(key);
  if (cached && cached.until > Date.now()) return cached.value;
  const url = `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${lat}&lon=${lon}`;
  await assertSafeUrl(url, "weather");
  let res: Response;
  let body: { properties?: { meta?: { updated_at?: string }; timeseries?: Step[] } };
  try {
    res = await fetch(url, { headers: { "user-agent": UA, accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    body = await res.json();
  } catch (e) {
    throw fail(`Weather source unavailable: ${(e as Error).message}`, 502);
  }
  const steps = body.properties?.timeseries ?? [];
  if (steps.length === 0) throw fail("Weather source returned no forecast", 502);
  const value = { updatedAt: body.properties?.meta?.updated_at ?? null, steps };
  const expires = Date.parse(res.headers.get("expires") ?? "");
  remember(forecasts, key, { until: Number.isFinite(expires) ? expires : Date.now() + 10 * 60_000, value });
  return value;
}

/** One row per UTC day. A day the source only partly covers says how many hours it has. */
export function daily(steps: Step[], days: number) {
  const byDay = new Map<string, Step[]>();
  for (const s of steps) {
    const d = s.time.slice(0, 10);
    byDay.set(d, [...(byDay.get(d) ?? []), s]);
  }
  return [...byDay].slice(0, days).map(([date, list]) => {
    const temps = list.map((s) => s.data.instant.details.air_temperature).filter((t): t is number => typeof t === "number");
    const winds = list.map((s) => s.data.instant.details.wind_speed).filter((t): t is number => typeof t === "number");
    let rain = 0;
    let hours = 0;
    for (const s of list) {
      // Hourly steps carry both windows; counting the 6-hour one there would count rain six times.
      const p = s.data.next_1_hours ?? s.data.next_6_hours;
      if (!p) continue;
      rain += p.details?.precipitation_amount ?? 0;
      hours += s.data.next_1_hours ? 1 : 6;
    }
    const noon = list.reduce((a, b) => (Math.abs(+b.time.slice(11, 13) - 12) < Math.abs(+a.time.slice(11, 13) - 12) ? b : a));
    return {
      date,
      minC: temps.length ? Math.min(...temps) : null,
      maxC: temps.length ? Math.max(...temps) : null,
      precipitationMm: round(rain),
      maxWindMs: winds.length ? Math.max(...winds) : null,
      conditions: (noon.data.next_1_hours ?? noon.data.next_6_hours)?.summary?.symbol_code ?? null,
      hoursCovered: Math.min(hours, 24),
    };
  });
}

export async function weather(params: Record<string, string>) {
  const days = params.days ? Number(params.days) : 3;
  if (!Number.isInteger(days) || days < 1 || days > 7) throw new Error("days= must be a whole number from 1 to 7");
  const place = await locate(params);
  const lat = place.lat.toFixed(4);
  const lon = place.lon.toFixed(4);
  const { updatedAt, steps } = await forecastAt(lat, lon);
  // The first step can be an hour old: take the latest one that has started.
  const now = Date.now();
  const current = steps.filter((s) => Date.parse(s.time) <= now).at(-1) ?? steps[0];
  const d = current.data.instant.details;
  const upcoming = steps.slice(steps.indexOf(current));
  return {
    place: { name: place.name, lat: Number(lat), lon: Number(lon) },
    now: {
      time: current.time,
      temperatureC: d.air_temperature ?? null,
      humidityPct: d.relative_humidity ?? null,
      windMs: d.wind_speed ?? null,
      windFromDeg: d.wind_from_direction ?? null,
      cloudPct: d.cloud_area_fraction ?? null,
      pressureHpa: d.air_pressure_at_sea_level ?? null,
      conditions: (current.data.next_1_hours ?? current.data.next_6_hours)?.summary?.symbol_code ?? null,
    },
    days: daily(upcoming, days),
    note: "Forecast values, not station measurements. Days are UTC; hoursCovered under 24 means a part day.",
    updatedAt,
    source: "MET Norway (CC BY 4.0)" + (place.name ? "; place lookup © OpenStreetMap contributors (ODbL)" : ""),
    ...(place.name ? { attribution: geoAttribution() } : {}),
  };
}
