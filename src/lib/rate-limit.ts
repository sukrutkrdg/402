/**
 * Minimal in-memory sliding-window rate limiter.
 *
 * Per-instance only (resets on cold start, not shared across serverless
 * instances) — enough to blunt accidental spamming of the spending endpoint.
 * For hard guarantees on a public deploy, front it with a shared store.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { kvIncr, kvConfigured, kvPipeline } from "./kv";
import { kvMode } from "./kv-budget";

const hits = new Map<string, number[]>();
const blockedUntil = new Map<string, number>();

export function rateLimit(key: string, limit: number, windowMs: number): { ok: boolean; retryAfterMs: number } {
  const now = Date.now();
  const arr = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (arr.length >= limit) {
    const retryAfterMs = windowMs - (now - arr[0]);
    hits.set(key, arr);
    return { ok: false, retryAfterMs };
  }
  arr.push(now);
  hits.set(key, arr);
  return { ok: true, retryAfterMs: 0 };
}

/**
 * Durable, cross-instance rate limiter backed by the KV/Redis layer (fixed
 * window). Falls back to the per-instance in-memory limiter when KV isn't
 * configured, so behaviour degrades gracefully instead of failing open on a
 * broken KV. Use this for security-relevant limits (spend + paid routes) where
 * the per-instance limiter's `limit × instances` effective cap is too weak.
 */
export async function rateLimitKv(
  key: string,
  limit: number,
  windowSec: number,
): Promise<{ ok: boolean; retryAfterMs: number }> {
  if (!kvConfigured()) return rateLimit(key, limit, windowSec * 1000);
  // Over the shared KV budget: limit per instance instead of spending commands.
  if (kvMode() !== "normal") return rateLimit(key, limit, windowSec * 1000);
  const now = Date.now();
  const until = blockedUntil.get(key);
  if (until !== undefined) {
    if (until > now) return { ok: false, retryAfterMs: until - now };
    blockedUntil.delete(key);
  }
  const nowSec = Math.floor(now / 1000);
  const bucket = Math.floor(nowSec / windowSec);
  const n = await kvIncr(`rl:${key}:${bucket}`, windowSec);
  // KV unreachable (kvIncr never throws — it returns null) → fall back to the
  // per-instance limiter so an outage degrades to a weaker limit, not to none.
  if (n === null) return rateLimit(key, limit, windowSec * 1000);
  if (n > limit) {
    const retryAfterMs = (windowSec - (nowSec % windowSec)) * 1000;
    blockedUntil.set(key, now + retryAfterMs);
    if (blockedUntil.size > 5000) {
      for (const [k, until] of blockedUntil) if (until <= now) blockedUntil.delete(k);
      if (blockedUntil.size > 5000) blockedUntil.clear();
    }
    return { ok: false, retryAfterMs };
  }
  return { ok: true, retryAfterMs: 0 };
}

/**
 * A global cap (e.g. "the /swap page hands out N quotes a day") that costs KV
 * one round trip per CAP_BATCH requests instead of one per request. Each
 * instance counts locally and adds its count to the shared KV counter on its
 * first request and then every CAP_BATCH, reading the global total back. The
 * cap can overshoot by about CAP_BATCH per instance, which is fine for an
 * upstream-cost cap; money and quota paths keep rateLimitKv.
 * KV unreachable → the instance enforces the whole limit locally.
 */
const CAP_BATCH = 10;
const caps = new Map<string, { bucket: number; pending: number; global: number }>();
export async function globalCap(key: string, limit: number, windowSec: number): Promise<{ ok: boolean; retryAfterMs: number }> {
  const nowSec = Math.floor(Date.now() / 1000);
  const bucket = Math.floor(nowSec / windowSec);
  let s = caps.get(key);
  if (!s || s.bucket !== bucket) {
    s = { bucket, pending: 0, global: 0 };
    caps.set(key, s);
  }
  const retryAfterMs = (windowSec - (nowSec % windowSec)) * 1000;
  if (s.global + s.pending >= limit) return { ok: false, retryAfterMs };
  s.pending += 1;
  if (kvConfigured() && (s.pending >= CAP_BATCH || (s.global === 0 && s.pending === 1))) {
    const k = `cap:${key}:${bucket}`;
    const res = await kvPipeline([["INCRBY", k, s.pending], ["EXPIRE", k, windowSec]]);
    const n = res?.[0];
    if (typeof n === "number") {
      s.global = n;
      s.pending = 0;
      if (n > limit) return { ok: false, retryAfterMs };
    }
  }
  return { ok: true, retryAfterMs: 0 };
}

