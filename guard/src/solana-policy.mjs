/** The owner's policy for a Solana wallet. Same rules and names as on other chains. */
import { only, price, slippage, usd, yes } from "./policy.mjs";

const base58 = (value, where) => {
  if (typeof value !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) throw new Error(`${where}: not a Solana address`);
  return value;
};

export function loadSolanaPolicy(raw) {
  only(raw, ["chain", "priceChainId", "tokens", "nativeUsd", "nativeFeed", "payees", "payments", "x402", "swaps", "maxFeeUsd", "tokenCheck"], "policy");
  const tokens = new Map();
  for (const [i, t] of (raw.tokens ?? []).entries()) {
    const where = `policy.tokens[${i}]`;
    only(t, ["symbol", "mint", "decimals", "usd", "feed", "trusted", "token2022"], where);
    if (!Number.isInteger(t.decimals) || t.decimals < 0 || t.decimals > 18) throw new Error(`${where}.decimals: must be 0 to 18`);
    const address = base58(t.mint, `${where}.mint`);
    if (tokens.has(address)) throw new Error(`${where}: listed twice`);
    tokens.set(address, { address, symbol: String(t.symbol ?? address), decimals: t.decimals, price: price(t, where), trusted: t.trusted === true, token2022: t.token2022 === true });
  }
  const limits = (o, where) => ({ maxUsd: usd(o.maxUsd, `${where}.maxUsd`), dailyUsd: usd(o.dailyUsd, `${where}.dailyUsd`) });
  const p = raw.payments && only(raw.payments, ["maxUsd", "dailyUsd"], "policy.payments");
  const x = raw.x402 && only(raw.x402, ["token", "maxUsd", "dailyUsd", "requireSeller"], "policy.x402");
  const s = raw.swaps && only(raw.swaps, ["maxSlippageBps", "maxUsd", "dailyUsd"], "policy.swaps");
  const c = raw.tokenCheck && only(raw.tokenCheck, ["url"], "policy.tokenCheck");
  if (raw.payees?.length && !p) throw new Error("policy.payments: needed when payees are listed");
  if (x && !tokens.has(x.token)) throw new Error("policy.x402.token: must be one of the tokens");
  if (c && !/^https:\/\//.test(c.url)) throw new Error("policy.tokenCheck.url: must start with https://");
  return {
    solana: true,
    chainId: "solana",
    priceChainId: raw.priceChainId ?? 1,
    tokens,
    nativePrice: price(raw, "policy", "nativeUsd", "nativeFeed"),
    payees: new Set((raw.payees ?? []).map((v, i) => base58(v, `policy.payees[${i}]`))),
    payments: p ? limits(p, "policy.payments") : null,
    x402: x ? { token: x.token, ...limits(x, "policy.x402"), requireSeller: yes(x.requireSeller, "policy.x402.requireSeller") } : null,
    swaps: s ? { slippageBps: slippage(s.maxSlippageBps), ...limits(s, "policy.swaps") } : null,
    maxGasUsd: usd(raw.maxFeeUsd ?? 1, "policy.maxFeeUsd"),
    tokenCheck: c ? { url: c.url } : null,
  };
}
