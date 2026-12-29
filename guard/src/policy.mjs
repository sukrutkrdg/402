/** Reads the owner's policy. Anything unknown or missing is an error: a typo must not widen a rule. */
import { getAddress, isAddress } from "viem";

const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";
export const PRICE_SCALE = 10n ** 12n;

const lower = (value, where) => {
  if (typeof value !== "string" || !isAddress(value, { strict: false })) throw new Error(`${where}: not an address`);
  // A mixed-case address carries a checksum, so a mistyped one is caught here.
  if (value !== value.toLowerCase() && getAddress(value) !== value) throw new Error(`${where}: bad checksum`);
  return value.toLowerCase();
};
const usd = (value, where) => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error(`${where}: must be a number of dollars`);
  return BigInt(Math.round(value * 1e6)) * (PRICE_SCALE / 1_000_000n);
};
const seconds = (value, where) => {
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${where}: must be a whole number of seconds`);
  return value;
};
function only(object, keys, where) {
  if (!object || typeof object !== "object" || Array.isArray(object)) throw new Error(`${where}: must be an object`);
  for (const key of Object.keys(object)) if (!keys.includes(key)) throw new Error(`${where}: unknown setting "${key}"`);
  return object;
}

export function loadPolicy(raw) {
  only(raw, ["chainId", "tokens", "wrappedNative", "nativeUsd", "nativeFeed", "payees", "payments", "x402", "approvals", "swaps", "signIn", "maxSignatureSeconds", "maxGasUsd", "tokenCheck"], "policy");
  if (!Number.isInteger(raw.chainId) || raw.chainId <= 0) throw new Error("policy.chainId: must be a whole number");
  const price = (o, where, usdKey = "usd", feedKey = "feed") => {
    if ((o[usdKey] === undefined) === (o[feedKey] === undefined)) throw new Error(`${where}: set exactly one of ${usdKey} and ${feedKey}`);
    if (o[feedKey] !== undefined) return { feed: lower(o[feedKey], `${where}.${feedKey}`) };
    const fixed = usd(o[usdKey], `${where}.${usdKey}`);
    if (fixed === 0n) throw new Error(`${where}: the price must be above zero`);
    return { fixed };
  };

  const tokens = new Map();
  for (const [i, t] of (raw.tokens ?? []).entries()) {
    const where = `policy.tokens[${i}]`;
    only(t, ["symbol", "address", "decimals", "usd", "feed", "trusted"], where);
    if (!Number.isInteger(t.decimals) || t.decimals < 0 || t.decimals > 36) throw new Error(`${where}.decimals: must be 0 to 36`);
    const address = lower(t.address, `${where}.address`);
    if (tokens.has(address)) throw new Error(`${where}: listed twice`);
    tokens.set(address, { address, symbol: String(t.symbol ?? address), decimals: t.decimals, price: price(t, where), trusted: t.trusted === true });
  }

  const p = raw.payments && only(raw.payments, ["maxUsd", "dailyUsd"], "policy.payments");
  const x = raw.x402 && only(raw.x402, ["token", "maxUsd", "dailyUsd"], "policy.x402");
  const a = raw.approvals && only(raw.approvals, ["spenders", "maxUsd"], "policy.approvals");
  const s = raw.swaps && only(raw.swaps, ["router", "maxSlippageBps", "maxUsd", "dailyUsd"], "policy.swaps");
  const l = raw.signIn && only(raw.signIn, ["domains", "requireExpiry"], "policy.signIn");
  const c = raw.tokenCheck && only(raw.tokenCheck, ["url"], "policy.tokenCheck");
  if (raw.payees?.length && !p) throw new Error("policy.payments: needed when payees are listed");
  if (s && (!Number.isInteger(s.maxSlippageBps) || s.maxSlippageBps < 0 || s.maxSlippageBps > 1000)) throw new Error("policy.swaps.maxSlippageBps: must be 0 to 1000");
  const wrappedNative = raw.wrappedNative === undefined ? null : lower(raw.wrappedNative, "policy.wrappedNative");
  if (wrappedNative && !tokens.has(wrappedNative)) throw new Error("policy.wrappedNative: must be one of the tokens");
  if (x && !tokens.has(lower(x.token, "policy.x402.token"))) throw new Error("policy.x402.token: must be one of the tokens");
  if (c && !/^https:\/\//.test(c.url)) throw new Error("policy.tokenCheck.url: must start with https://");

  return {
    chainId: raw.chainId,
    tokens,
    wrappedNative,
    nativePrice: price(raw, "policy", "nativeUsd", "nativeFeed"),
    payees: new Set((raw.payees ?? []).map((v, i) => lower(v, `policy.payees[${i}]`))),
    payments: p ? { maxUsd: usd(p.maxUsd, "policy.payments.maxUsd"), dailyUsd: usd(p.dailyUsd, "policy.payments.dailyUsd") } : null,
    x402: x ? { token: lower(x.token, "policy.x402.token"), maxUsd: usd(x.maxUsd, "policy.x402.maxUsd"), dailyUsd: usd(x.dailyUsd, "policy.x402.dailyUsd") } : null,
    approvals: a ? { spenders: new Set(a.spenders.map((v, i) => lower(v, `policy.approvals.spenders[${i}]`))), maxUsd: usd(a.maxUsd, "policy.approvals.maxUsd") } : null,
    swaps: s
      ? { router: lower(s.router, "policy.swaps.router"), slippageBps: BigInt(s.maxSlippageBps), maxUsd: usd(s.maxUsd, "policy.swaps.maxUsd"), dailyUsd: usd(s.dailyUsd, "policy.swaps.dailyUsd") }
      : null,
    signIn: l ? { domains: new Set(l.domains.map((d) => String(d).toLowerCase())), requireExpiry: l.requireExpiry === true } : null,
    maxSignatureSeconds: seconds(raw.maxSignatureSeconds ?? 3600, "policy.maxSignatureSeconds"),
    maxGasUsd: usd(raw.maxGasUsd ?? 5, "policy.maxGasUsd"),
    tokenCheck: c ? { url: c.url } : null,
    permit2: PERMIT2,
  };
}
