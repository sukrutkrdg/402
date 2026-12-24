/**
 * sol-stablecoin-accept-check — should I accept this stablecoin payment on Solana?
 *
 * The Solana twin of stablecoin-accept-check (Base). Before treating a payment as received:
 *   1. genuine — is the mint the issuer's real mint (USDC, USDT, PYUSD, USDG, EURC), or a
 *      lookalike that only borrows the name;
 *   2. frozen — has the issuer frozen the payer's token account for this mint (every one of these
 *      mints has a freeze authority; PYUSD and USDG also carry a permanent delegate: the issuer can
 *      move funds out of any account);
 *   3. sanctioned — is the payer on the OFAC list (Solana addresses);
 *   4. peg — is the coin still worth its peg (deepest Solana pool; EURC against the euro);
 *   5. landed — with tx=, did the transfer succeed, from this payer to this receiver, for this
 *      amount, and is it finalized.
 * ACCEPT / REVIEW / REJECT with the reason for each check. Read-only.
 * A compliance aid, not legal advice: it covers OFAC's address list only.
 */

import "server-only";
import { solanaRpc } from "./solana/rpc";
import { stablecoinPeg } from "./stablecoin-peg";
import { acceptDecision } from "./stablecoin-accept-check";

type Status = "pass" | "fail" | "warn" | "unknown";
interface Check { check: string; status: Status; detail: string }

