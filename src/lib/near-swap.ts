/**
 * NEAR swap — a live NEAR Intents swap an agent can execute: a binding 1Click
 * quote with a deposit address. The agent sends `amountIn` of the origin asset
 * to that address on the origin chain before the deadline; 1Click delivers the
 * destination asset to `recipient`, or refunds to `refundTo`. Funds never pass
 * through us — the deposit address belongs to 1Click.
 *
 * Distribution fee: when NEAR_INTENTS_FEE_RECIPIENT and NEAR_INTENTS_FEE_BPS
 * are set, the quote carries 1Click `appFees` — a share of each swap, credited
 * to that account inside NEAR Intents. Off when unset.
 *
 * Buying a NEAR token: the destination is run through near-token-safety first,
 * and a STOP token is refused (not charged) unless force=1.
 *
 * near-swap-status reads the progress of a swap by its deposit address.
 */

import "server-only";
import { intentsTokens, parseUnits, formatUnits } from "./near-rpc";
import { NO_MAKER, NO_MAKER_MESSAGE, resolveAsset } from "./near-swap-quote";
import { nearTokenSafety } from "./near-token-safety";

const ONECLICK = "https://1click.chaindefuser.com";
const DEADLINE_MS = 60 * 60_000;

/** The distribution fee, or null when off. Capped at 1% so a typo cannot overcharge. */
export function swapFee(): { recipient: string; bps: number } | null {
  const recipient = (process.env.NEAR_INTENTS_FEE_RECIPIENT || "").trim().toLowerCase();
  const bps = Number(process.env.NEAR_INTENTS_FEE_BPS || 0);
  if (!recipient || !Number.isInteger(bps) || bps <= 0) return null;
  // A NEAR account: 64-hex implicit or a named account. A typo here would send every fee to a stranger or fail every quote.
  if (!/^([0-9a-f]{64}|(?=.{2,64}$)[a-z0-9]+([_-][a-z0-9]+)*(\.[a-z0-9]+([_-][a-z0-9]+)*)*)$/.test(recipient)) {
    console.error("[near-swap] NEAR_INTENTS_FEE_RECIPIENT is not a NEAR account — fee disabled");
    return null;
  }
  return { recipient, bps: Math.min(bps, 100) };
}

function headers(): Record<string, string> {
  const h: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
  if (process.env.NEAR_INTENTS_JWT) h.authorization = `Bearer ${process.env.NEAR_INTENTS_JWT}`;
  return h;
}

