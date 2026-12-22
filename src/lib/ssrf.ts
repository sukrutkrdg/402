/**
 * SSRF guard for caller-supplied URLs.
 *
 * Extracted from alerts.ts so the same check protects every place we fetch a
 * URL a stranger handed us — webhooks and, now, page fetching. A paid endpoint
 * that fetches arbitrary URLs is a proxy into our network unless every hop is
 * validated, so this is the one gate all of them go through.
 */

import "server-only";
import net from "node:net";
import { lookup } from "node:dns/promises";

const V4_BLOCKED = new net.BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation (TEST-NET-1)
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16],
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation (TEST-NET-2)
  ["203.0.113.0", 24], // documentation (TEST-NET-3)
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved
] as const) {
  V4_BLOCKED.addSubnet(network, prefix, "ipv4");
}
V4_BLOCKED.addAddress("255.255.255.255", "ipv4");

const V6_BLOCKED = new net.BlockList();
for (const [network, prefix] of [
  ["::", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48], // local-use NAT64
  ["100::", 64], // discard
  ["2001::", 32], // Teredo: embeds an (obfuscated) IPv4 we cannot vet
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
  ["2001:db8::", 32],
] as const) {
  V6_BLOCKED.addSubnet(network, prefix, "ipv6");
}

function ipv6Bytes(ip: string): number[] | null {
  let input = ip.toLowerCase().split("%")[0];
  if (!input.includes(":")) return null;

  if (input.includes(".")) {
    const at = input.lastIndexOf(":");
    if (at < 0) return null;
    const parts = input.slice(at + 1).split(".");
    if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p) || Number(p) > 255)) return null;
    const n = parts.map(Number);
    input = `${input.slice(0, at + 1)}${((n[0] << 8) | n[1]).toString(16)}:${((n[2] << 8) | n[3]).toString(16)}`;
  }

  const halves = input.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  if ([...left, ...right].some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;

  const missing = 8 - left.length - right.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...left, ...Array<string>(missing).fill("0"), ...right];
  if (groups.length !== 8) return null;

  return groups.flatMap((g) => {
    const n = parseInt(g, 16);
    return [n >>> 8, n & 255];
  });
}

function ipv6String(bytes: number[]): string {
  const groups: string[] = [];
  for (let i = 0; i < 16; i += 2) groups.push(((bytes[i] << 8) | bytes[i + 1]).toString(16));
  return groups.join(":");
}

/** True if an IP literal is in a private / loopback / link-local / metadata range. */
export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) return V4_BLOCKED.check(ip, "ipv4");

  const bytes = ipv6Bytes(ip);
  if (!bytes) return false;

  const mapped = bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff;
  if (mapped) return V4_BLOCKED.check(bytes.slice(12).join("."), "ipv4");
  // 6to4 (2002::/16) carries an IPv4 in bytes 2..5: vet that address.
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return V4_BLOCKED.check(bytes.slice(2, 6).join("."), "ipv4");

  return V6_BLOCKED.check(ipv6String(bytes), "ipv6");
}

/**
 * Rejects URLs that could be used for SSRF: non-https, localhost/.local, private
 * IP literals, or hostnames that resolve to private addresses.
 *
 * `what` only shapes the error message so callers can say "webhook" or "url".
 * Note this must be re-run on every redirect hop: a public hostname is free to
 * 302 into the metadata service, and one check at the start would miss it.
 */
export async function assertSafeUrl(raw: string, what = "url"): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Invalid ${what}: must be a valid URL`);
  }
  if (url.protocol !== "https:") throw new Error(`Invalid ${what}: must be an https:// URL`);

  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (/^(localhost|.*\.local|.*\.internal)$/i.test(host)) {
    throw new Error(`Invalid ${what}: host not allowed`);
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error(`Invalid ${what}: private/internal address not allowed`);
    return url;
  }
  let addrs;
  try {
    addrs = await lookup(host, { all: true });
  } catch {
    throw new Error(`Invalid ${what}: host could not be resolved`);
  }
  if (addrs.length === 0 || addrs.some((a) => isPrivateIp(a.address))) {
    throw new Error(`Invalid ${what}: resolves to a private/internal address`);
  }
  return url;
}
