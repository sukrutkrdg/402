/**
 * safe-swap — check, then swap, in one call.
 *
 * 1. Verdict on the token being bought (token-verdict; a Base major is taken as SAFE).
 * 2. The caller's policy: the weakest verdict it accepts, a trade-size cap, a
 *    slippage cap and an optional token allowlist. Our own recommended max size
 *    from the verdict is enforced too.
 * 3. Only when every rule passes: the best-route swap (base-swap), then a guard
 *    over the transaction itself (target contract, approval spender, ETH value,
 *    amount sold) so the caller signs only what it asked for.
 *
 * The answer is GO with a ready-to-sign transaction, or STOP with the rule that
 * failed and no transaction. Paid responses are Ed25519-signed by the route, so
 * the caller can later prove the check ran before it traded.
 */

import { BASE_CHAIN, baseSwap, type SwapChain } from "./base-swap";
import { tokenVerdict } from "./token-verdict";

type Verdict = "SAFE" | "CAUTION" | "AVOID" | "UNKNOWN";
const RANK: Record<Verdict, number> = { SAFE: 3, CAUTION: 2, UNKNOWN: 1, AVOID: 0 };

/** Contracts a Base or Arbitrum swap may target (same addresses on both): 0x's AllowanceHolder, LCX Liberty DEX's router and fee contract. */
export const SWAP_TARGETS = new Set([
  "0x0000000000001ff3684f28c67538d4d072c22734",
  "0x0000000000b1ae06c96ab73ff4360d7aeaab56f0",
  "0xa21cc8129ac9ed88435c67b889f66c0279bf63ce",
]);
const NATIVE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

export interface Quote {
  router: string;
  sell: { symbol: string; address: string; amount: string; amountBaseUnits: string };
  buy: { symbol: string; address: string; amount: string | null; minAmount: string | null };
  needsApproval: { token: string; spender: string } | null;
  insufficientBalance: boolean;
  transaction: { chainId: number; from: string; to: string; data: string; value: string; gas: string | null };
  [k: string]: unknown;
}

export interface Check {
  rule: string;
  ok: boolean;
  detail: string;
}

const majorKey = (majors: SwapChain["majors"], t: string) => {
  const q = t.trim();
  if (majors[q.toUpperCase()]) return q.toUpperCase();
  const hit = Object.entries(majors).find(([, v]) => v.address.toLowerCase() === q.toLowerCase());
  return hit ? hit[0] : null;
};

/** What safe-swap needs from a chain beyond the swap itself. */
export interface SafeSwapChain {
  chain: SwapChain;
  /** The swap quote on this chain (base-swap's swapOn for it). */
  swap: (params: Record<string, string>) => Promise<unknown>;
  /** Stablecoins pegged to USD: selling one gives the trade size in USD. */
  usdStables: Set<string>;
  /** Verdict on a non-major token, and what its owner can still do. */
  verdictOf: (
    address: string,
    tradeUsd: number | null,
  ) => Promise<{ verdict: Verdict; confidence: string; reasons: string[]; recommendedMaxSizeUsd: number | null; ownerView: OwnerView | null; source: string }>;
}

export const BASE_SAFE: SafeSwapChain = {
  chain: BASE_CHAIN,
  swap: (p) => baseSwap(p),
  usdStables: new Set(["USDC", "USDBC", "DAI"]),
  verdictOf: async (address, tradeUsd) => {
    const v = (await tokenVerdict({ address, ...(tradeUsd ? { amountUsd: String(tradeUsd) } : {}) })) as {
      verdict: Verdict;
      confidence: string;
      reasons: string[];
      recommendedMaxSizeUsd: number | null;
      detail?: { checks?: { ownerPowers?: OwnerView } };
    };
    return { verdict: v.verdict, confidence: v.confidence, reasons: v.reasons, recommendedMaxSizeUsd: v.recommendedMaxSizeUsd, ownerView: v.detail?.checks?.ownerPowers ?? null, source: "token-verdict" };
  },
};

function parseVerdict(v: string | undefined, fallback: Verdict): Verdict {
  const u = (v || "").trim().toUpperCase();
  return u === "SAFE" || u === "CAUTION" || u === "UNKNOWN" || u === "AVOID" ? (u as Verdict) : fallback;
}

