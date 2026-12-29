/**
 * Buy a prepaid credit pack with one USDC or USDT transfer on Ethereum mainnet.
 *
 * WHY: per-call x402 on Ethereum L1 does not work for us — gas on a settlement
 * costs more than a $0.03 call. A wallet whose money is on Ethereum (LCX's AI
 * wallets start there, 27 Dec 2026) instead pays ONCE: a plain USDC or USDT
 * `transfer` to our payTo, then claims a credit token with the tx hash and a
 * signature from the same wallet. Every later call spends the token: no gas, no
 * signature.
 *
 * The checks mirror the Base on-chain rail (src/app/api/onchain/[service]):
 *   - the tx succeeded, is a few blocks deep and is fresh (≤ 24 h);
 *   - USDC or USDT (Ethereum, 6 decimals) Transfer(s) to payTo, ONE sender, ONE asset, summed;
 *   - not an x402 settlement (EIP-3009 AuthorizationUsed) or a Permit2 pull;
 *   - signed by that sender (the hash is public, the signature is not);
 *   - each hash claims once (KV mark, set by the route).
 *
 * Pure parts live here so they are unit-tested without a chain.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { decodeEventLog, parseAbiItem } from "viem";
import { CREDIT_TIERS } from "@/lib/credits";
import { hasAuthorizationUsed, touchesPermit2Settlement } from "@/lib/settlement-guards";

export const ETH_NETWORK = "eip155:1";
export const ETH_USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
export const ETH_USDT = "0xdac17f958d2ee523a2206206994597c13d831ec7";
const ETH_STABLES: Record<string, "USDC" | "USDT"> = {
  [ETH_USDC]: "USDC",
  [ETH_USDT]: "USDT",
};
const ETH_STABLE_SET: ReadonlySet<string> = new Set(Object.keys(ETH_STABLES));
/** How old a payment may be when it is claimed. */
export const MAX_AGE_SEC = 24 * 60 * 60;
/** Blocks on top of the payment before it counts (reorg margin, ~24 s). */
export const MIN_CONFIRMATIONS = 2;
/** Smallest pack sold here: below this, Ethereum gas costs more than the pack. */
export const MIN_USD = 1;
/** How long a pre-registered signature-free Ethereum credit order stays open. */
export const ETH_ORDER_TTL_SEC = 24 * 60 * 60;
/** Kept long enough that a payment sent just before the order expires can still be claimed. */
export const ETH_ORDER_KEEP_SEC = ETH_ORDER_TTL_SEC + MAX_AGE_SEC;

export interface EthCreditOrder {
  orderId: string;
  sender: string;
  usd: number;
  exactMicro: string;
  amountFormatted: string;
  secretHash: string;
  createdAtSec: number;
}

export function hashOrderSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

