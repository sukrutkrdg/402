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
  rail: "x402" | "onchain";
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

/** Explorer links for a settlement's chain. Pure. */
export function explorerTx(network: string, tx: string): string {
  return network.startsWith("solana:") ? `https://solscan.io/tx/${tx}` : `https://basescan.org/tx/${tx}`;
}
export function explorerAddress(network: string, addr: string): string {
  return network.startsWith("solana:") ? `https://solscan.io/account/${addr}` : `https://basescan.org/address/${addr}`;
}