async function oneClick<T>(path: string, init?: RequestInit): Promise<{ status: number; body: T & { message?: string } }> {
  let res: Response;
  try {
    res = await fetch(`${ONECLICK}${path}`, { ...init, headers: headers(), signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new Error("NEAR Intents unreachable — not charged, retry shortly");
  }
  const text = await res.text();
  let body = {} as T & { message?: string };
  try {
    body = JSON.parse(text);
  } catch {
    body = { message: text.slice(0, 200) } as T & { message?: string };
  }
  if (res.status >= 500) throw new Error(`NEAR Intents unavailable (${res.status}) — not charged, retry shortly`);
  return { status: res.status, body };
}

const ADDRESS_RE = /^[A-Za-z0-9._:\-]{2,128}$/;

export async function nearSwap(params: Record<string, string>) {
  const recipient = (params.recipient || "").trim();
  const refundTo = (params.refundTo || params.refund_to || "").trim();
  if (!ADDRESS_RE.test(recipient)) throw new Error("recipient is required: the address on the destination chain that receives the output");
  if (!ADDRESS_RE.test(refundTo)) throw new Error("refundTo is required: your address on the origin chain, refunded if the swap cannot complete");
  // INTENTS: the agent already holds funds inside NEAR Intents and moves them to the deposit
  // account there; refunds go back inside Intents too. Default: a deposit on the origin chain.
  const via = (params.depositType || "").toUpperCase() === "INTENTS" ? "INTENTS" : "ORIGIN_CHAIN";
  const slippage = params.slippage ? Number(params.slippage) : 100;
  if (!Number.isInteger(slippage) || slippage < 1 || slippage > 1000) throw new Error("slippage is in basis points: 1–1000 (default 100 = 1%)");

  const tokens = await intentsTokens();
  if (!tokens) throw new Error("NEAR Intents token list unavailable — not charged, retry shortly");
  const from = resolveAsset(tokens, params.from);
  const to = resolveAsset(tokens, params.to);
  if ("error" in from) throw new Error(`from: ${from.error === "missing" ? "required (e.g. USDC, NEAR, USDC@base)" : from.error}`);
  if ("error" in to) throw new Error(`to: ${to.error === "missing" ? "required (e.g. NEAR, usdt.tether-token.near)" : to.error}`);
  if (from.assetId === to.assetId) throw new Error("from and to are the same asset");
  const amount = parseUnits(params.amount || "", from.decimals);
  if (!amount) throw new Error(`amount must be a positive number of ${from.symbol} with at most ${from.decimals} decimals, e.g. 100`);

  // Buying a NEAR token: check who controls it before handing out a deposit address.
  let safety: { verdict: string; reasons: string[] } | null = null;
  if (to.blockchain === "near" && to.contractAddress && to.contractAddress !== "wrap.near") {
    const s = await nearTokenSafety({ token: to.contractAddress });
    safety = { verdict: s.verdict, reasons: s.reasons };
    if (s.verdict === "STOP" && params.force !== "1") {
      throw new Error(`Refused: ${to.contractAddress} fails near-token-safety (STOP: ${s.reasons.join(" ")}) — not charged. Pass force=1 to quote anyway.`);
    }
  }

  const fee = swapFee();
  const deadline = new Date(Date.now() + DEADLINE_MS).toISOString();
  const { status, body } = await oneClick<{
    correlationId?: string;
    quote?: {
      depositAddress?: string;
      depositMemo?: string;
      amountIn: string;
      amountInFormatted: string;
      amountInUsd?: string;
      amountOut: string;
      amountOutFormatted: string;
      amountOutUsd?: string;
      minAmountOut: string;
      deadline?: string;
      timeWhenInactive?: string;
      timeEstimate?: number;
    };
  }>("/v0/quote", {
    method: "POST",
    body: JSON.stringify({
      dry: false,
      swapType: "EXACT_INPUT",
      slippageTolerance: slippage,
      originAsset: from.assetId,
      depositType: via,
      destinationAsset: to.assetId,
      amount,
      refundTo,
      refundType: via,
      recipient,
      recipientType: "DESTINATION_CHAIN",
      deadline,
      referral: "402comtr",
      quoteWaitingTimeMs: 3000,
      ...(fee ? { appFees: [{ recipient: fee.recipient, fee: fee.bps }] } : {}),
    }),
  });
  const q = body.quote;
  if (status >= 400 || !q?.depositAddress) {
    if (NO_MAKER.test(body.message || "")) throw new Error(NO_MAKER_MESSAGE);
    throw new Error(`No swap: ${body.message || `1Click answered ${status}`} — not charged`);
  }
  // The EVM, Solana and stock swaps decode what they hand out; this one hands out a deposit
  // address, so hold the quote to the request: exactly the amount asked in, and a minimum
  // out inside the slippage asked (1 base unit of rounding slack).
  const big = (v: unknown) => {
    try {
      return BigInt(String(v));
    } catch {
      return null;
    }
  };
  const qIn = big(q.amountIn), qOut = big(q.amountOut), qMin = big(q.minAmountOut);
  if (qIn === null || qIn !== BigInt(amount)) throw new Error(`Refused: the NEAR Intents quote takes ${q.amountIn} base units, not the ${amount} asked — not charged`);
  if (qOut === null || qMin === null || qMin <= 0n || qMin * 10000n + 10000n < qOut * BigInt(10000 - slippage))
    throw new Error("Refused: the NEAR Intents quote's minimum out is outside the slippage asked — not charged");

  const num = (v: unknown) => (v === undefined || v === null || v === "" ? null : Number(v));
  // Book it for /stats — except the daily discovery probe, which quotes to intents.near and never deposits.
  if (!(recipient === "intents.near" && refundTo === "intents.near")) {
    await import("./near-swap-ledger")
      .then((m) => m.recordSwapQuote({ t: new Date().toISOString(), dep: q.depositAddress!, memo: q.depositMemo ?? null, from: from.symbol, to: to.symbol, usd: num(q.amountInUsd) }))
      .catch(() => {});
  }
  return {
    chain: "near-intents" as const,
    checkedAt: new Date().toISOString(),
    from: { assetId: from.assetId, symbol: from.symbol, chain: from.blockchain, contract: from.contractAddress ?? null, decimals: from.decimals },
    to: { assetId: to.assetId, symbol: to.symbol, chain: to.blockchain, contract: to.contractAddress ?? null, decimals: to.decimals },
    deposit: {
      address: q.depositAddress,
      memo: q.depositMemo ?? null,
      chain: via === "INTENTS" ? "near-intents (inside)" : from.blockchain,
      asset: from.symbol,
      amount: q.amountInFormatted,
      amountBaseUnits: q.amountIn,
      sendBefore: q.deadline ?? deadline,
    },
    amountInUsd: num(q.amountInUsd),
    amountOut: q.amountOutFormatted,
    amountOutUsd: num(q.amountOutUsd),
    minAmountOut: formatUnits(String(q.minAmountOut), to.decimals),
    recipient,
    refundTo,
    timeEstimateSec: num(q.timeEstimate),
    correlationId: body.correlationId ?? null,
    distributionFeeBps: fee?.bps ?? 0,
    tokenSafety: safety,
    next: [
      `Send exactly ${q.amountInFormatted} ${from.symbol} on ${from.blockchain} to ${q.depositAddress}${q.depositMemo ? ` with memo ${q.depositMemo}` : ""} before ${q.deadline ?? deadline}.`,
      `Track it: GET /api/x402/near-swap-status?depositAddress=${q.depositAddress}`,
      "If the deposit is late, short, or the price moves beyond slippage, 1Click refunds to refundTo.",
      ...(via === "ORIGIN_CHAIN" && from.blockchain === "near" && /^[0-9a-f]{64}$/.test(q.depositAddress)
        ? ["The deposit address is a fresh implicit account. If a wallet refuses with \"account does not exist\", send it 0.01 NEAR first to create it, then the token."]
        : []),
    ],
  };
}

export async function nearSwapStatus(params: Record<string, string>) {
  const depositAddress = (params.depositAddress || params.deposit_address || "").trim();
  if (!ADDRESS_RE.test(depositAddress)) throw new Error("depositAddress is required: the address near-swap returned");
  const memo = (params.depositMemo || "").trim();
  const qs = `depositAddress=${encodeURIComponent(depositAddress)}${memo ? `&depositMemo=${encodeURIComponent(memo)}` : ""}`;
  const { status, body } = await oneClick<{
    status?: string;
    updatedAt?: string;
    swapDetails?: {
      amountInFormatted?: string;
      amountOutFormatted?: string;
      amountOutUsd?: string;
      refundedAmountFormatted?: string;
      refundReason?: string;
      originChainTxHashes?: { hash: string; explorerUrl?: string }[];
      destinationChainTxHashes?: { hash: string; explorerUrl?: string }[];
    };
  }>(`/v0/status?${qs}`);
  if (status === 404) {
    return {
      chain: "near-intents" as const,
      depositAddress,
      status: "NOT_FOUND",
      meaning: "1Click knows no swap with this deposit address — check it; a quote just made can take a moment to appear.",
      done: false,
    };
  }
  if (status >= 400 || !body.status) throw new Error(`Status unavailable: ${body.message || status} — not charged`);
  const d = body.swapDetails ?? {};
  const meaning: Record<string, string> = {
    PENDING_DEPOSIT: "Waiting for your deposit.",
    KNOWN_DEPOSIT_TX: "Deposit seen on the origin chain, waiting for confirmations.",
    INCOMPLETE_DEPOSIT: "Deposit is less than required; top it up before the deadline or it is refunded.",
    PROCESSING: "Deposit received; the swap is executing.",
    SUCCESS: "Done: the output was delivered to the recipient.",
    REFUNDED: "Refunded to refundTo.",
    FAILED: "Failed; see refund details.",
  };
  return {
    chain: "near-intents" as const,
    depositAddress,
    status: body.status,
    meaning: meaning[body.status] ?? null,
    done: ["SUCCESS", "REFUNDED", "FAILED"].includes(body.status),
    updatedAt: body.updatedAt ?? null,
    amountIn: d.amountInFormatted ?? null,
    amountOut: d.amountOutFormatted ?? null,
    amountOutUsd: d.amountOutUsd ? Number(d.amountOutUsd) : null,
    refunded: d.refundedAmountFormatted ?? null,
    refundReason: d.refundReason ?? null,
    originTxs: (d.originChainTxHashes ?? []).map((t) => t.explorerUrl || t.hash),
    destinationTxs: (d.destinationChainTxHashes ?? []).map((t) => t.explorerUrl || t.hash),
  };
}