/** Issuer mints, read on-chain 2026-12-24: all 6 decimals, all with a freeze authority. */
export const SOL_STABLES: Array<{ symbol: string; mint: string; peg: "USD" | "EUR"; token2022: boolean; permanentDelegate: boolean }> = [
  { symbol: "USDC", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", peg: "USD", token2022: false, permanentDelegate: false },
  { symbol: "USDT", mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", peg: "USD", token2022: false, permanentDelegate: false },
  { symbol: "PYUSD", mint: "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", peg: "USD", token2022: true, permanentDelegate: true },
  { symbol: "USDG", mint: "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH", peg: "USD", token2022: true, permanentDelegate: true },
  { symbol: "EURC", mint: "HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr", peg: "EUR", token2022: false, permanentDelegate: false },
];
const STABLE_LIKE = /^(w|a|c|s)?(usd[a-z0-9.]*|eur[a-z0-9.]*|pyusd|dai|tether)$/i;
const isB58 = (s: string, min = 32, max = 44) => new RegExp(`^[1-9A-HJ-NP-Za-km-z]{${min},${max}}$`).test(s);

const OFAC_SOL = "https://raw.githubusercontent.com/0xB10C/ofac-sanctioned-digital-currency-addresses/lists/sanctioned_addresses_SOL.txt";
let ofacCache: { set: Set<string>; at: number } | null = null;

/** OFAC's Solana addresses (a short list: a handful of entries). Case-sensitive base58. */
async function ofacSol(): Promise<{ set: Set<string>; stale: boolean } | null> {
  if (ofacCache && Date.now() - ofacCache.at < 6 * 3600_000) return { set: ofacCache.set, stale: false };
  try {
    const r = await fetch(OFAC_SOL, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(String(r.status));
    const set = new Set((await r.text()).split("\n").map((l) => l.trim()).filter((l) => isB58(l)));
    if (set.size < 1) throw new Error("empty list");
    ofacCache = { set, at: Date.now() };
    return { set, stale: false };
  } catch {
    return ofacCache ? { set: ofacCache.set, stale: true } : null;
  }
}

interface TokenBal { mint: string; owner?: string; uiTokenAmount?: { uiAmount?: number | null; uiAmountString?: string } }

/** Pure: how much of `mint` moved from `from` and into `to` in one transaction. Exported for tests. */
export function transferredOf(pre: TokenBal[], post: TokenBal[], mint: string, from: string, to: string | null): { sent: number; received: number | null } {
  const amt = (b: TokenBal | undefined) => (b ? Number(b.uiTokenAmount?.uiAmountString ?? b.uiTokenAmount?.uiAmount ?? 0) : 0);
  const sum = (list: TokenBal[], owner: string) => list.filter((b) => b.mint === mint && b.owner === owner).reduce((s, b) => s + amt(b), 0);
  const sent = sum(pre, from) - sum(post, from);
  const received = to ? sum(post, to) - sum(pre, to) : null;
  return { sent: Math.round(sent * 1e6) / 1e6, received: received === null ? null : Math.round(received * 1e6) / 1e6 };
}

export async function solStablecoinAcceptCheck(params: Record<string, string>) {
  const tokenIn = (params.token || "USDC").trim();
  const from = (params.from || params.payer || "").trim();
  const to = (params.to || params.receiver || "").trim() || null;
  const tx = (params.tx || params.signature || "").trim();
  if (!isB58(from)) throw new Error("from= is the payer's Solana address — not charged");
  if (to && !isB58(to)) throw new Error("to= must be a Solana address (your receiving wallet) — not charged");
  if (tx && !isB58(tx, 64, 90)) throw new Error("tx= must be a Solana transaction signature — not charged");
  const amount = params.amount ? Number(params.amount) : null;
  if (amount !== null && !(amount > 0)) throw new Error("amount= is the expected amount in token units, e.g. 2500 — not charged");

  const stable = SOL_STABLES.find((s) => s.mint === tokenIn || s.symbol.toLowerCase() === tokenIn.toLowerCase()) ?? null;
  if (!stable && !isB58(tokenIn)) throw new Error(`Unknown stablecoin ${tokenIn}. Covered: ${SOL_STABLES.map((s) => s.symbol).join(", ")}, or pass the mint — not charged`);
  const mint = stable ? stable.mint : tokenIn;
  const checks: Check[] = [];

  // 1. Genuine mint
  if (stable) {
    checks.push({ check: "genuine", status: "pass", detail: `${stable.symbol} at the issuer's Solana mint ${stable.mint}.` });
  } else {
    // A lookalike usually names itself after the coin; read the Token-2022 metadata name if any.
    const info = await solanaRpc<{ value: { data?: { parsed?: { info?: { extensions?: { extension: string; state?: { symbol?: string } }[] } } } } | null }>(
      "getAccountInfo", [mint, { encoding: "jsonParsed" }],
    ).catch(() => null);
    const sym = info?.value?.data?.parsed?.info?.extensions?.find((e) => e.extension === "tokenMetadata")?.state?.symbol ?? null;
    checks.push(
      sym && STABLE_LIKE.test(sym.trim())
        ? { check: "genuine", status: "fail", detail: `This mint calls itself "${sym}" but is not the issuer's ${sym} on Solana: a lookalike, worth nothing as payment.` }
        : { check: "genuine", status: "warn", detail: `Not a stablecoin mint we recognise on Solana (symbol: ${sym ?? "unreadable"}). Check what you are being paid in.` },
    );
  }

  // 2. Issuer freeze on the payer's token account(s)
  if (stable) {
    const accts = await solanaRpc<{ value: { account: { data: { parsed?: { info?: { state?: string } } } } }[] }>(
      "getTokenAccountsByOwner", [from, { mint }, { encoding: "jsonParsed" }],
    ).catch(() => null);
    if (!accts) checks.push({ check: "issuer_freeze", status: "unknown", detail: "Could not read the payer's token accounts right now." });
    else if (accts.value.some((a) => a.account.data.parsed?.info?.state === "frozen")) {
      checks.push({ check: "issuer_freeze", status: "fail", detail: `${stable.symbol}'s issuer has frozen the payer's token account: those funds cannot move.` });
    } else {
      checks.push({
        check: "issuer_freeze",
        status: "pass",
        detail: `Payer's ${stable.symbol} account${accts.value.length === 1 ? " is" : "s are"} not frozen${accts.value.length ? "" : " (no account for this mint yet)"}.${stable.permanentDelegate ? ` Note: ${stable.symbol} has a permanent delegate, so its issuer can move funds out of any account.` : ""}`,
      });
    }
  }

  // 3. Sanctions (OFAC Solana addresses)
  const ofac = await ofacSol();
  const parties = [from, ...(to ? [to] : [])];
  checks.push(
    !ofac
      ? { check: "sanctions", status: "unknown", detail: "OFAC list unavailable right now." }
      : ofac.set.has(from)
        ? { check: "sanctions", status: "fail", detail: "Payer is on the OFAC sanctioned-address list. Do not accept." }
        : ofac.set.has(parties[1] ?? "")
          ? { check: "sanctions", status: "fail", detail: "Your receiving wallet is on the OFAC sanctioned-address list." }
          : { check: "sanctions", status: "pass", detail: `Payer${to ? " and receiver" : ""} not on OFAC's Solana address list${ofac.stale ? " (cached list)" : ""}.` },
  );

  // 4. Peg
  if (stable) {
    const peg = await stablecoinPeg({ symbol: stable.symbol, chain: "solana" }).catch(() => null);
    const row = peg?.rows[0] ?? null;
    checks.push(
      !row || row.status === "unknown"
        ? { check: "peg", status: "unknown", detail: `${stable.symbol} price unreadable right now: peg unknown.` }
        : row.status === "healthy"
          ? { check: "peg", status: "pass", detail: `${stable.symbol} trades at $${row.priceUsd} on Solana (${row.deviationBps} bps from its ${stable.peg} peg).` }
          : { check: "peg", status: row.status === "depeg" ? "fail" : "warn", detail: `${stable.symbol} trades at $${row.priceUsd}, ${row.deviationBps} bps from its ${stable.peg} peg (${row.status}).` },
    );
  }

  // 5. The payment itself
  let payment: Record<string, unknown> | null = null;
  if (tx) {
    const [t, st] = await Promise.all([
      solanaRpc<{ meta: { err: unknown; preTokenBalances?: TokenBal[]; postTokenBalances?: TokenBal[] } | null; slot: number } | null>(
        "getTransaction", [tx, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" }],
      ).catch(() => null),
      solanaRpc<{ value: ({ confirmationStatus?: string } | null)[] }>("getSignatureStatuses", [[tx], { searchTransactionHistory: true }]).catch(() => null),
    ]);
    const status = st?.value?.[0]?.confirmationStatus ?? null;
    if (!t || !t.meta) {
      checks.push({ check: "payment", status: "warn", detail: "Transaction not found or not yet confirmed. Wait and check again." });
    } else if (t.meta.err) {
      checks.push({ check: "payment", status: "fail", detail: "The transaction failed: no funds moved." });
    } else {
      const { sent, received } = transferredOf(t.meta.preTokenBalances ?? [], t.meta.postTokenBalances ?? [], mint, from, to);
      const got = received ?? sent;
      payment = { tx, slot: t.slot, confirmationStatus: status, sentByPayer: sent, receivedByYou: received };
      if (!(sent > 0) || (to !== null && !(received! > 0))) {
        checks.push({ check: "payment", status: "fail", detail: `No ${stable?.symbol ?? "token"} transfer from the payer${to ? " to your wallet" : ""} in this transaction.` });
      } else if (amount !== null && got + 1e-9 < amount) {
        checks.push({ check: "payment", status: "fail", detail: `Transferred ${got}, expected ${amount}: underpaid.` });
      } else if (status !== "finalized") {
        checks.push({ check: "payment", status: "warn", detail: `Transferred ${got}; status ${status ?? "unknown"}, not finalized yet. Re-check in a few seconds.` });
      } else {
        checks.push({ check: "payment", status: "pass", detail: `Transferred ${got}${to ? " to your wallet" : ""}, finalized.` });
      }
    }
  }

  const decision = acceptDecision(checks);
  const failed = checks.filter((c) => c.status === "fail").map((c) => c.check);
  const open = checks.filter((c) => c.status === "warn" || c.status === "unknown").map((c) => c.check);
  return {
    chain: "solana" as const,
    token: { symbol: stable?.symbol ?? null, mint },
    payer: from,
    receiver: to,
    ...(amount !== null ? { expectedAmount: amount } : {}),
    decision,
    reason: decision === "ACCEPT" ? `Every check passed${tx ? " and the payment landed" : ""}.` : decision === "REJECT" ? `Failed: ${failed.join(", ")}.` : `Needs a look: ${open.join(", ")}.`,
    checks,
    payment,
    ...(tx ? {} : { next: "Pass tx= (and to=, amount=) once paid to confirm the transfer itself landed." }),
    note: "Stablecoin payment acceptance check on Solana: issuer mint, issuer freeze on the payer's token account, OFAC's Solana address list, peg, and the transfer itself (finalized). A compliance aid, not legal advice.",
    checkedAt: new Date().toISOString(),
  };
}