/**
 * Our own server calling our own API on a caller's behalf (the hosted MCP
 * endpoint) arrives from a Vercel egress IP, so every hosted-MCP user shared one
 * free quota and one rate limit. That server passes the caller's IP in a header
 * signed with a server-only secret; anyone else sending the header is ignored.
 */
const FWD_IP = "x-402-client-ip";
const FWD_SIG = "x-402-client-sig";
const fwdKey = () => process.env.CRON_SECRET || "";
const sign = (ip: string) => createHmac("sha256", fwdKey()).update(`client-ip:${ip}`).digest("hex");

export function forwardedIpHeaders(ip: string): Record<string, string> {
  if (!fwdKey() || !ip || ip === "unknown") return {};
  return { [FWD_IP]: ip, [FWD_SIG]: sign(ip) };
}

function signedForwardedIp(req: Request): string | null {
  const ip = req.headers.get(FWD_IP);
  const sig = req.headers.get(FWD_SIG);
  if (!ip || !sig || !fwdKey()) return null;
  const want = Buffer.from(sign(ip));
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got) ? ip.trim() : null;
}

/** Hostnames served through the Cloudflare proxy (the public domain). */
const CLOUDFLARE_PROXIED_HOSTS = new Set(["402.com.tr", "www.402.com.tr"]);

function requestHost(req: Request): string {
  let host = req.headers.get("host") || "";
  if (!host) {
    try {
      host = new URL(req.url).host;
    } catch {
      return "";
    }
  }
  return host.trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
}

export function isCloudflareProxiedHost(req: Request): boolean {
  return CLOUDFLARE_PROXIED_HOSTS.has(requestHost(req));
}

/**
 * Cloudflare's published edge ranges (https://www.cloudflare.com/ips-v4 and
 * ips-v6, fetched 2026-12-21). A Host header alone proves nothing: anyone can
 * connect to Vercel's edge directly with `Host: 402.com.tr` and type their own
 * cf-connecting-ip. What Vercel records as the connecting peer cannot be typed,
 * so the cf-* headers are trusted only when that peer is a Cloudflare edge.
 */
const CF_V4 = [
  "173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "141.101.64.0/18",
  "108.162.192.0/18", "190.93.240.0/20", "188.114.96.0/20", "197.234.240.0/22", "198.41.128.0/17",
  "162.158.0.0/15", "104.16.0.0/13", "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22",
];
const CF_V6 = ["2400:cb00::/32", "2606:4700::/32", "2803:f800::/32", "2405:b500::/32", "2405:8100::/32", "2a06:98c0::/29", "2c0f:f248::/32"];

function v4ToInt(ip: string): number | null {
  const p = ip.split(".");
  if (p.length !== 4) return null;
  let n = 0;
  for (const s of p) {
    if (!/^\d{1,3}$/.test(s) || Number(s) > 255) return null;
    n = n * 256 + Number(s);
  }
  return n;
}

function v6ToBig(ip: string): bigint | null {
  if (!/^[0-9a-f:]+$/i.test(ip) || ip.split("::").length > 2) return null;
  const [head, tail] = ip.split("::");
  const h = head ? head.split(":") : [];
  const t = tail !== undefined && tail ? tail.split(":") : [];
  const fill = ip.includes("::") ? 8 - h.length - t.length : 0;
  const groups = [...h, ...Array(Math.max(fill, 0)).fill("0"), ...t];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return null;
  return groups.reduce((acc, g) => (acc << 16n) | BigInt(parseInt(g, 16)), 0n);
}

export function isCloudflareIp(raw: string | null | undefined): boolean {
  const ip = (raw || "").trim().replace(/^::ffff:(?=\d+\.)/i, "");
  if (!ip) return false;
  const v4 = v4ToInt(ip);
  if (v4 !== null) {
    return CF_V4.some((c) => {
      const [base, bits] = c.split("/");
      const size = 2 ** (32 - Number(bits));
      const start = v4ToInt(base)!;
      return v4 >= start && v4 < start + size;
    });
  }
  const v6 = v6ToBig(ip);
  if (v6 === null) return false;
  return CF_V6.some((c) => {
    const [base, bits] = c.split("/");
    const shift = BigInt(128 - Number(bits));
    return v6 >> shift === v6ToBig(base)! >> shift;
  });
}

/** The connecting peer as Vercel saw it (Vercel sets these; a caller cannot). */
function vercelPeer(req: Request): string {
  const v = req.headers.get("x-vercel-forwarded-for");
  if (v) return v.split(",")[0].trim();
  return (req.headers.get("x-real-ip") || "").trim();
}

/** True only when the request really came through our Cloudflare proxy. */
export function viaCloudflare(req: Request): boolean {
  return isCloudflareProxiedHost(req) && isCloudflareIp(vercelPeer(req));
}

