/**
 * Splits the USDC that reached the seller wallet into what customers bought,
 * what our own wallets paid, and what arrived without a sale. Pure, so it is
 * tested without a chain.
 */

export interface IncomingTransfer {
  from: string;
  micro: bigint;
  txHash: string;
  /** ISO time, or null when the reader only knows the block. */
  at: string | null;
}

export interface RevenuePayment {
  from: string;
  amountUsdc: string;
  txHash: string;
  at: string | null;
  /** "x402" for a settlement, otherwise the call that moved the money. */
  method: string;
  isSettlement: boolean;
  /** Paid by one of our own wallets (keepalive, tests): never revenue. */
  ours: boolean;
}

const usdc = (micro: bigint) => {
  const s = micro.toString().padStart(7, "0");
  return `${s.slice(0, -6)}.${s.slice(-6)}`.replace(/\.?0+$/, "");
};

/** `methods` maps a lowercased tx hash to its method; a missing one is "unknown" and never counted as a sale. */
export function summarizeRevenue(rows: IncomingTransfer[], methods: Map<string, string>, ownWallets: Iterable<string>) {
  const own = new Set([...ownWallets].map((w) => w.toLowerCase()));
  const sum = { settled: 0n, own: 0n, other: 0n, total: 0n };
  const n = { settled: 0, own: 0, other: 0 };
  const payments: RevenuePayment[] = rows.map((r) => {
    const method = methods.get(r.txHash.toLowerCase()) ?? "unknown";
    const isSettlement = method === "x402";
    const ours = own.has(r.from.toLowerCase());
    const bucket = ours ? "own" : isSettlement ? "settled" : "other";
    sum[bucket] += r.micro;
    sum.total += r.micro;
    n[bucket] += 1;
    return { from: r.from, amountUsdc: usdc(r.micro), txHash: r.txHash, at: r.at, method, isSettlement, ours };
  });
  return {
    count: rows.length,
    totalUsdc: usdc(sum.total),
    settledUsdc: usdc(sum.settled),
    settledCount: n.settled,
    ownUsdc: usdc(sum.own),
    ownCount: n.own,
    nonSettlementUsdc: usdc(sum.other),
    nonSettlementCount: n.other,
    payments,
  };
}

/** "24 hours", "13 minutes": the time the numbers really cover. */
export function windowLabel(minutes: number): string {
  if (minutes >= 120) return `${Math.round(minutes / 60)} hours`;
  return `${Math.max(1, Math.round(minutes))} minute${Math.round(minutes) <= 1 ? "" : "s"}`;
}
