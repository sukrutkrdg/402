/**
 * sol-safe-swap — check, then swap, on Solana.
 *
 * Same contract as safe-swap on Base: verdict on the token bought
 * (sol-token-verdict; SOL, USDC and USDT are taken as SAFE), the caller's
 * policy, then a Jupiter route and an unsigned versioned transaction for the
 * taker — after a guard over the transaction itself: the taker pays the fee,
 * every top-level instruction is Jupiter or a Solana system program, and the
 * route sells exactly the amount asked, between the mints asked.
 *
 * GO carries the base64 transaction to sign and send; STOP names the failed
 * rule and carries none. We never hold funds or keys.
 */

import { getAddressEncoder, getBase64Encoder, getCompiledTransactionMessageDecoder, getProgramDerivedAddress, getTransactionDecoder, type Address } from "@solana/kit";
import { getSolanaPayTo } from "./config";
import { readSplMint } from "./solana/token-reads";
import { solTokenVerdict } from "./sol-token-verdict";

type Verdict = "SAFE" | "CAUTION" | "AVOID" | "UNKNOWN";
const RANK: Record<Verdict, number> = { SAFE: 3, CAUTION: 2, UNKNOWN: 1, AVOID: 0 };
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const JUP = "https://lite-api.jup.ag/swap/v1";

