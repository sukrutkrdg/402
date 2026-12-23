/**
 * sol-safe-swap — check, then swap, on Solana.
 *
 * Same contract as safe-swap on Base: verdict on the token bought
 * (sol-token-verdict; SOL, USDC and USDT are taken as SAFE), the caller's
 * policy, then a Jupiter route and an unsigned versioned transaction for the
 * taker — after a guard over the transaction itself: the taker pays the fee,
 * every top-level instruction is Jupiter or a Solana system program, no
 * top-level System / Token instruction moves, approves or re-assigns anything
 * beyond wrapping and unwrapping the taker's own SOL, the Jupiter route pays
 * into the taker's own account, and it sells exactly the amount asked, between
 * the mints asked, at the quoted out and slippage.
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

/** Decimal string → base units. More decimal places than the mint has is refused, never truncated. */
export function toBaseUnits(amount: string, decimals: number, token = "this token"): bigint {
  const [i, raw = ""] = amount.split(".");
  const f = raw.replace(/0+$/, "");
  if (f.length > decimals) throw new Error(`amount must be at most ${decimals} decimal places for ${token} (got ${amount})`);
  const frac = (f + "0".repeat(decimals)).slice(0, decimals);
  return BigInt(i || "0") * 10n ** BigInt(decimals) + BigInt(frac || "0");
}

const fmt = (raw: string, d: number) => {
  const v = BigInt(raw);
  const s = v.toString().padStart(d + 1, "0");
  const out = `${s.slice(0, -d) || "0"}.${s.slice(-d)}`.replace(/\.?0+$/, "");
  return d === 0 ? v.toString() : out;
};

const JUP_V6 = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const SYSTEM = "11111111111111111111111111111111";
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";
/** Most priority fee (lamports) a swap may carry: 0.005 SOL. Jupiter is asked for at most 0.002. */
export const MAX_PRIORITY_LAMPORTS = 5_000_000n;
export const ASK_PRIORITY_LAMPORTS = 2_000_000;
/** Solana's ceiling on compute units per transaction, used when no limit is set. */
const MAX_COMPUTE_UNITS = 1_400_000n;

/**
 * The Jupiter v6 instructions an ExactIn /swap builds, by Anchor discriminator,
 * with the index of the account the output is paid into and of the platform
 * fee account. `route` also has an optional override destination (index 4,
 * "none" = the Jupiter program id) which, when set, is where the output goes.
 * Token-ledger, exact-out and any newer variant are refused: we never ask for them.
 */
const JUP_ROUTES: Record<string, { name: string; destination: number; override?: number; feeAccount: number }> = {
  e517cb977ae3ad2a: { name: "route", destination: 3, override: 4, feeAccount: 6 },
  c1209b3341d69c81: { name: "sharedAccountsRoute", destination: 6, feeAccount: 9 },
};

const SPL_IX: Record<number, string> = {
  0: "InitializeMint", 1: "InitializeAccount", 3: "Transfer", 4: "Approve", 5: "Revoke", 6: "SetAuthority", 7: "MintTo", 8: "Burn",
  9: "CloseAccount", 10: "FreezeAccount", 11: "ThawAccount", 12: "TransferChecked", 13: "ApproveChecked", 14: "MintToChecked",
  15: "BurnChecked", 17: "SyncNative",
};

/** What the transaction must agree with: the quote it was built from and our fee. */
export interface SolSwapExpect {
  inAmount: string;
  outAmount: string;
  slippageBps: number;
  platformFeeBps: number;
  feeAccount: string | null;
}

export interface SolGuardOptions {
  /** Accounts the output may be paid into: the taker's ATA(s) for the mint bought (and the taker for SOL). */
  payoutAccounts?: string[];
  /** The taker's wSOL associated token account — the only place a top-level SOL transfer may go. */
  wsolAta?: string;
  expect?: SolSwapExpect;
}

const hex = (b: Uint8Array, from = 0, to = b.length) => Buffer.from(b.subarray(from, to)).toString("hex");
const u64le = (b: Uint8Array, at: number) => Buffer.from(b.subarray(at, at + 8)).readBigUInt64LE(0);

type RawIx = { programAddressIndex: number; accountIndices?: readonly number[]; data?: Uint8Array };

