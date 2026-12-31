/**
 * Asks 402.com.tr whether a token is safe to buy, and believes the answer only if it
 * carries a fresh signature by the key pinned below, for this token on this chain.
 * Needs nothing from the wallet.
 */
import { createHash, createPublicKey, verify } from "node:crypto";

export const PINNED_KEY = "C6oc5ZKrM6yPIIpVGdMBusGHmdIvCPf5T1qt9mEEs+Q=";
const SITE = "https://402.com.tr/api/x402";
const VERSION = "402.com.tr/response-signature/v1";
const FRESH_MS = 5 * 60_000;

/** Chain id to the prefix of its service. test/metamask-plugin.test.ts compares this list with the site's. */
export const CHAINS = {
  1: "eth-", 10: "op-", 56: "bsc-", 130: "unichain-", 137: "polygon-", 146: "sonic-", 480: "world-", 4663: "rh-",
  8453: "", 42161: "arb-", 43114: "avax-", 59144: "linea-", 80094: "bera-", 534352: "scroll-", solana: "sol-",
};
/** What a script sees. Anything but SAFE is not zero, so `check && buy` stops. */
export const EXIT = { SAFE: 0, CAUTION: 10, AVOID: 20, NO_ANSWER: 3 };

export class NoAnswer extends Error {
  constructor(code, message, hint) {
    super(message);
    this.code = code;
    this.hint = hint;
  }
}

export function serviceUrl(chain, token) {
  const id = String(chain).toLowerCase();
  if (!Object.hasOwn(CHAINS, id)) throw new NoAnswer("BAZAAR_INPUT", "this chain is not covered", `Use one of: ${Object.keys(CHAINS).join(", ")}.`);
  const solana = id === "solana";
  if (!(solana ? /^[1-9A-HJ-NP-Za-km-z]{32,44}$/ : /^0x[0-9a-fA-F]{40}$/).test(token)) throw new NoAnswer("BAZAAR_INPUT", `that is not a token address on ${solana ? "Solana" : "this chain"}`, "Pass the token's contract address, not its name.");
  return `${SITE}/${CHAINS[id]}token-verdict?${solana ? `mint=${token}` : `address=${token.toLowerCase()}`}`;
}

function signedFor(url, body, headers, key, now) {
  try {
    const message = Buffer.from(headers.get("x-sig-msg") ?? "", "base64");
    const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(key, "base64")]), format: "der", type: "spki" });
    if (!verify(null, message, publicKey, Buffer.from(headers.get("x-sig") ?? "", "base64"))) return false;
    const [version, method, signedUrl, at, , hash] = message.toString("utf8").split("\n");
    return version === VERSION && method === "GET" && signedUrl === url && Math.abs(now - Date.parse(at)) < FRESH_MS && hash === `sha256:${createHash("sha256").update(body).digest("hex")}`;
  } catch {
    return false;
  }
}

/** Text from the internet, shown to a person or an agent: one line, no control characters, not endless. */
const plain = (text, max) => String(text ?? "").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").trim().slice(0, max);

/** @returns {Promise<{ verdict: "SAFE" | "CAUTION" | "AVOID", [key: string]: unknown }>} */
export async function checkToken({ chain, token }, { creditToken, fetcher = fetch, key = PINNED_KEY, now = Date.now, timeoutMs = 60_000 } = {}) {
  const url = serviceUrl(chain, token);
  let res;
  let body;
  try {
    res = await fetcher(url, { headers: creditToken ? { "x-credit-token": creditToken } : { "x-402-free": "1" }, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
    body = await res.text();
  } catch {
    throw new NoAnswer("BAZAAR_UNREACHABLE", "402.com.tr did not answer", "Nothing was checked. Try again later.");
  }
  const pay = `Pay for it over x402 ($0.03 in USDC on Base or Solana) at ${url} or set BAZAAR_CREDIT_TOKEN to a prepaid credit token from 402.com.tr.`;
  if (res.status === 402) throw new NoAnswer("BAZAAR_PAYMENT_NEEDED", creditToken ? "the credit token did not pay for this check" : "today's free check on this chain is used up", pay);
  if (res.status !== 200) throw new NoAnswer("BAZAAR_NO_ANSWER", `402.com.tr could not check this token (HTTP ${res.status})`, "Nothing was decided. Do not read this as safe.");
  let answer;
  try {
    answer = JSON.parse(body);
  } catch {
    throw new NoAnswer("BAZAAR_NO_ANSWER", "the answer could not be read", "Nothing was decided. Do not read this as safe.");
  }
  if (answer?.preview) throw new NoAnswer("BAZAAR_PAYMENT_NEEDED", "today's free check on this chain is used up", pay);
  if (!signedFor(url, body, res.headers, key, now())) throw new NoAnswer("BAZAAR_SIGNATURE", "the answer has no valid, fresh signature by 402.com.tr", "Do not use it. Check this computer's clock, and that nothing sits between it and 402.com.tr.");
  const d = answer.data ?? {};
  const solana = String(chain).toLowerCase() === "solana";
  const same = solana ? d.mint === token : String(d.address).toLowerCase() === token.toLowerCase();
  if (!same || !["SAFE", "CAUTION", "AVOID"].includes(d.verdict)) throw new NoAnswer("BAZAAR_NO_ANSWER", "there is no verdict for this token", "Nothing was decided. Do not read this as safe.");
  return {
    verdict: d.verdict,
    confidence: plain(d.confidence, 20),
    summary: plain(d.headline, 300),
    reasons: (Array.isArray(d.reasons) ? d.reasons : []).slice(0, 8).map((r) => plain(r, 300)),
    ...(Number.isFinite(d.recommendedMaxSizeUsd) ? { maxSizeUsd: d.recommendedMaxSizeUsd } : {}),
    chain: String(chain).toLowerCase(),
    token,
    checkedBy: "402.com.tr, signature verified",
    note: "Point-in-time check, not financial advice.",
  };
}