export function verifyOrderSecret(secret: string, expectedHash: string): boolean {
  if (!/^eos_[0-9a-f]{48}$/.test(secret) || !/^[0-9a-f]{64}$/.test(expectedHash)) return false;
  const a = Buffer.from(hashOrderSecret(secret), "hex");
  const b = Buffer.from(expectedHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Format 6-decimal base units as exact decimal string (e.g. 5004821n -> "5.004821"). */
export function formatMicroUsdc(micro: bigint): string {
  const whole = micro / 1_000_000n;
  const frac = (micro % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

export const ethCreditsOn = (): boolean => process.env.ETH_CREDITS !== "off";

/** The text the paying wallet signs (personal_sign). Shared by page and route. */
export function ethCreditClaimMessage(txHash: string): string {
  return `x402 Bazaar: claim Ethereum credits for ${txHash.toLowerCase()}`;
}

const TRANSFER = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");

export interface ReceiptLike {
  status: "success" | "reverted";
  to?: string | null;
  logs: { address: string; topics: readonly string[]; data: string }[];
}

export type PaymentCheck =
  | { ok: true; payer: string; paidMicro: bigint; asset: "USDC" | "USDT" }
  | { ok: false; status: number; error: string };

/** Read the USDC or USDT payment to `payTo` out of a receipt, refusing anything that is not one wallet's plain transfer. */
export function readEthPayment(receipt: ReceiptLike, payTo: string): PaymentCheck {
  if (receipt.status !== "success") return { ok: false, status: 400, error: "That transaction failed on-chain." };
  const stableLogs = receipt.logs.filter((l) => ETH_STABLE_SET.has(l.address.toLowerCase()));
  if (hasAuthorizationUsed(receipt.logs, ETH_STABLE_SET)) {
    return { ok: false, status: 400, error: "That transaction is an x402 settlement, not a wallet transfer. Send a normal USDC or USDT transfer to the seller and claim that hash." };
  }
  if (touchesPermit2Settlement(receipt)) {
    return { ok: false, status: 400, error: "That transaction is a Permit2 settlement, not a wallet transfer. Send a normal USDC or USDT transfer to the seller and claim that hash." };
  }
  const to = payTo.toLowerCase();
  let paidMicro = 0n;
  const senders = new Set<string>();
  const assets = new Set<"USDC" | "USDT">();
  for (const log of stableLogs) {
    try {
      const ev = decodeEventLog({
        abi: [TRANSFER],
        data: log.data as `0x${string}`,
        topics: log.topics as [`0x${string}`, ...`0x${string}`[]],
      });
      if (ev.eventName === "Transfer" && String(ev.args.to).toLowerCase() === to) {
        paidMicro += ev.args.value as bigint;
        senders.add(String(ev.args.from).toLowerCase());
        assets.add(ETH_STABLES[log.address.toLowerCase()]);
      }
    } catch {
      /* not a Transfer */
    }
  }
  if (senders.size === 0) return { ok: false, status: 402, error: "No USDC or USDT (Ethereum) transfer to the seller wallet in that transaction." };
  if (senders.size > 1) return { ok: false, status: 402, error: "That transaction pays the seller from more than one wallet; claim a transaction with a single payer." };
  if (assets.size > 1) return { ok: false, status: 402, error: "That transaction mixes USDC and USDT transfers to the seller; claim a single-asset transfer." };
  return { ok: true, payer: [...senders][0], paidMicro, asset: [...assets][0] };
}

/**
 * Credits for an amount paid: the bonus rate of the largest pack the amount
 * reaches, applied to every cent paid (so $7 earns the $5 pack's +10% on all
 * $7, and nothing paid is lost). Null below MIN_USD.
 *
 * When `roundUpTag` is true (signature-free pre-order with a 1–9999 micro-unit
 * tag, < $0.01), we add +1 spendable cent whenever a sub-cent tag is present so
 * the buyer gains more than the micro-tag, while `paidUsd` remains the whole-cent
 * principal (never exceeding what landed on-chain).
 */
export function creditsForPayment(paidMicro: bigint, roundUpTag = false): { cents: number; paidUsd: number; tier: string } | null {
  const paidCents = Number(paidMicro / 10_000n); // 6-dp USDC/USDT → whole cents (floor)
  if (paidCents < MIN_USD * 100) return null;
  const tiers = Object.entries(CREDIT_TIERS)
    .filter(([, t]) => t.usd * 100 <= paidCents)
    .sort((a, b) => b[1].usd - a[1].usd);
  const [tier, t] = tiers[0];
  const denom = Math.round(t.usd * 100);
  // Multiply before dividing so integer cents never lose a cent to float error
  // (e.g. 10245 * 1.4 === 14342.999999999998 in IEEE-754).
  const baseCredits = Math.floor((paidCents * t.credits) / denom);
  const tagBonus = roundUpTag && paidMicro % 10_000n > 0n ? 1 : 0;
  return { cents: baseCredits + tagBonus, paidUsd: paidCents / 100, tier };
}

/** One sentence for agent manifests (MCP server card, mcp.json). Empty when off. */
export function ethCreditHint(site: string): string {
  return ethCreditsOn()
    ? ` Money on Ethereum? Send one plain USDC or USDT transfer (min ${MIN_USD} USD) on Ethereum mainnet and claim an x-credit-token at ${site}/credits/ethereum (agents: GET/POST ${site}/api/credits/ethereum).`
    : "";
}

/** Plain-text block for /llms.txt. Empty when off. */
export function ethFundingLines(site: string, payTo?: string): string[] {
  if (!ethCreditsOn()) return [];
  return [
    "## Agents on Ethereum",
    `- Per-call x402 on Ethereum L1 costs more in gas than a $0.03–$0.04 call, so Ethereum wallets pay once: send at least ${MIN_USD} USDC (0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48) or USDT (0xdAC17F958D2ee523a2206206994597C13D831ec7) on Ethereum mainnet${payTo ? ` to ${payTo}` : ""}, then claim at POST ${site}/api/credits/ethereum either with {"txHash","signature"} (personal_sign) OR with zero signature by pre-registering an order at POST ${site}/api/credits/ethereum/order ({"sender":"0x…","usd":5}).`,
    `- You get an x-credit-token (bonus tiers apply: $5+ → +10%, $20+ → +20%, up to $250+ → +50%) that spends on every paid endpoint (including safe-swap and eth-safe-swap) with no gas and no per-call signature. Unused paid principal can be refunded back to the paying wallet via GET/POST ${site}/api/credits/refund. Web UI: ${site}/credits/ethereum. Details: GET ${site}/api/credits/ethereum.`,
  ];
}

/** What GET /api/credits/ethereum tells an agent (also linked from the manifest). */
export function ethCreditsInfo(site: string, payTo: string) {
  return {
    network: ETH_NETWORK,
    asset: "USDC",
    assetAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
    acceptedAssets: [
      { symbol: "USDC", address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", decimals: 6 },
      { symbol: "USDT", address: "0xdAC17F958D2ee523a2206206994597C13D831ec7", decimals: 6 },
    ],
    payTo,
    minUsd: MIN_USD,
    how: [
      `1. From your own wallet on Ethereum, send at least ${MIN_USD} USDC or USDT with a plain ERC-20 transfer to payTo.`,
      `2. Wait ${MIN_CONFIRMATIONS} blocks, then sign this message with the SAME wallet (personal_sign): "x402 Bazaar: claim Ethereum credits for <txHash in lowercase>".`,
      `3. POST ${site}/api/credits/ethereum with JSON {"txHash":"0x…","signature":"0x…"}. You get an x-credit-token once; send it as the x-credit-token header on any paid endpoint.`,
    ],
    noSignatureAlternative: {
      summary:
        "AI wallet cannot call personal_sign? Create a pre-order first to get a secret and an exact 6-decimal transfer amount locked to your sender address, then send a normal ERC-20 transfer and claim without any signature.",
      orderEndpoint: `POST ${site}/api/credits/ethereum/order`,
      orderBody: { sender: "0xYourAgentWallet", usd: 5 },
      claimEndpoint: `POST ${site}/api/credits/ethereum`,
      claimBody: { txHash: "0x…", orderId: "…", orderSecret: "eos_…" },
    },
    rates: "Credit = amount paid × the bonus of the largest pack it reaches (e.g. $5+ → +10%, $20+ → +20%). Claim within 24 h of the transfer. One claim per transaction.",
    page: `${site}/credits/ethereum`,
    recovery: `Lost the token? POST ${site}/api/credits/recover, signed by the wallet that paid.`,
    refund: `Agent paused and want unused paid principal back to the wallet that paid? GET/POST ${site}/api/credits/refund (unspent paid principal is returned to the original paying wallet; promotional bonus is non-cash).`,
  };
}

/** Discovery block for /.well-known/x402 under payment.ethereum. Null when off. */
export function ethFunding(site: string, payTo?: string) {
  if (!ethCreditsOn()) return null;
  return {
    how: "Ethereum USDC/USDT transfer → prepaid credits",
    summary: `Per-call x402 on Ethereum L1 costs more in gas than a call, so pay once with a plain ERC-20 USDC or USDT transfer (min ${MIN_USD} USD) on ${ETH_NETWORK}, then claim an x-credit-token either with a personal_sign signature from the same wallet OR with no signature at all by pre-registering an order at ${site}/api/credits/ethereum/order. Unused paid principal can be refunded back to the paying wallet via ${site}/api/credits/refund.`,
    network: ETH_NETWORK,
    asset: "USDC",
    assetAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
    acceptedAssets: [
      { symbol: "USDC", address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", decimals: 6 },
      { symbol: "USDT", address: "0xdAC17F958D2ee523a2206206994597C13D831ec7", decimals: 6 },
    ],
    ...(payTo ? { payTo } : {}),
    minUsd: MIN_USD,
    start: `${site}/api/credits/ethereum`,
    noSignatureOrder: `${site}/api/credits/ethereum/order`,
    refund: `${site}/api/credits/refund`,
    page: `${site}/credits/ethereum`,
  };
}
