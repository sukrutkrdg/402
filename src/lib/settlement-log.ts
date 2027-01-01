/**
 * Who bought what: one row per settled payment, written when it settles.
 *
 * The chain proves that a wallet paid us (the USDC Transfer in the settlement
 * tx), but not which service it paid for: a facilitator's settlement carries
 * only the payer, the amount and the payee. This log is the missing link,
 * recorded at the one moment we know all of it: tx hash, payer, service and
 * the exact price. Every row links to the tx on the explorer, so any row can be
 * checked against the chain.
 *
 * Owner-only (shown on /stats behind STATS_TOKEN). Payer wallets are public
 * on-chain anyway, but we do not publish a per-wallet purchase history.
 * Best-effort, never throws: a missed write costs a row, never a payment.
 */

import "server-only";
import { kvGetMany, kvLPush, kvLRange, kvSet } from "./kv";
import { getConfig } from "./config";
import { getBuyerAddress } from "./x402-client";
import { isOwnPayer as isOwnBuyer } from "./keepalive-economics";
import { recordSale } from "./sales-by-service";

/** Is this payer one of our own wallets (config list, payTo, keepalive buyer)? */
export function isOwnPayer(payer: string): boolean {
  const p = payer.toLowerCase();
  if (getConfig().ownWallets.includes(p)) return true;
  const buyer = getBuyerAddress();
  return !!buyer && buyer.toLowerCase() === p;
}

export interface Settlement {
  at: string;
  service: string;
  serviceName: string;
  /** e.g. "$0.03" */
  price: string;
  payer: string;
  tx: string;
  /** CAIP-2: eip155:8453 or solana:5eyk… */
  network: string;
  rail: "x402" | "onchain" | "mpp";
}

const LIST = "settlements:recent";
const MAX = 1000;
const TX_TTL = 60 * 60 * 24 * 90;
const txKey = (hash: string) => `settlement:tx:${hash.toLowerCase()}`;

export async function recordSettlement(s: Settlement): Promise<void> {
  if (!s.tx) return;
  try {
    await Promise.all([
      kvLPush(LIST, JSON.stringify(s), MAX),
      kvSet(txKey(s.tx), s.service, TX_TTL),
      recordSale(s.at, s.service, s.price, isOwnPayer(s.payer)),
    ]);
  } catch {
    /* best-effort */
  }
}

export async function listSettlements(limit = 200): Promise<Settlement[]> {
  try {
    const raw = await kvLRange(LIST, 0, Math.max(0, Math.min(limit, MAX) - 1));
    return raw
      .map((r) => {
        try {
          return JSON.parse(r) as Settlement;
        } catch {
          return null;
        }
      })
      .filter((r): r is Settlement => r !== null && typeof r.tx === "string");
  } catch {
    return [];
  }
}

export interface Leaderboard {
  /** False when the log could not be read: the zeros then mean "unknown". */
  counting: boolean;
  /** Oldest payment in the log. It keeps the newest 1000, so this moves on once it is full. */
  since: string | null;
  externalCalls: number;
  distinctPayers: number;
  services: { id: string; calls: number }[];
}

/** Public view of the log: what outside wallets bought. Counts only, no revenue and no addresses. */
export async function externalLeaderboard(): Promise<Leaderboard> {
  const rows = await listSettlements(MAX);
  const outside = rows.filter((r) => r.payer && !isOwnPayer(r.payer) && !isOwnBuyer(r.payer));
  const calls = new Map<string, number>();
  for (const r of outside) calls.set(r.service, (calls.get(r.service) ?? 0) + 1);
  return {
    counting: rows.length > 0,
    since: rows.reduce<string | null>((min, r) => (r.at && (!min || r.at < min) ? r.at : min), null),
    externalCalls: outside.length,
    distinctPayers: new Set(outside.map((r) => (r.payer.startsWith("0x") ? r.payer.toLowerCase() : r.payer))).size,
    services: [...calls].map(([id, n]) => ({ id, calls: n })).sort((a, b) => b.calls - a.calls),
  };
}

/** tx hash -> service id, for the txs we recorded. */
export async function servicesForTxs(hashes: string[]): Promise<Record<string, string>> {
  const uniq = [...new Set(hashes.filter(Boolean).map((h) => h.toLowerCase()))].slice(0, 200);
  if (!uniq.length) return {};
  try {
    const vals = await kvGetMany(uniq.map(txKey));
    const out: Record<string, string> = {};
    uniq.forEach((h, i) => {
      if (vals[i]) out[h] = vals[i]!;
    });
    return out;
  } catch {
    return {};
  }
}

/** Chains we settle on: label + explorer. Unknown EVM chains fall back to Blockscan. */
const CHAINS: Record<string, { label: string; tx: string; addr: string }> = {
  "eip155:8453": { label: "base", tx: "https://basescan.org/tx/", addr: "https://basescan.org/address/" },
  "eip155:42161": { label: "arbitrum", tx: "https://arbiscan.io/tx/", addr: "https://arbiscan.io/address/" },
  "eip155:1": { label: "ethereum", tx: "https://etherscan.io/tx/", addr: "https://etherscan.io/address/" },
  "eip155:10": { label: "optimism", tx: "https://optimistic.etherscan.io/tx/", addr: "https://optimistic.etherscan.io/address/" },
  "eip155:137": { label: "polygon", tx: "https://polygonscan.com/tx/", addr: "https://polygonscan.com/address/" },
  "eip155:4217": { label: "tempo", tx: "https://explore.tempo.xyz/tx/", addr: "https://explore.tempo.xyz/address/" },
  "eip155:196": { label: "xlayer", tx: "https://www.oklink.com/x-layer/tx/", addr: "https://www.oklink.com/x-layer/address/" },
};
const SOLANA = { label: "solana", tx: "https://solscan.io/tx/", addr: "https://solscan.io/account/" };
function chainOf(network: string): { label: string; tx: string; addr: string } {
  if (network.startsWith("solana:")) return SOLANA;
  return CHAINS[network] ?? { label: network.replace(/^eip155:/, "chain "), tx: "https://blockscan.com/tx/", addr: "https://blockscan.com/address/" };
}

/** Explorer links for a settlement's chain. Pure. */
export function explorerTx(network: string, tx: string): string {
  return chainOf(network).tx + tx;
}
export function explorerAddress(network: string, addr: string): string {
  return chainOf(network).addr + addr;
}

/** Short chain label for a CAIP-2 network ("base", "solana", "arbitrum", …). Pure. */
export function chainLabel(network: string): string {
  return chainOf(network).label;
}

/**
 * Settlement-log rows for one UTC day on chains other than Base. The Base CDP
 * index behind /api/payers never sees them, so without this a Solana agent's
 * payment shows in "who bought what" and the sales chart but not in the day's
 * paying wallets. Pure.
 */
export function nonBaseSettlementsOn(rows: Settlement[], ymd: string): Settlement[] {
  return rows.filter((r) => r.at?.slice(0, 10) === ymd && r.network !== "eip155:8453" && !!r.tx && !!r.payer);
}

/** "$0.03" -> 0.03. Pure. */
export function priceUsd(price: string): number {
  const n = Number(String(price).replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) ? n : 0;
}
