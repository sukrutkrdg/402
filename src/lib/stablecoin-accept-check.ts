/**
 * stablecoin-accept-check — should I accept this stablecoin payment?
 *
 * Businesses and agents now take large payments in USDC on Base (a seven-figure
 * sale settled on a Saturday, @base 2026-12-15). Before treating a payment as
 * received, one call answers the questions that decide it:
 *   1. genuine — is the token the real stablecoin contract, or a lookalike that
 *      only borrows the symbol (a fake "USDC" is worth nothing);
 *   2. frozen — has the issuer blacklisted the payer (Circle can freeze USDC and
 *      EURC; funds from a blacklisted address can be frozen or clawed back);
 *   3. sanctioned — is the payer on the OFAC list;
 *   4. peg — is the dollar stablecoin still worth a dollar;
 *   5. landed — with tx=, did the transfer succeed, from this payer to this
 *      receiver, for this amount, and how many blocks deep.
 * ACCEPT / REVIEW / REJECT with the reason for each check. Read-only.
 * A compliance aid, not legal advice: it covers OFAC's address list only.
 */

import "server-only";
import { createPublicClient, getAddress, parseAbi, parseEventLogs, formatUnits, type Address, type Hex } from "viem";
import { base } from "viem/chains";
import { baseTransport } from "./base-transport";
import { sanctionsCheck } from "./compliance";
import { USD_STABLES, classify } from "./stablecoin-peg";
import { tokenPrice } from "./onchain-extra";

type Status = "pass" | "fail" | "warn" | "unknown";
type Decision = "ACCEPT" | "REVIEW" | "REJECT";
interface Check { check: string; status: Status; detail: string }