/**
 * Decode an unsigned versioned transaction and check it, instruction by
 * instruction: who pays, which programs run, what each top-level System /
 * Token / ATA instruction does, and where the Jupiter route pays its output.
 * Anything we cannot read with certainty (an account behind a lookup table, an
 * unknown instruction) is refused.
 */
export function guardSolanaTransaction(b64: string, taker: string, opts: SolGuardOptions = {}): Check[] {
  const bytes = getBase64Encoder().encode(b64);
  const tx = getTransactionDecoder().decode(bytes);
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  const keys = msg.staticAccounts.map(String);
  const ixs = "instructions" in msg ? (msg as unknown as { instructions: RawIx[] }).instructions : null;
  if (!ixs) return [{ rule: "a legacy or v0 transaction", ok: false, detail: "unsupported transaction format" }];
  const programs = ixs.map((ix) => keys[ix.programAddressIndex] ?? "(lookup)");
  const foreign = programs.filter((p) => !SOL_SWAP_PROGRAMS.has(p));

  // A static account at a position of an instruction, or null (missing / from a lookup table).
  const acct = (ix: RawIx, pos: number): string | null => {
    const i = ix.accountIndices?.[pos];
    return i !== undefined && i < keys.length ? keys[i] : null;
  };

  const refused: string[] = [];
  let cuLimit: bigint | null = null;
  let cuPrice = 0n; // micro-lamports per compute unit
  const routes: { ix: RawIx; spec: (typeof JUP_ROUTES)[string] }[] = [];
  ixs.forEach((ix, n) => {
    const program = programs[n];
    const data = ix.data ?? new Uint8Array();
    const where = `instruction ${n + 1}`;
    if (program === COMPUTE_BUDGET) {
      const tag = data.length ? data[0] : -1;
      if (tag === 2 && data.length >= 5) cuLimit = BigInt(Buffer.from(data.subarray(1, 5)).readUInt32LE(0));
      else if (tag === 3 && data.length >= 9) cuPrice = u64le(data, 1);
      else if (tag !== 1 && tag !== 4) refused.push(`${where}: compute-budget instruction ${tag}`);
      return;
    }
    if (program === SYSTEM) {
      // Only wrapping SOL: Transfer (tag 2) from the taker into the taker's own wSOL account.
      const tag = data.length >= 4 ? Buffer.from(data.subarray(0, 4)).readUInt32LE(0) : -1;
      if (tag !== 2) return void refused.push(`${where}: System instruction ${tag} (only a SOL transfer into your own wSOL account is allowed)`);
      const from = acct(ix, 0), to = acct(ix, 1);
      if (from !== taker || !opts.wsolAta || to !== opts.wsolAta) refused.push(`${where}: System Transfer ${from ?? "?"} → ${to ?? "?"} is not into your own wSOL account`);
      return;
    }
    if (program === TOKEN_PROGRAM || program === TOKEN_2022) {
      const tag = data.length ? data[0] : -1;
      if (tag === 17) return; // SyncNative
      if (tag === 9) {
        // CloseAccount: [account, destination, owner] — the rent goes back to the taker, closed by the taker.
        const dest = acct(ix, 1), owner = acct(ix, 2);
        if (dest !== taker || owner !== taker) refused.push(`${where}: CloseAccount pays ${dest ?? "?"} (owner ${owner ?? "?"}), not you`);
        return;
      }
      return void refused.push(`${where}: token ${SPL_IX[tag] ?? `instruction ${tag}`} at the top level`);
    }
    if (program === ATA_PROGRAM) {
      // Create (empty / 0) or CreateIdempotent (1): [payer, ata, owner, mint, system, token program].
      const tag = data.length ? data[0] : 0;
      if (tag !== 0 && tag !== 1) return void refused.push(`${where}: associated-token instruction ${tag}`);
      const payer = acct(ix, 0), owner = acct(ix, 2);
      if (owner !== taker || payer !== taker) refused.push(`${where}: creates a token account for ${owner ?? "?"} (payer ${payer ?? "?"}), not you`);
      return;
    }
    if (program === JUP_V6) {
      const spec = data.length >= 8 ? JUP_ROUTES[hex(data, 0, 8)] : undefined;
      if (!spec) return void refused.push(`${where}: Jupiter instruction ${data.length >= 8 ? hex(data, 0, 8) : "(no data)"} is not an ExactIn route`);
      routes.push({ ix, spec });
    }
    // Any other program is reported by the program allowlist check.
  });

  const checks: Check[] = [
    { rule: "you pay the fee", ok: keys[0] === taker, detail: `fee payer ${keys[0]}` },
    { rule: "only Jupiter and system programs", ok: foreign.length === 0, detail: foreign.length ? `unexpected: ${[...new Set(foreign)].join(", ")}` : `${new Set(programs).size} programs, all known` },
    { rule: "no transfers, approvals or authority changes outside the route", ok: refused.length === 0, detail: refused.length ? refused.join("; ") : "only compute budget, wrap/unwrap and account setup" },
    (() => {
      const lamports = (cuPrice * (cuLimit ?? MAX_COMPUTE_UNITS) + 999_999n) / 1_000_000n;
      const sol = (Number(lamports) / 1e9).toFixed(6);
      return { rule: "priority fee at most 0.005 SOL", ok: lamports <= MAX_PRIORITY_LAMPORTS, detail: lamports <= MAX_PRIORITY_LAMPORTS ? `${sol} SOL` : `${sol} SOL priority fee — refused` };
    })(),
    { rule: "calls Jupiter once", ok: routes.length === 1, detail: routes.length === 1 ? `Jupiter v6 ${routes[0].spec.name}` : `${routes.length} Jupiter route instructions` },
  ];

  if (opts.payoutAccounts) {
    let ok = false;
    let detail = "no Jupiter route to check";
    if (routes.length === 1) {
      const { ix, spec } = routes[0];
      // An override account that exists but sits behind a lookup table cannot be read: refuse it,
      // never fall back to the (taker-owned) destination slot — on-chain the override is what gets paid.
      const overrideHidden = spec.override !== undefined && ix.accountIndices?.[spec.override] !== undefined && acct(ix, spec.override) === null;
      const override = spec.override !== undefined ? acct(ix, spec.override) : null;
      const dest = overrideHidden ? null : override && override !== JUP_V6 ? override : acct(ix, spec.destination);
      ok = dest !== null && opts.payoutAccounts.includes(dest);
      detail = dest === null ? "the route's destination account cannot be read (lookup table) — refused" : ok ? `the route pays into your own account ${dest}` : `the route pays into ${dest}, not your account for the token bought`;
    }
    checks.push({ rule: "output lands in your own token account", ok, detail });
  }

  if (opts.expect && routes.length === 1) {
    const e = opts.expect;
    const { ix, spec } = routes[0];
    const data = ix.data ?? new Uint8Array();
    // Both route layouts end with: in_amount u64, quoted_out_amount u64, slippage_bps u16, platform_fee_bps u8.
    if (data.length < 8 + 19) {
      checks.push({ rule: "route matches the quote", ok: false, detail: "route instruction too short to read" });
    } else {
      const t = data.length - 19;
      const inAmt = u64le(data, t), outAmt = u64le(data, t + 8);
      const slip = Buffer.from(data.subarray(t + 16, t + 18)).readUInt16LE(0), fee = data[t + 18];
      const okIn = inAmt.toString() === e.inAmount, okOut = outAmt.toString() === e.outAmount, okSlip = slip <= e.slippageBps, okFee = fee === e.platformFeeBps;
      checks.push({
        rule: "route matches the quote",
        ok: okIn && okOut && okSlip && okFee,
        detail: `in ${inAmt}${okIn ? "" : ` ≠ ${e.inAmount}`}, quoted out ${outAmt}${okOut ? "" : ` ≠ ${e.outAmount}`}, slippage ${slip} bps${okSlip ? "" : ` > ${e.slippageBps}`}, platform fee ${fee} bps${okFee ? "" : ` ≠ ${e.platformFeeBps}`}`,
      });
      if (e.platformFeeBps > 0) {
        const fa = acct(ix, spec.feeAccount);
        checks.push({ rule: "platform fee goes to x402 Bazaar", ok: fa !== null && fa === e.feeAccount, detail: `fee account ${fa ?? "(unreadable)"}` });
      }
    }
  }
  return checks;
}

