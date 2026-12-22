/**
 * Which wallet paid for this request.
 *
 * x402 v2 renamed the payment header. A v1 client sends `X-PAYMENT`; a v2 client
 * sends `PAYMENT-SIGNATURE`, and every current client is v2 — our own challenges
 * advertise `x402Version: 2`. We only ever read `x-payment`, so from the day we
 * moved to v2 this returned "" for every real payment, and everything keyed on
 * the payer quietly stopped:
 *
 *   - `payersToday` on the dashboard read 0 while settlements were landing on
 *     chain, which we spent time reading as "no external buyers".
 *   - `usage:firstsvc` and `usage:payersvc` were never written, so no wallet
 *     could be shown what it had bought.
 *   - Worst: buy-credits could not index the balance against the paying wallet,
 *     so credit recovery was never armed. A buyer who lost their token had no
 *     way back to a balance they had paid for.
 *
 * The body is the same either way — base64 JSON — and the EIP-3009 payload
 * carries the payer at `payload.authorization.from`. The search stays structural
 * rather than reaching for that exact path, because the Permit2 variant of the
 * same scheme nests it differently and a missed payer is silent.
 */

import { createHash } from "node:crypto";

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** Depth-first search for the first address-shaped value under a payer-ish key. */
function dig(o: unknown, depth = 0): string {
  if (!o || typeof o !== "object" || depth > 6) return "";
  for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
    if (/^(from|payer|sender|owner)$/i.test(k) && typeof v === "string" && ADDRESS.test(v)) return v;
    if (v && typeof v === "object") {
      const r = dig(v, depth + 1);
      if (r) return r;
    }
  }
  return "";
}

/**
 * The paying wallet, lowercased, or "" when it cannot be read.
 *
 * Never throws: this feeds analytics and the credit-recovery index, and neither
 * is worth failing a paid request over.
 */
export function payerFromHeaders(headers: { get(name: string): string | null }): string {
  // v2 first — it is what every current client sends — then the v1 name so an
  // older client keeps working.
  for (const name of ["payment-signature", "x-payment"]) {
    const h = headers.get(name);
    if (!h) continue;
    try {
      const json = Buffer.from(h, "base64").toString("utf8");
      const found = dig(JSON.parse(json));
      if (found) return found.toLowerCase();
    } catch {
      /* try the next header */
    }
  }
  return "";
}

/** Depth-first search for the first CAIP-2 `network` string the payer chose. */
function digNetwork(o: unknown, depth = 0): "base" | "solana" | "" {
  if (!o || typeof o !== "object" || depth > 6) return "";
  for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
    if (/^network$/i.test(k) && typeof v === "string") {
      if (/^solana:/i.test(v)) return "solana";
      if (/^eip155:/i.test(v)) return "base";
    }
    if (v && typeof v === "object") {
      const r = digNetwork(v, depth + 1);
      if (r) return r;
    }
  }
  return "";
}

/**
 * Which chain settled this payment — "base" | "solana" | "" (unreadable).
 *
 * The x402 v2 payment payload carries the chosen accepts entry's `network` in
 * CAIP-2 form (`eip155:8453` = Base, `solana:…` = Solana). Read structurally so
 * a nested scheme variant still resolves. Never throws — this only tags
 * analytics, which is not worth failing a paid request over.
 */
export function networkFromHeaders(headers: { get(name: string): string | null }): "base" | "solana" | "" {
  for (const name of ["payment-signature", "x-payment"]) {
    const h = headers.get(name);
    if (!h) continue;
    try {
      const net = digNetwork(JSON.parse(Buffer.from(h, "base64").toString("utf8")));
      if (net) return net;
    } catch {
      /* try the next header */
    }
  }
  return "";
}

/** The payment header withX402 acts on (v2 name first), then the v1 name. */
export function rawPaymentHeader(headers: { get(name: string): string | null }): string {
  return headers.get("payment-signature") || headers.get("x-payment") || "";
}

/**
 * What makes a signed payment THIS payment, independent of how its JSON was
 * written out — or null when the header cannot be read.
 *
 * The replay lock used to hash the raw header bytes. The same signed
 * authorization re-serialised (other whitespace, other key order) or sent under
 * the other header name hashed differently, so one payment ran the handler — and
 * its upstream spend — once per copy while only one copy could settle. What the
 * chain enforces once is what the lock has to key on:
 *
 *   - EVM EIP-3009: (from, nonce) — the token contract burns that pair.
 *   - EVM Permit2: (from, nonce) — Permit2's nonce bitmap does the same.
 *   - Solana: the transaction itself. Its bytes are hashed after base64 decoding,
 *     so a re-encoded string of the same transaction is the same id.
 *
 * The network is part of the id: one wallet may use the same nonce on two chains.
 * Never throws.
 */
export function paymentReplayId(headers: { get(name: string): string | null }): string | null {
  const raw = rawPaymentHeader(headers);
  if (!raw) return null;
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(raw.trim(), "base64").toString("utf8"));
  } catch {
    return null;
  }
  if (!decoded || typeof decoded !== "object") return null;
  const d = decoded as Record<string, unknown>;
  const accepted = (d.accepted && typeof d.accepted === "object" ? d.accepted : {}) as Record<string, unknown>;
  const network = String(accepted.network ?? d.network ?? "").trim().toLowerCase();
  const p = (d.payload && typeof d.payload === "object" ? d.payload : null) as Record<string, unknown> | null;
  if (!p) return null;

  const evm = (auth: unknown, nonceOf: (n: string) => string): string | null => {
    if (!auth || typeof auth !== "object") return null;
    const a = auth as Record<string, unknown>;
    const from = typeof a.from === "string" ? a.from.trim().toLowerCase() : "";
    const nonce = typeof a.nonce === "string" || typeof a.nonce === "number" ? nonceOf(String(a.nonce).trim()) : "";
    if (!ADDRESS.test(from) || !nonce) return null;
    return `evm:${network}:${from}:${nonce}`;
  };
  // EIP-3009 nonces are bytes32 hex; Permit2 nonces are uint256, sent in decimal.
  const asUint = (n: string): string => {
    try {
      return BigInt(n).toString(10);
    } catch {
      return n.toLowerCase();
    }
  };
  // Same precedence as the facilitator: when permit2Authorization is present it is
  // what gets verified and settled, and authorization is ignored. Checking EIP-3009
  // first let one Permit2 payment carry a dummy authorization per copy and get its
  // own replay lock each time.
  if (p.permit2Authorization !== undefined && p.permit2Authorization !== null) return evm(p.permit2Authorization, asUint);
  const viaEip3009 = evm(p.authorization, (n) => n.toLowerCase());
  if (viaEip3009) return viaEip3009;

  if (typeof p.transaction === "string" && p.transaction.trim()) {
    const bytes = Buffer.from(p.transaction.trim(), "base64");
    if (bytes.length === 0) return null;
    return `svm:${network}:${createHash("sha256").update(bytes).digest("hex")}`;
  }
  return null;
}