/** Known stablecoins on Base. `freezable`: the issuer can blacklist holders (Circle FiatToken). */
const STABLES: Array<{ symbol: string; address: Address; decimals: number; peg: "USD" | "EUR"; freezable: boolean }> = [
  { symbol: "USDC", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", decimals: 6, peg: "USD", freezable: true },
  { symbol: "EURC", address: "0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42", decimals: 6, peg: "EUR", freezable: true },
  { symbol: "USDT", address: "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2", decimals: 6, peg: "USD", freezable: false },
  { symbol: "DAI", address: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb", decimals: 18, peg: "USD", freezable: false },
  { symbol: "USDbC", address: "0xd9aAEc86B65D86f6A7B5B1b0c42FFA531710b6CA", decimals: 6, peg: "USD", freezable: false },
];
const STABLE_LIKE = /^(w|a|c|s)?(usd[a-z0-9.]*|eur[a-z0-9.]*|dai|tether)$/i;

const abi = parseAbi([
  "function isBlacklisted(address) view returns (bool)",
  "function symbol() view returns (string)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);

/** Pure: the decision from the checks. Any fail → REJECT; any warn/unknown → REVIEW. */
export function acceptDecision(checks: Check[]): Decision {
  if (checks.some((c) => c.status === "fail")) return "REJECT";
  if (checks.some((c) => c.status === "warn" || c.status === "unknown")) return "REVIEW";
  return "ACCEPT";
}

const isAddr = (s: string) => /^0x[0-9a-fA-F]{40}$/.test(s);

export async function stablecoinAcceptCheck(params: Record<string, string>) {
  const tokenIn = (params.token || "USDC").trim();
  const fromRaw = (params.from || params.payer || "").trim();
  const toRaw = (params.to || params.receiver || "").trim();
  const txRaw = (params.tx || params.txHash || "").trim();
  if (!isAddr(fromRaw)) throw new Error("from= is the payer's 0x address");
  if (toRaw && !isAddr(toRaw)) throw new Error("to= must be a 0x address (your receiving wallet)");
  if (txRaw && !/^0x[0-9a-fA-F]{64}$/.test(txRaw)) throw new Error("tx= must be a 0x… transaction hash");
  const amount = params.amount ? Number(params.amount) : null;
  if (amount !== null && !(amount > 0)) throw new Error("amount= is the expected amount in token units, e.g. 2500");
  const minConf = params.minConfirmations ? Number(params.minConfirmations) : 2;
  if (!(Number.isInteger(minConf) && minConf >= 1 && minConf <= 1000)) throw new Error("minConfirmations: 1–1000 (default 2)");

  const from = getAddress(fromRaw);
  const to = toRaw ? getAddress(toRaw) : null;
  const client = createPublicClient({ chain: base, transport: baseTransport(10_000, true) });
  const checks: Check[] = [];

  // 1. Genuine token
  const stable = isAddr(tokenIn)
    ? STABLES.find((s) => s.address.toLowerCase() === tokenIn.toLowerCase())
    : STABLES.find((s) => s.symbol.toLowerCase() === tokenIn.toLowerCase());
  if (!isAddr(tokenIn) && !stable) {
    throw new Error(`Unknown stablecoin symbol ${tokenIn}. Covered: ${STABLES.map((s) => s.symbol).join(", ")}, or pass the token address`);
  }
  const tokenAddr: Address = stable ? stable.address : getAddress(tokenIn);
  if (stable) {
    checks.push({ check: "genuine", status: "pass", detail: `${stable.symbol} at the issuer's Base contract ${stable.address}.` });
  } else {
    const sym = await client.readContract({ address: tokenAddr, abi, functionName: "symbol" }).catch(() => null);
    if (sym && STABLE_LIKE.test(sym.trim())) {
      checks.push({ check: "genuine", status: "fail", detail: `This contract calls itself "${sym}" but is not the real ${sym.toUpperCase().includes("EUR") ? "EURC" : "USDC/USDT/DAI"} on Base: a lookalike token, worth nothing as payment.` });
    } else {
      checks.push({ check: "genuine", status: "warn", detail: `Not a stablecoin we recognise on Base (symbol: ${sym ?? "unreadable"}). Check what you are being paid in.` });
    }
  }

  // 2. Issuer freeze (blacklist) — Circle FiatToken only
  if (stable?.freezable) {
    const bl = await client.readContract({ address: tokenAddr, abi, functionName: "isBlacklisted", args: [from] }).catch(() => null);
    checks.push(
      bl === null
        ? { check: "issuer_blacklist", status: "unknown", detail: "Could not read the issuer blacklist right now." }
        : bl
          ? { check: "issuer_blacklist", status: "fail", detail: `${stable.symbol}'s issuer has blacklisted the payer: their ${stable.symbol} is frozen and cannot be moved.` }
          : { check: "issuer_blacklist", status: "pass", detail: `Payer is not blacklisted by ${stable.symbol}'s issuer.` },
    );
  } else if (stable) {
    checks.push({ check: "issuer_blacklist", status: "pass", detail: `${stable.symbol} on Base has no issuer blacklist to check.` });
  }

  // 3. Sanctions (OFAC address list)
  try {
    const s = (await sanctionsCheck({ address: from })) as { sanctioned: boolean; stale: boolean };
    checks.push(
      s.sanctioned
        ? { check: "sanctions", status: "fail", detail: "Payer is on the OFAC sanctioned-address list. Do not accept." }
        : { check: "sanctions", status: "pass", detail: `Payer not on the OFAC address list${s.stale ? " (cached list)" : ""}.` },
    );
  } catch {
    checks.push({ check: "sanctions", status: "unknown", detail: "OFAC list unavailable right now." });
  }

  // 4. Peg (USD stablecoins only)
  if (stable?.peg === "USD" && USD_STABLES.some((s) => s.address.toLowerCase() === stable!.address.toLowerCase())) {
    let price: number | null = null;
    try {
      const p = (await tokenPrice({ address: stable.address })) as { priceUsd?: string | null };
      const n = p.priceUsd != null ? Number(p.priceUsd) : NaN;
      price = Number.isFinite(n) ? n : null;
    } catch { /* unknown below */ }
    const { deviationBps, status } = classify(price);
    checks.push(
      status === "healthy"
        ? { check: "peg", status: "pass", detail: `${stable.symbol} trades at $${price} (${deviationBps} bps from $1).` }
        : status === "unknown"
          ? { check: "peg", status: "unknown", detail: `${stable.symbol} price unreadable right now: peg unknown.` }
          : { check: "peg", status: status === "depeg" ? "fail" : "warn", detail: `${stable.symbol} trades at $${price}, ${deviationBps} bps from $1 (${status}).` },
    );
  }

  // 5. The payment itself
  let payment: Record<string, unknown> | null = null;
  if (txRaw) {
    const [receipt, head] = await Promise.all([
      client.getTransactionReceipt({ hash: txRaw as Hex }).catch(() => null),
      client.getBlockNumber().catch(() => null),
    ]);
    if (!receipt) {
      checks.push({ check: "payment", status: "warn", detail: "Transaction not found or not yet included. Wait and check again." });
    } else if (receipt.status !== "success") {
      checks.push({ check: "payment", status: "fail", detail: "The transaction reverted: no funds moved." });
    } else {
      const logs = parseEventLogs({ abi, eventName: "Transfer", logs: receipt.logs }).filter(
        (l) => l.address.toLowerCase() === tokenAddr.toLowerCase() && l.args.from.toLowerCase() === from.toLowerCase() && (!to || l.args.to.toLowerCase() === to.toLowerCase()),
      );
      const decimals = stable?.decimals ?? 18;
      const raw = logs.reduce((s, l) => s + l.args.value, 0n);
      const received = Number(formatUnits(raw, decimals));
      const confirmations = head !== null ? Number(head - receipt.blockNumber) + 1 : null;
      payment = { tx: txRaw, block: Number(receipt.blockNumber), confirmations, transferred: received, transfers: logs.length };
      if (!logs.length) {
        checks.push({ check: "payment", status: "fail", detail: `No ${stable?.symbol ?? "token"} transfer from the payer${to ? " to your wallet" : ""} in this transaction.` });
      } else if (amount !== null && received + 1e-9 < amount) {
        checks.push({ check: "payment", status: "fail", detail: `Transferred ${received}, expected ${amount}: underpaid.` });
      } else if (confirmations !== null && confirmations < minConf) {
        checks.push({ check: "payment", status: "warn", detail: `Transferred ${received}; only ${confirmations} confirmation(s), want ${minConf}. Re-check shortly.` });
      } else {
        checks.push({ check: "payment", status: "pass", detail: `Transferred ${received}${to ? " to your wallet" : ""}, ${confirmations ?? "?"} confirmations.` });
      }
    }
  }

  const decision = acceptDecision(checks);
  const failed = checks.filter((c) => c.status === "fail").map((c) => c.check);
  const open = checks.filter((c) => c.status === "warn" || c.status === "unknown").map((c) => c.check);
  return {
    chain: "base" as const,
    token: { symbol: stable?.symbol ?? null, address: tokenAddr },
    payer: from,
    receiver: to,
    ...(amount !== null ? { expectedAmount: amount } : {}),
    decision,
    reason:
      decision === "ACCEPT"
        ? `Every check passed${txRaw ? " and the payment landed" : ""}.`
        : decision === "REJECT"
          ? `Failed: ${failed.join(", ")}.`
          : `Needs a look: ${open.join(", ")}.`,
    checks,
    payment,
    ...(txRaw ? {} : { next: "Pass tx= (and to=, amount=) once paid to confirm the transfer itself landed." }),
    note: "Stablecoin payment acceptance check on Base: genuine contract, issuer blacklist (Circle USDC/EURC), OFAC address list, USD peg, and the transfer itself. Large amounts: Base reaches Ethereum finality after the batch is posted (minutes); raise minConfirmations for size. A compliance aid, not legal advice.",
    checkedAt: new Date().toISOString(),
  };
}