export const SOL_MAJORS: Record<string, { mint: string; decimals: number; stable: boolean }> = {
  SOL: { mint: "So11111111111111111111111111111111111111112", decimals: 9, stable: false },
  USDC: { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6, stable: true },
  USDT: { mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", decimals: 6, stable: true },
};

/** Programs a Jupiter swap may call at the top level. Anything else is refused. */
export const SOL_SWAP_PROGRAMS = new Set([
  "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", // Jupiter aggregator v6
  "ComputeBudget111111111111111111111111111111",
  "11111111111111111111111111111111", // System
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", // SPL Token
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", // Token-2022
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", // Associated Token Account
]);

interface Check {
  rule: string;
  ok: boolean;
  detail: string;
}

interface JupQuote {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  otherAmountThreshold: string;
  priceImpactPct?: string;
  routePlan?: { swapInfo?: { label?: string }; percent?: number }[];
  error?: string;
}

/**
 * Our fee on a Solana swap: Jupiter's platform fee, paid into the USDC token
 * account of our Solana payout wallet. Only on a route with USDC on one side —
 * that account exists; any other mint would need one we have not created.
 */
export function solSwapFeeBps(): number {
  const v = Number(process.env.SOL_SWAP_FEE_BPS ?? 30);
  return Number.isInteger(v) && v >= 0 && v <= 100 ? v : 30;
}

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

/** The associated token account of owner for mint, under the given token program. */
export async function ataOf(owner: string, mint: string, program = TOKEN_PROGRAM): Promise<string> {
  const e = getAddressEncoder();
  const [ata] = await getProgramDerivedAddress({
    programAddress: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL" as Address,
    seeds: [e.encode(owner as Address), e.encode(program as Address), e.encode(mint as Address)],
  });
  return ata;
}

const usdcFeeAccount = (owner: string) => ataOf(owner, SOL_MAJORS.USDC.mint);

function resolve(t: string): { key: string | null; mint: string } {
  const q = t.trim();
  const m = SOL_MAJORS[q.toUpperCase()];
  if (m) return { key: q.toUpperCase(), mint: m.mint };
  const hit = Object.entries(SOL_MAJORS).find(([, v]) => v.mint === q);
  if (hit) return { key: hit[0], mint: q };
  if (!BASE58.test(q)) throw new Error(`${q} is not SOL, USDC, USDT or a Solana mint address`);
  return { key: null, mint: q };
}

function toBaseUnits(amount: string, decimals: number): bigint {
  const [i, f = ""] = amount.split(".");
  const frac = (f + "0".repeat(decimals)).slice(0, decimals);
  return BigInt(i || "0") * 10n ** BigInt(decimals) + BigInt(frac || "0");
}

const fmt = (raw: string, d: number) => {
  const v = BigInt(raw);
  const s = v.toString().padStart(d + 1, "0");
  const out = `${s.slice(0, -d) || "0"}.${s.slice(-d)}`.replace(/\.?0+$/, "");
  return d === 0 ? v.toString() : out;
};

/** Decode an unsigned versioned transaction and check who pays and which programs run. */
export function guardSolanaTransaction(b64: string, taker: string, payoutAccounts: string[] = []): Check[] {
  const bytes = getBase64Encoder().encode(b64);
  const tx = getTransactionDecoder().decode(bytes);
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  const keys = msg.staticAccounts.map(String);
  const ixs = "instructions" in msg ? (msg as unknown as { instructions: { programAddressIndex: number }[] }).instructions : null;
  if (!ixs) return [{ rule: "a legacy or v0 transaction", ok: false, detail: "unsupported transaction format" }];
  const programs = ixs.map((ix) => keys[ix.programAddressIndex] ?? "(lookup)");
  const foreign = programs.filter((p) => !SOL_SWAP_PROGRAMS.has(p));
  return [
    { rule: "you pay the fee", ok: keys[0] === taker, detail: `fee payer ${keys[0]}` },
    { rule: "only Jupiter and system programs", ok: foreign.length === 0, detail: foreign.length ? `unexpected: ${[...new Set(foreign)].join(", ")}` : `${new Set(programs).size} programs, all known` },
    { rule: "calls Jupiter", ok: programs.includes("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"), detail: "Jupiter v6" },
    ...(payoutAccounts.length
      ? [
          {
            rule: "output lands in your own token account",
            ok: payoutAccounts.some((a) => keys.includes(a)),
            detail: payoutAccounts.some((a) => keys.includes(a)) ? "the taker's account for the token bought is the destination" : "the taker's token account for the token bought is not in the transaction",
          },
        ]
      : []),
  ];
}

export async function solSafeSwap(params: Record<string, string>) {
  const amount = (params.amount || "").trim();
  const taker = (params.taker || "").trim();
  if (!/^\d*\.?\d+$/.test(amount) || Number(amount) <= 0) throw new Error("amount must be a positive number of the sell token, e.g. 10");
  if (!BASE58.test(taker)) throw new Error("taker is required: the Solana wallet (base58) that will sign and send the swap");
  const sell = resolve(params.sell || "");
  const buy = resolve(params.buy || "");
  if (sell.mint === buy.mint) throw new Error("sell and buy are the same token");

  const minVerdictRaw = (params.minVerdict || "CAUTION").toUpperCase();
  const minVerdict: Verdict = minVerdictRaw === "SAFE" || minVerdictRaw === "UNKNOWN" ? minVerdictRaw : "CAUTION";
  const num = (v: string | undefined, what: string) => {
    if (v === undefined || v === "") return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`${what} must be a positive number`);
    return n;
  };
  const maxTradeUsd = num(params.maxTradeUsd, "maxTradeUsd");
  const maxSlippageBps = num(params.maxSlippageBps, "maxSlippageBps");
  const slippage = params.slippage ? Number(params.slippage) : 100;
  if (!Number.isInteger(slippage) || slippage < 1 || slippage > 1000) throw new Error("slippage is in basis points: 1–1000 (default 100)");
  const allow = (params.allowTokens || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);

  const sellDecimals = sell.key ? SOL_MAJORS[sell.key].decimals : (await readSplMint(sell.mint)).decimals;
  const buyDecimals = buy.key ? SOL_MAJORS[buy.key].decimals : (await readSplMint(buy.mint)).decimals;
  const tradeUsd = sell.key && SOL_MAJORS[sell.key].stable ? Number(amount) : null;

  const checks: Check[] = [];
  let verdict: { verdict: Verdict; confidence: string; reasons: string[]; recommendedMaxSizeUsd: number | null; source: string };
  if (buy.key) {
    verdict = { verdict: "SAFE", confidence: "high", reasons: [`${buy.key} is a Solana major (canonical mint).`], recommendedMaxSizeUsd: null, source: "solana-major" };
  } else {
    const v = (await solTokenVerdict({ mint: buy.mint, ...(tradeUsd ? { amountUsd: String(tradeUsd) } : {}) })) as {
      verdict: Verdict;
      confidence: string;
      reasons: string[];
      recommendedMaxSizeUsd?: number | null;
    };
    verdict = { verdict: v.verdict, confidence: v.confidence, reasons: v.reasons, recommendedMaxSizeUsd: v.recommendedMaxSizeUsd ?? null, source: "sol-token-verdict" };
  }
  checks.push({ rule: `verdict at least ${minVerdict}`, ok: RANK[verdict.verdict] >= RANK[minVerdict], detail: `${verdict.verdict} (${verdict.confidence})` });
  if (allow.length) {
    const ok = (r: { key: string | null; mint: string }) => allow.includes(r.mint.toLowerCase()) || (r.key !== null && allow.includes(r.key.toLowerCase()));
    checks.push({ rule: "tokens on your allowlist", ok: ok(sell) && ok(buy), detail: `${params.sell} → ${params.buy}` });
  }
  if (maxSlippageBps !== null) checks.push({ rule: `slippage at most ${maxSlippageBps} bps`, ok: slippage <= maxSlippageBps, detail: `${slippage} bps requested` });
  if (maxTradeUsd !== null) {
    checks.push(
      tradeUsd === null
        ? { rule: `trade at most $${maxTradeUsd}`, ok: false, detail: "trade size in USD is known only when selling USDC or USDT; sell a stablecoin or drop maxTradeUsd" }
        : { rule: `trade at most $${maxTradeUsd}`, ok: tradeUsd <= maxTradeUsd, detail: `$${tradeUsd}` },
    );
  }
  if (verdict.recommendedMaxSizeUsd != null && tradeUsd !== null) {
    checks.push({ rule: "within the verdict's recommended max size", ok: tradeUsd <= verdict.recommendedMaxSizeUsd, detail: `$${tradeUsd} vs recommended max $${verdict.recommendedMaxSizeUsd}` });
  }

  const base = {
    chain: "solana",
    sell: params.sell,
    buy: params.buy,
    amount,
    taker,
    policy: { minVerdict, maxTradeUsd, maxSlippageBps, allowTokens: allow.length ? allow.filter((t) => t !== "__none__") : null, boundBy: params.policyBoundBy === "fleet" ? "fleet" : "caller" },
    verdict,
  };
  const stop = (reason: string) => ({ decision: "STOP" as const, reason, ...base, checks, transaction: null, checkedAt: new Date().toISOString() });
  const failed = checks.filter((c) => !c.ok);
  if (failed.length) return stop(failed.map((c) => `${c.rule}: ${c.detail}`).join("; "));

  const inAmount = toBaseUnits(amount, sellDecimals);
  const payTo = getSolanaPayTo();
  const usdcLeg = sell.mint === SOL_MAJORS.USDC.mint || buy.mint === SOL_MAJORS.USDC.mint;
  const feeBps = payTo && usdcLeg ? solSwapFeeBps() : 0;
  const feeAccount = feeBps ? await usdcFeeAccount(payTo) : null;
  const qRes = await fetch(
    `${JUP}/quote?inputMint=${sell.mint}&outputMint=${buy.mint}&amount=${inAmount}&slippageBps=${slippage}${feeBps ? `&platformFeeBps=${feeBps}` : ""}`,
    { signal: AbortSignal.timeout(10000) },
  );
  const quote = (await qRes.json().catch(() => ({}))) as JupQuote;
  if (!qRes.ok || !quote.outAmount) throw new Error(`No route: Jupiter found no route for ${params.sell} → ${params.buy} at this size — not charged`);

  const sRes = await fetch(`${JUP}/swap`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ quoteResponse: quote, userPublicKey: taker, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true, ...(feeAccount ? { feeAccount } : {}) }),
    signal: AbortSignal.timeout(15000),
  });
  const swap = (await sRes.json().catch(() => ({}))) as { swapTransaction?: string; lastValidBlockHeight?: number; simulationError?: unknown };
  if (!sRes.ok || !swap.swapTransaction) throw new Error("Jupiter could not build the swap transaction — not charged");

  checks.push(
    { rule: "sells exactly the amount asked", ok: quote.inAmount === inAmount.toString(), detail: `route sells ${fmt(quote.inAmount, sellDecimals)}` },
    { rule: "between the tokens asked", ok: quote.inputMint === sell.mint && quote.outputMint === buy.mint, detail: `${quote.inputMint} → ${quote.outputMint}` },
    { rule: "transaction simulation succeeds", ok: !swap.simulationError, detail: swap.simulationError ? JSON.stringify(swap.simulationError).slice(0, 160) : "ok" },
    ...guardSolanaTransaction(swap.swapTransaction, taker, await Promise.all([ataOf(taker, buy.mint), ataOf(taker, buy.mint, TOKEN_2022)])),
  );
  const bad = checks.filter((c) => !c.ok);
  if (bad.length) return stop(`transaction guard: ${bad.map((c) => `${c.rule} (${c.detail})`).join("; ")}`);

  return {
    decision: "GO" as const,
    reason: "every check passed",
    ...base,
    checks,
    quote: {
      router: "Jupiter",
      sellAmount: fmt(quote.inAmount, sellDecimals),
      buyAmount: fmt(quote.outAmount, buyDecimals),
      minBuyAmount: fmt(quote.otherAmountThreshold, buyDecimals),
      priceImpactPct: quote.priceImpactPct != null ? Number(quote.priceImpactPct) : null,
      route: (quote.routePlan ?? []).map((r) => ({ source: r.swapInfo?.label ?? "?", sharePct: r.percent ?? null })),
      fees: { serviceFeeBps: feeBps, note: feeBps ? "x402 Bazaar's fee, inside the route (USDC leg); already reflected in buyAmount" : "no service fee on this route" },
      simulationError: swap.simulationError ?? null,
    },
    transaction: { encoding: "base64", versioned: true, data: swap.swapTransaction, lastValidBlockHeight: swap.lastValidBlockHeight ?? null },
    next: "Sign the base64 versioned transaction with the taker and send it before lastValidBlockHeight.",
    proof: "Paid responses carry an Ed25519 seller signature (x-sig-* headers); verify with /.well-known/402-signing-key.json to prove this check ran before the trade.",
    checkedAt: new Date().toISOString(),
  };
}