function positive(v: string | undefined, what: string): number | null {
  if (v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${what} must be a positive number`);
  return n;
}

/** Check a quote's transaction before anyone signs it. chain: 8453 (Base, the default) or 42161 (Arbitrum). */
export function guardTransaction(q: Quote, requestedAmount: string, taker: string, chain: { id: number; name: string } = { id: 8453, name: "Base" }): Check[] {
  const to = q.transaction.to.toLowerCase();
  const value = BigInt(q.transaction.value || "0");
  const sellingEth = q.sell.address.toLowerCase() === NATIVE;
  const x = Number(q.sell.amount);
  const y = Number(requestedAmount);
  return [
    { rule: "known swap contract", ok: SWAP_TARGETS.has(to), detail: `transaction targets ${q.transaction.to}` },
    { rule: `${chain.name} mainnet`, ok: Number(q.transaction.chainId) === chain.id, detail: `chainId ${q.transaction.chainId}` },
    { rule: "sent from your wallet", ok: q.transaction.from.toLowerCase() === taker.toLowerCase(), detail: `from ${q.transaction.from}` },
    {
      // The router pays the output to the recipient written into the calldata; it must be the taker.
      rule: "pays out to your wallet",
      ok: q.transaction.data.toLowerCase().includes(taker.slice(2).toLowerCase()),
      detail: q.transaction.data.toLowerCase().includes(taker.slice(2).toLowerCase()) ? "your address is the recipient in the calldata" : "your address is not in the calldata",
    },
    {
      rule: "approval only for the swap contract and the token sold",
      ok: !q.needsApproval || (q.needsApproval.spender.toLowerCase() === to && q.needsApproval.token.toLowerCase() === q.sell.address.toLowerCase()),
      detail: q.needsApproval ? `approve ${q.needsApproval.spender} on ${q.needsApproval.token}` : "no approval needed",
    },
    {
      rule: "ETH sent only when selling ETH",
      ok: sellingEth ? value === BigInt(q.sell.amountBaseUnits) : value === 0n,
      detail: `value ${value.toString()} wei`,
    },
    {
      rule: "sells exactly the amount asked",
      ok: Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= Math.max(1e-9, Math.abs(y) * 1e-9),
      detail: `quote sells ${q.sell.amount} ${q.sell.symbol}`,
    },
  ];
}

/** Owner powers that let a token be made unsellable after it is bought. */
export const SELL_SWITCH_FLAGS = [
  "slippage_modifiable",
  "personal_slippage_modifiable",
  "transfer_pausable",
  "is_blacklisted",
  "cannot_sell_all",
  "anti_whale_modifiable",
  "owner_change_balance",
  "hidden_owner",
  "can_take_back_ownership",
] as const;

export interface OwnerView {
  status?: string;
  reason?: string;
  saw?: { powers?: string[] };
}

const OPT_OUT = "(pass allowMutableSellControls=1 to accept)";

export function sellSwitchCheck(o: OwnerView | null): Check {
  const rule = "owner cannot switch selling off after you buy";
  if (!o || !o.status) return { rule, ok: false, detail: `owner powers could not be read, so this was not confirmed ${OPT_OUT}` };
  if (o.status === "not_applicable") return { rule, ok: true, detail: o.reason || "not applicable" };
  if (o.status === "unverified") return { rule, ok: false, detail: `not confirmed: ${o.reason || "owner data missing"} ${OPT_OUT}` };
  // Upstream reports an established token's issuer controls as clean context.
  if (o.status === "clean") return { rule, ok: true, detail: o.reason || "no mutable sell controls" };
  const all = o.saw?.powers || [];
  const flags = all.map((p) => p.split(" ")[0]).filter((f) => (SELL_SWITCH_FLAGS as readonly string[]).includes(f));
  if (!flags.length) return { rule, ok: true, detail: `owner controls remain, none can block a sell: ${all.join(", ") || "ownership not renounced"}` };
  return { rule, ok: false, detail: `owner can still: ${flags.join(", ")} ${OPT_OUT}` };
}

export async function safeSwap(params: Record<string, string>) {
  return safeSwapOn(BASE_SAFE, params);
}

/** safe-swap on one chain: verdict, policy, then the guarded swap. */
export async function safeSwapOn(cfg: SafeSwapChain, params: Record<string, string>) {
  const { chain } = cfg;
  const sell = (params.sell || "").trim();
  const buy = (params.buy || "").trim();
  const amount = (params.amount || "").trim();
  const taker = (params.taker || "").trim();
  if (!sell || !buy) throw new Error(`sell and buy are required: a symbol (${chain.examples}) or a ${chain.name} 0x… address`);
  if (!/^\d*\.?\d+$/.test(amount) || Number(amount) <= 0) throw new Error("amount must be a positive number of the sell token, e.g. 100");
  if (!/^0x[0-9a-fA-F]{40}$/.test(taker)) throw new Error("taker is required: the 0x… wallet that will sign and send the swap");

  // The caller's policy. Defaults: refuse AVOID and UNKNOWN, no size cap beyond ours.
  const minVerdict = parseVerdict(params.minVerdict, "CAUTION");
  // On unless the caller opts out: refuse a token whose owner can still switch
  // selling off after the buy (raise the sell tax, pause, blacklist...).
  const blockMutableSellControls = !/^(1|true|yes)$/i.test((params.allowMutableSellControls || "").trim());
  const maxTradeUsd = positive(params.maxTradeUsd, "maxTradeUsd");
  const maxSlippageBps = positive(params.maxSlippageBps, "maxSlippageBps");
  const slippage = params.slippage ? Number(params.slippage) : 100;
  const allow = (params.allowTokens || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const checks: Check[] = [];
  const sellMajor = majorKey(chain.majors, sell);
  const buyMajor = majorKey(chain.majors, buy);
  const tradeUsd = sellMajor && cfg.usdStables.has(sellMajor) ? Number(amount) : null;

  // 1. Verdict on what is being bought.
  let verdict: { verdict: Verdict; confidence: string; reasons: string[]; recommendedMaxSizeUsd: number | null; source: string };
  let ownerView: OwnerView | null = null;
  if (buyMajor) {
    verdict = { verdict: "SAFE", confidence: "high", reasons: [`${buyMajor} is a ${chain.name} major (canonical contract).`], recommendedMaxSizeUsd: null, source: `${chain.key}-major` };
  } else {
    if (!/^0x[0-9a-fA-F]{40}$/.test(buy)) throw new Error(`buy: ${buy} is not a known symbol or a 0x… token address`);
    const { ownerView: ov, ...v } = await cfg.verdictOf(buy, tradeUsd);
    ownerView = ov;
    verdict = v;
  }
  checks.push({
    rule: `verdict at least ${minVerdict}`,
    ok: RANK[verdict.verdict] >= RANK[minVerdict],
    detail: `${verdict.verdict} (${verdict.confidence})`,
  });

  // 1b. Can the owner switch selling off after the buy? A verdict is a snapshot;
  // these powers are what can change it once the agent holds the token.
  if (blockMutableSellControls && !buyMajor) checks.push(sellSwitchCheck(ownerView));

  // 2. Policy.
  if (allow.length) {
    const okToken = (t: string, m: string | null) => allow.includes(t.toLowerCase()) || (m !== null && (allow.includes(m.toLowerCase()) || allow.includes(chain.majors[m].address.toLowerCase())));
    checks.push({ rule: "tokens on your allowlist", ok: okToken(sell, sellMajor) && okToken(buy, buyMajor), detail: `${sell} → ${buy}` });
  }
  if (maxSlippageBps !== null) {
    checks.push({ rule: `slippage at most ${maxSlippageBps} bps`, ok: slippage <= maxSlippageBps, detail: `${slippage} bps requested` });
  }
  if (maxTradeUsd !== null) {
    checks.push(
      tradeUsd === null
        ? { rule: `trade at most $${maxTradeUsd}`, ok: false, detail: `trade size in USD is known only when selling ${[...cfg.usdStables].join(", ")}; sell a stablecoin or drop maxTradeUsd` }
        : { rule: `trade at most $${maxTradeUsd}`, ok: tradeUsd <= maxTradeUsd, detail: `$${tradeUsd}` },
    );
  }
  if (verdict.recommendedMaxSizeUsd !== null && tradeUsd !== null) {
    checks.push({
      rule: "within the verdict's recommended max size",
      ok: tradeUsd <= verdict.recommendedMaxSizeUsd,
      detail: `$${tradeUsd} vs recommended max $${verdict.recommendedMaxSizeUsd}`,
    });
  }

  const base = {
    chain: chain.key,
    sell,
    buy,
    amount,
    taker,
    policy: { minVerdict, blockMutableSellControls, maxTradeUsd, maxSlippageBps, allowTokens: allow.length ? allow.filter((t) => t !== "__none__") : null, boundBy: params.policyBoundBy === "fleet" ? "fleet" : "caller" },
    verdict,
  };
  const failed = checks.filter((c) => !c.ok);
  if (failed.length) {
    return {
      decision: "STOP" as const,
      reason: failed.map((c) => `${c.rule}: ${c.detail}`).join("; "),
      ...base,
      checks,
      transaction: null,
      checkedAt: new Date().toISOString(),
    };
  }

  // 3. The swap, then a guard over its transaction. force is never passed: a honeypot stays refused.
  const quote = (await cfg.swap({ sell, buy, amount, taker, slippage: String(slippage) })) as unknown as Quote;
  const guard = guardTransaction(quote, amount, taker, chain);
  checks.push(...guard);
  const bad = guard.filter((c) => !c.ok);
  if (bad.length) {
    return {
      decision: "STOP" as const,
      reason: `transaction guard: ${bad.map((c) => `${c.rule} (${c.detail})`).join("; ")}`,
      ...base,
      checks,
      transaction: null,
      checkedAt: new Date().toISOString(),
    };
  }
  if (quote.insufficientBalance) {
    // The price is still worth showing; the transaction is not (it would revert).
    const { transaction: _unsendable, ...preview } = quote;
    void _unsendable;
    return {
      decision: "STOP" as const,
      reason: `wallet holds less than ${quote.sell.amount} ${quote.sell.symbol}`,
      ...base,
      checks,
      quotePreview: preview,
      transaction: null,
      checkedAt: new Date().toISOString(),
    };
  }

  return {
    decision: "GO" as const,
    reason: "every check passed",
    ...base,
    checks,
    quote,
    transaction: quote.transaction,
    next: quote.needsApproval
      ? "Send the approval first (approve the spender for exactly sell.amountBaseUnits), then call safe-swap again for a fresh transaction."
      : `Send \`transaction\` from the taker on ${chain.name} within about a minute.`,
    proof: "Paid responses carry an Ed25519 seller signature (x-sig-* headers); verify with /.well-known/402-signing-key.json to prove this check ran before the trade.",
    checkedAt: new Date().toISOString(),
  };
}