/** The quote's minimum out must be the quote's out less the slippage asked (1 base unit of rounding), and above zero. */
export function thresholdCheck(quote: Pick<JupQuote, "outAmount" | "otherAmountThreshold">, slippageBps: number): Check {
  const rule = `minimum out honours ${slippageBps} bps slippage`;
  let out: bigint, thr: bigint;
  try {
    out = BigInt(quote.outAmount);
    thr = BigInt(quote.otherAmountThreshold);
  } catch {
    return { rule, ok: false, detail: `unreadable threshold ${quote.otherAmountThreshold}` };
  }
  const floor = (out * BigInt(10000 - slippageBps)) / 10000n;
  const ok = thr > 0n && thr + 1n >= floor && thr <= out;
  return { rule, ok, detail: `minimum ${thr} vs expected ≥ ${floor} of ${out}` };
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
  const inAmount = toBaseUnits(amount, sellDecimals, sell.key ?? sell.mint);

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
  // A STOP caused by data we could not read is our gap, not an answer about the
  // swap, so it is not billed: the gateway refunds outputs marked refundable
  // (same rule as the Base safe-swap).
  const stop = (reason: string, ourGap = false) => ({
    decision: "STOP" as const,
    reason,
    ...base,
    checks,
    transaction: null,
    checkedAt: new Date().toISOString(),
    ...(ourGap ? { charged: false, receipt: { refundable: true } } : {}),
  });
  const failed = checks.filter((c) => !c.ok);
  if (failed.length) {
    // The mint could not be read (verdict UNKNOWN), or the only failure is a
    // size limit we could not price (not selling a stablecoin).
    const sizeUnpriced = tradeUsd === null && failed.every((c) => c.rule.startsWith("trade at most") || c.rule === "within the verdict's recommended max size");
    return stop(failed.map((c) => `${c.rule}: ${c.detail}`).join("; "), verdict.verdict === "UNKNOWN" || sizeUnpriced);
  }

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
    body: JSON.stringify({ quoteResponse: quote, userPublicKey: taker, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true, prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: ASK_PRIORITY_LAMPORTS, priorityLevel: "high" } }, ...(feeAccount ? { feeAccount } : {}) }),
    signal: AbortSignal.timeout(15000),
  });
  const swap = (await sRes.json().catch(() => ({}))) as { swapTransaction?: string; lastValidBlockHeight?: number; simulationError?: unknown };
  if (!sRes.ok || !swap.swapTransaction) throw new Error("Jupiter could not build the swap transaction — not charged");

  const [buyAta, buyAta2022, wsolAta] = await Promise.all([ataOf(taker, buy.mint), ataOf(taker, buy.mint, TOKEN_2022), ataOf(taker, SOL_MAJORS.SOL.mint)]);
  // Native SOL out is paid into the taker's wSOL account, then unwrapped to the taker.
  const payoutAccounts = buy.mint === SOL_MAJORS.SOL.mint ? [buyAta, taker] : [buyAta, buyAta2022];
  let guard: Check[];
  try {
    guard = guardSolanaTransaction(swap.swapTransaction, taker, {
      payoutAccounts,
      wsolAta,
      expect: { inAmount: inAmount.toString(), outAmount: quote.outAmount, slippageBps: slippage, platformFeeBps: feeBps, feeAccount },
    });
  } catch (e) {
    guard = [{ rule: "transaction decodes", ok: false, detail: e instanceof Error ? e.message.slice(0, 160) : "undecodable" }];
  }
  checks.push(
    { rule: "sells exactly the amount asked", ok: quote.inAmount === inAmount.toString(), detail: `route sells ${fmt(quote.inAmount, sellDecimals)}` },
    { rule: "between the tokens asked", ok: quote.inputMint === sell.mint && quote.outputMint === buy.mint, detail: `${quote.inputMint} → ${quote.outputMint}` },
    thresholdCheck(quote, slippage),
    { rule: "transaction simulation succeeds", ok: !swap.simulationError, detail: swap.simulationError ? JSON.stringify(swap.simulationError).slice(0, 160) : "ok" },
    ...guard,
  );
  const bad = checks.filter((c) => !c.ok);
  // Jupiter's transaction could not even be decoded: its fault, not an answer about the swap.
  const undecodable = bad.length > 0 && bad.every((c) => c.rule === "transaction decodes");
  if (bad.length) return stop(`transaction guard: ${bad.map((c) => `${c.rule} (${c.detail})`).join("; ")}`, undecodable);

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
