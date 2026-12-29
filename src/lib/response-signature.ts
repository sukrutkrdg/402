/**
 * Seller-origin signing — proves 402.com.tr issued a particular paid response.
 *
 * Every 200 JSON response is signed with an Ed25519 key over the SHA-256 of the
 * EXACT response bytes plus a per-call nonce and timestamp. The signature can't
 * live in the body (it would change the bytes it signs), so it rides in response
 * headers; the body hash binds it to the bytes a reader actually received.
 *
 * A verifier (e.g. an ARL job pinning the response) can then prove origin:
 *   1. sha256(received body bytes) === x-sig-body-sha256
 *   2. ed25519-verify(publishedPubKey, base64decode(x-sig-msg), base64decode(x-sig))
 * The published key is served at /.well-known/402-signing-key.json.
 *
 * Off by default: with no RESPONSE_SIGNING_KEY set, responses are unsigned. It
 * NEVER throws on the response path — any problem returns the response unchanged,
 * so signing can't break a paid call.
 */

import "server-only";
import crypto from "node:crypto";

// Fixed DER prefixes that wrap a raw 32-byte Ed25519 seed / public key so Node's
// crypto can load them — lets the key live in env as a plain 32-byte hex seed.
const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export const SIGNING_ALG = "ed25519";
export const SIGNING_KEY_ID = "402cmtr-ed25519-2";
/**
 * Keys that must never sign or be trusted again. Key 1's private half was
 * committed to this public repository in a test, so anyone can sign with it.
 */
export const REVOKED_KEYS = [
  {
    keyId: "402cmtr-ed25519-1",
    publicKey: "JdpVAKabNDuF7LIaj84FptP5yN2zSTovpPe0jPfK5fU=",
    exposedSince: "2026-12-09",
    reason: "The private key was public. A signature by this key does not prove origin, whatever its timestamp.",
  },
];
export const isRevokedKey = (publicKey: string | null | undefined) => REVOKED_KEYS.some((k) => k.publicKey === publicKey);
/** Canonical signed-message version tag — bump if the message shape changes. */
export const CANON_VERSION = "402.com.tr/response-signature/v1";
export const VERDICT_PROOF_VERSION = "402.com.tr/verdict-proof/v1";

export interface VerdictProof {
  alg: typeof SIGNING_ALG;
  keyId: string;
  pubkey: string;
  version: typeof VERDICT_PROOF_VERSION;
  msgB64: string;
  sig: string;
}

/**
 * Sign a t0 token verdict snapshot so third parties can cryptographically verify
 * against /.well-known/402-signing-key.json that x402 Bazaar recorded `verdict`
 * (e.g. AVOID) at timestamp `at` BEFORE a token later rugged.
 */
export function signVerdictProof(input: {
  chain: string;
  address: string;
  verdict: string;
  at: string;
  priceUsd: number | null;
  liquidityUsd: number | null;
}): VerdictProof | null {
  try {
    const k = keys();
    if (!k) return null;
    const normAddr = input.chain === "solana" ? input.address : input.address.toLowerCase();
    const msg = [
      VERDICT_PROOF_VERSION,
      input.chain,
      normAddr,
      input.verdict,
      input.at,
      `priceUsd:${input.priceUsd ?? "none"}`,
      `liquidityUsd:${input.liquidityUsd ?? "none"}`,
    ].join("\n");
    const sig = crypto.sign(null, Buffer.from(msg, "utf8"), k.priv).toString("base64");
    return {
      alg: SIGNING_ALG,
      keyId: SIGNING_KEY_ID,
      pubkey: k.pubB64,
      version: VERDICT_PROOF_VERSION,
      msgB64: Buffer.from(msg, "utf8").toString("base64"),
      sig,
    };
  } catch {
    return null;
  }
}

interface Keys {
  priv: crypto.KeyObject;
  pubB64: string;
}
let cached: Keys | null | undefined;

function keys(): Keys | null {
  if (cached !== undefined) return cached;
  const seedHex = (process.env.RESPONSE_SIGNING_KEY || "").trim().replace(/^0x/, "");
  if (!/^[0-9a-fA-F]{64}$/.test(seedHex)) {
    cached = null;
    return null;
  }
  try {
    const priv = crypto.createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, Buffer.from(seedHex, "hex")]), format: "der", type: "pkcs8" });
    const spki = crypto.createPublicKey(priv).export({ format: "der", type: "spki" });
    const pubB64 = Buffer.from(spki.subarray(SPKI_PREFIX.length)).toString("base64");
    // Unsigned is honest; signed with a public private key is not.
    cached = isRevokedKey(pubB64) ? null : { priv, pubB64 };
  } catch {
    cached = null;
  }
  return cached;
}

export function signingEnabled(): boolean {
  return keys() !== null;
}

/** Public key material + verification recipe for /.well-known and docs. */
export function signingKeyInfo() {
  const k = keys();
  if (!k) return { enabled: false as const, alg: SIGNING_ALG, keyId: SIGNING_KEY_ID, revokedKeys: REVOKED_KEYS };
  return {
    enabled: true as const,
    alg: SIGNING_ALG,
    keyId: SIGNING_KEY_ID,
    publicKey: k.pubB64,
    revokedKeys: REVOKED_KEYS,
    publicKeyFormat: "raw Ed25519, base64 (32 bytes)",
    canonicalMessageVersion: CANON_VERSION,
    headers: ["x-sig-alg", "x-sig-keyid", "x-sig-pubkey", "x-sig-ts", "x-sig-nonce", "x-sig-body-sha256", "x-sig-msg", "x-sig"],
    verify:
      "1) confirm sha256(exact response body bytes) === x-sig-body-sha256; " +
      "2) ed25519-verify this publicKey over base64decode(x-sig-msg) with signature base64decode(x-sig). " +
      "x-sig-msg is the exact signed string: the canonical version, method, full URL, timestamp, nonce, and 'sha256:'+bodyHash, newline-joined.",
    docs: "https://402.com.tr/docs/response-signature",
  };
}

/**
 * Sign a response. Pass the request (for method + URL) and the response the route
 * produced; get back a response with provenance headers over its exact bytes.
 * Only 200 JSON is signed; everything else (402 challenges, errors, no key) is
 * returned untouched. Never throws.
 */
export async function signResponse(req: Request, res: Response): Promise<Response> {
  try {
    const k = keys();
    if (!k || res.status !== 200) return res;
    if (!(res.headers.get("content-type") || "").includes("application/json")) return res;

    const body = await res.clone().text();
    const bodyHash = crypto.createHash("sha256").update(body, "utf8").digest("hex");
    const ts = new Date().toISOString();
    const nonce = crypto.randomUUID();
    const msg = [CANON_VERSION, req.method || "GET", req.url, ts, nonce, `sha256:${bodyHash}`].join("\n");
    const sig = crypto.sign(null, Buffer.from(msg, "utf8"), k.priv).toString("base64");

    const headers = new Headers(res.headers);
    headers.set("x-sig-alg", SIGNING_ALG);
    headers.set("x-sig-keyid", SIGNING_KEY_ID);
    headers.set("x-sig-pubkey", k.pubB64);
    headers.set("x-sig-ts", ts);
    headers.set("x-sig-nonce", nonce);
    headers.set("x-sig-body-sha256", bodyHash);
    headers.set("x-sig-msg", Buffer.from(msg, "utf8").toString("base64"));
    headers.set("x-sig", sig);
    return new Response(body, { status: res.status, statusText: res.statusText, headers });
  } catch {
    return res;
  }
}
