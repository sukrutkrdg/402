/**
 * Buy a prepaid credit pack with one USDC transfer on Ethereum mainnet.
 *
 * WHY: per-call x402 on Ethereum L1 does not work for us — gas on a settlement
 * costs more than a $0.03 call. A wallet whose money is on Ethereum (LCX's AI
 * wallets start there, 27 Dec 2026) instead pays ONCE: a plain USDC `transfer`
 * to our payTo, then claims a credit token with the tx hash and a signature
 * from the same wallet. Every later call spends the token: no gas, no signature.
 *
 * The checks mirror the Base on-chain rail (src/app/api/onchain/[service]):
 *   - the tx succeeded, is a few blocks deep and is fresh (≤ 24 h);
 *   - USDC (Ethereum) Transfer(s) to payTo, ONE sender, summed;
 *   - not an x402 settlement (EIP-3009 AuthorizationUsed) or a Permit2 pull;
 *   - signed by that sender (the hash is public, the signature is not);
 *   - each hash claims once (KV mark, set by the route).
 *
 * Pure parts live here so they are unit-tested without a chain.
 */

import { decodeEventLog, parseAbiItem } from "viem";
import { CREDIT_TIERS } from "@/lib/credits";

export const ETH_NETWORK = "eip155:1";
export const ETH_USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
/** How old a payment may be when it is claimed. */
export const MAX_AGE_SEC = 24 * 60 * 60;
/** Blocks on top of the payment before it counts (reorg margin, ~24 s). */
export const MIN_CONFIRMATIONS = 2;
/** Smallest pack sold here: below this, Ethereum gas costs more than the pack. */
export const MIN_USD = 1;

export const ethCreditsOn = (): boolean => process.env.ETH_CREDITS !== "off";

/** The text the paying wallet signs (personal_sign). Shared by page and route. */
export function ethCreditClaimMessage(txHash: string): string {
  return `x402 Bazaar: claim Ethereum credits for ${txHash.toLowerCase()}`;
}

const AUTHORIZATION_USED = "0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5";
const PERMIT2_SETTLEMENT_CONTRACTS = new Set([
  "0x000000000022d473030f116ddee9f6b43ac78ba3",
  "0x402085c248eea27d92e8b30b2c58ed07f9e20001",
  "0x4020a4f3b7b90cca423b9fabcc0ce57c6c240002",
]);
const TRANSFER = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");

export interface ReceiptLike {
  status: "success" | "reverted";
  to?: string | null;
  logs: { address: string; topics: readonly string[]; data: string }[];
}

export type PaymentCheck =
  | { ok: true; payer: string; paidMicro: bigint }
  | { ok: false; status: number; error: string };

/** Read the USDC payment to `payTo` out of a receipt, refusing anything that is not one wallet's plain transfer. */
export function readEthPayment(receipt: ReceiptLike, payTo: string): PaymentCheck {
  if (receipt.status !== "success") return { ok: false, status: 400, error: "That transaction failed on-chain." };
  const usdcLogs = receipt.logs.filter((l) => l.address.toLowerCase() === ETH_USDC);
  if (usdcLogs.some((l) => l.topics[0]?.toLowerCase() === AUTHORIZATION_USED)) {
    return { ok: false, status: 400, error: "That transaction is an x402 settlement, not a wallet transfer. Send a normal USDC transfer to the seller and claim that hash." };
  }
  const touched = [receipt.to, ...receipt.logs.map((l) => l.address)].map((x) => (x ?? "").toLowerCase());
  if (touched.some((x) => PERMIT2_SETTLEMENT_CONTRACTS.has(x))) {
    return { ok: false, status: 400, error: "That transaction is a Permit2 settlement, not a wallet transfer. Send a normal USDC transfer to the seller and claim that hash." };
  }
  const to = payTo.toLowerCase();
  let paidMicro = 0n;
  const senders = new Set<string>();
  for (const log of usdcLogs) {
    try {
      const ev = decodeEventLog({ abi: [TRANSFER], data: log.data as `0x${string}`, topics: log.topics as [`0x${string}`, ...`0x${string}`[]] });
      if (ev.eventName === "Transfer" && String(ev.args.to).toLowerCase() === to) {
        paidMicro += ev.args.value as bigint;
        senders.add(String(ev.args.from).toLowerCase());
      }
    } catch {
      /* not a Transfer */
    }
  }
  if (senders.size === 0) return { ok: false, status: 402, error: "No USDC (Ethereum) transfer to the seller wallet in that transaction." };
  if (senders.size > 1) return { ok: false, status: 402, error: "That transaction pays the seller from more than one wallet; claim a transaction with a single payer." };
  return { ok: true, payer: [...senders][0], paidMicro };
}

