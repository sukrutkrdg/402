/**
 * Asks 402.com.tr for a verdict on a token before the wallet buys it, and believes
 * the answer only if it carries a fresh signature by the key pinned below.
 */
import { createHash, createPublicKey, verify } from "node:crypto";

export const PINNED_KEY = "C6oc5ZKrM6yPIIpVGdMBusGHmdIvCPf5T1qt9mEEs+Q=";
const VERSION = "402.com.tr/response-signature/v1";
const FRESH_MS = 5 * 60_000;

export function verifySigned(body, headers, { url, key = PINNED_KEY, now = Date.now() }) {
  const message = Buffer.from(headers.get("x-sig-msg") ?? "", "base64");
  const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(key, "base64")]);
  const publicKey = createPublicKey({ key: spki, format: "der", type: "spki" });
  if (!verify(null, message, publicKey, Buffer.from(headers.get("x-sig") ?? "", "base64"))) return false;
  const [version, method, signedUrl, at, , hash] = message.toString("utf8").split("\n");
  return version === VERSION && method === "GET" && signedUrl === url && Math.abs(now - Date.parse(at)) < FRESH_MS && hash === `sha256:${createHash("sha256").update(body).digest("hex")}`;
}

/** @returns {Promise<"SAFE" | "CAUTION" | "AVOID" | "unknown">} */
export async function tokenVerdict(address, { url, param = "address", creditToken, fetcher = fetch, key, now }) {
  try {
    const target = `${url}?${param}=${address}`;
    const res = await fetcher(target, { headers: creditToken ? { "x-credit-token": creditToken } : {}, redirect: "error", signal: AbortSignal.timeout(20_000) });
    if (res.status !== 200) return "unknown";
    const body = await res.text();
    if (!verifySigned(body, res.headers, { url: target, key, now })) return "unknown";
    const data = JSON.parse(body).data;
    // Solana addresses are case-sensitive; on other chains the policy keeps them in lower case.
    const named = String(data?.[param]);
    if ((param === "mint" ? named : named.toLowerCase()) !== address) return "unknown";
    return ["SAFE", "CAUTION", "AVOID"].includes(data.verdict) ? data.verdict : "unknown";
  } catch {
    return "unknown";
  }
}