/**
 * The identity a caller is counted under. An IPv6 subscriber is handed a whole
 * /64 (2^64 addresses) and can pick a new one per request, so counting the exact
 * address made the free tier and every per-IP limit unlimited over IPv6: IPv6
 * is counted per /64. IPv4-mapped IPv6 is counted as its IPv4. Idempotent, so a
 * value forwarded by our own MCP server comes back unchanged.
 */
export function ipBucket(raw: string): string {
  const ip = raw.trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  if (!ip.includes(":") || ip.endsWith("/64")) return ip;
  const mapped = ip.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped) return mapped[1];
  const [head, tail] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail !== undefined && tail ? tail.split(":") : [];
  if (tail === undefined && left.length !== 8) return ip;
  const groups = [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return ip;
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":")}::/64`;
}

export function clientIp(req: Request): string {
  return ipBucket(rawClientIp(req));
}

function rawClientIp(req: Request): string {
  const forwarded = signedForwardedIp(req);
  if (forwarded) return forwarded;
  /**
   * Cloudflare first, because it is in front of Vercel and that changes who
   * "the client" is.
   *
   * 402.com.tr is proxied through Cloudflare, so the connection Vercel sees
   * comes from a Cloudflare edge server — and `x-vercel-forwarded-for`
   * faithfully reports that edge, not the caller. Cloudflare's PoPs and
   * connections vary, so every request could arrive under a different identity.
   *
   * Measured on 2026-09-14: four consecutive free-tier calls from one machine
   * each came back `x-free-tier: true, x-free-remaining: 0` — each was counted
   * as somebody's first call of the day. `cf-cache-status: DYNAMIC` and
   * `x-vercel-cache: MISS` on all of them, so nothing was cached; the counter
   * was simply writing a fresh key every time.
   *
   * Two things were silently ineffective, not one. The free tier promises one
   * call per IP per day on every surface we publish, and was giving them away
   * without limit. The per-IP rate limit that exists to blunt a DoS was
   * bucketing by edge connection, which is close to no limit at all. Both read
   * this function.
   *
   * `cf-connecting-ip` is safe to trust only on a hostname Cloudflare proxies:
   * Cloudflare overwrites it on every proxied request, so a caller cannot forge
   * it while coming through the proxy. The same deployment also answers on
   * Vercel hosts (402-eight.vercel.app, preview URLs) that Cloudflare never sees,
   * and there the header is whatever the caller typed — a fresh value per call
   * was a fresh free call, a fresh 60/min bucket and a way round the bad-token
   * block. So off the proxied hosts it is ignored and Vercel's own headers,
   * which Vercel sets from the real connection, decide.
   */
  const cf = viaCloudflare(req) ? req.headers.get("cf-connecting-ip") : null;
  if (cf) return cf.trim();
  const vercel = req.headers.get("x-vercel-forwarded-for");
  if (vercel) return vercel.split(",")[0].trim();
  const real = req.headers.get("x-real-ip");
  if (real) return real.trim();
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  return "unknown";
}

/**
 * Caller ISO-3166 alpha-2 country code. Cloudflare overwrites `cf-ipcountry` on
 * every proxied request, so check it before Vercel's header (which sees the
 * Cloudflare PoP behind the proxy). Unknown markers ("XX", "T1") return "".
 */
/**
 * Caller ISO-3166-2 subdivision (the part after the dash, e.g. "43" for Crimea), from Vercel's
 * geo header. Only trusted when Vercel's country header is the one in use. "" when unknown.
 */
export function clientRegion(req: Request): string {
  // Behind Cloudflare, Vercel geolocates the PoP, not the caller: use Cloudflare's own
  // visitor-location header (cf-region-code, "Add visitor location headers"). Absent → "".
  const cfRegion = viaCloudflare(req) && req.headers.get("cf-ipcountry");
  const raw = ((cfRegion ? req.headers.get("cf-region-code") : req.headers.get("x-vercel-ip-country-region")) || "").trim().toUpperCase();
  return /^[A-Z0-9]{1,3}$/.test(raw) ? raw : "";
}

export function clientCountry(req: Request): string {
  // Same rule as clientIp: cf-ipcountry is only Cloudflare's on the proxied hosts.
  // Elsewhere (402-eight.vercel.app) a US caller could type "TR" past the
  // stock-swap US block, so Vercel's own geo header decides there.
  const cf = viaCloudflare(req) ? req.headers.get("cf-ipcountry") : null;
  const raw = (cf || req.headers.get("x-vercel-ip-country") || "").trim().toUpperCase();
  return /^[A-Z]{2}$/.test(raw) && raw !== "XX" ? raw : "";
}