/**
 * Credits for an amount paid: the bonus rate of the largest pack the amount
 * reaches, applied to every cent paid (so $7 earns the $5 pack's +10% on all
 * $7, and nothing paid is lost). Null below MIN_USD.
 */
export function creditsForPayment(paidMicro: bigint): { cents: number; paidUsd: number; tier: string } | null {
  const paidCents = Number(paidMicro / 10_000n); // 6-dp USDC → whole cents (floor)
  if (paidCents < MIN_USD * 100) return null;
  const tiers = Object.entries(CREDIT_TIERS)
    .filter(([, t]) => t.usd * 100 <= paidCents)
    .sort((a, b) => b[1].usd - a[1].usd);
  const [tier, t] = tiers[0];
  const denom = Math.round(t.usd * 100);
  // Multiply before dividing so integer cents never lose a cent to float error
  // (e.g. 10245 * 1.4 === 14342.999999999998 in IEEE-754).
  return { cents: Math.floor((paidCents * t.credits) / denom), paidUsd: paidCents / 100, tier };
}

/** One sentence for agent manifests (MCP server card, mcp.json). Empty when off. */
export function ethCreditHint(site: string): string {
  return ethCreditsOn()
    ? ` Money on Ethereum? Send one plain USDC transfer (min ${MIN_USD} USDC) on Ethereum mainnet and claim an x-credit-token at ${site}/credits/ethereum (agents: GET/POST ${site}/api/credits/ethereum).`
    : "";
}

/** Plain-text block for /llms.txt. Empty when off. */
export function ethFundingLines(site: string, payTo?: string): string[] {
  if (!ethCreditsOn()) return [];
  return [
    "## Agents on Ethereum",
    `- Per-call x402 on Ethereum L1 costs more in gas than a $0.03–$0.04 call, so Ethereum wallets pay once: send at least ${MIN_USD} USDC (0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48) on Ethereum mainnet${payTo ? ` to ${payTo}` : ""}, sign the tx hash with the same wallet (personal_sign), and POST ${site}/api/credits/ethereum with {"txHash","signature"}.`,
    `- You get an x-credit-token (bonus tiers apply: $5+ → +10%, $20+ → +20%, up to $250+ → +50%) that spends on every paid endpoint (including safe-swap) with no gas and no per-call signature. Web UI: ${site}/credits/ethereum. Details: GET ${site}/api/credits/ethereum.`,
  ];
}

/** What GET /api/credits/ethereum tells an agent (also linked from the manifest). */
export function ethCreditsInfo(site: string, payTo: string) {
  return {
    network: ETH_NETWORK,
    asset: "USDC",
    assetAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
    payTo,
    minUsd: MIN_USD,
    how: [
      `1. From your own wallet on Ethereum, send at least ${MIN_USD} USDC with a plain ERC-20 transfer to payTo.`,
      `2. Wait ${MIN_CONFIRMATIONS} blocks, then sign this message with the SAME wallet (personal_sign): "x402 Bazaar: claim Ethereum credits for <txHash in lowercase>".`,
      `3. POST ${site}/api/credits/ethereum with JSON {"txHash":"0x…","signature":"0x…"}. You get an x-credit-token once; send it as the x-credit-token header on any paid endpoint.`,
    ],
    rates: "Credit = amount paid × the bonus of the largest pack it reaches (e.g. $5+ → +10%, $20+ → +20%). Claim within 24 h of the transfer. One claim per transaction.",
    page: `${site}/credits/ethereum`,
    recovery: `Lost the token? POST ${site}/api/credits/recover, signed by the wallet that paid.`,
  };
}

/** Discovery block for /.well-known/x402 under payment.ethereum. Null when off. */
export function ethFunding(site: string, payTo?: string) {
  if (!ethCreditsOn()) return null;
  return {
    how: "Ethereum USDC transfer → prepaid credits",
    summary: `Per-call x402 on Ethereum L1 costs more in gas than a call, so pay once with a plain ERC-20 USDC transfer (min ${MIN_USD} USDC) on ${ETH_NETWORK}, then claim an x-credit-token with the tx hash and a personal_sign signature from the same wallet. Spend it on every endpoint with no gas or per-call signature.`,
    network: ETH_NETWORK,
    asset: "USDC",
    assetAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
    ...(payTo ? { payTo } : {}),
    minUsd: MIN_USD,
    start: `${site}/api/credits/ethereum`,
    page: `${site}/credits/ethereum`,
  };
}
