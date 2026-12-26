/**
 * Returning agents: which paying wallets came back.
 *
 * A first purchase can be a test; a wallet that pays again, above all on a later
 * day, is an agent that kept using us. Built from the settlement log (every
 * chain), our own wallets left out. Pure, so /stats computes it in the browser
 * from rows it already loads: no extra KV reads.
 */

export interface RepeatInputRow {
  at: string;
  service: string;
  serviceName: string;
  price: string;
  payer: string;
  network: string;
  ours?: boolean;
  payerUrl?: string | null;
}

export interface ReturningWallet {
  payer: string;
  network: string;
  payerUrl: string | null;
  payments: number;
  /** Distinct UTC days with a payment. 2+ means it came back on a later day. */
  days: number;
  firstAt: string;
  lastAt: string;
  usd: number;
  services: { name: string; calls: number }[];
}

export interface RepeatSummary {
  buyers: number;
  /** Wallets with 2+ payments. */
  repeatBuyers: number;
  /** Wallets that paid on 2+ different days. */
  returnedLaterDay: number;
  /** repeatBuyers / buyers, 0-100, one decimal. */
  repeatRatePct: number;
  /** Payments made by wallets on their 2nd or later payment. */
  repeatPayments: number;
  totalPayments: number;
  wallets: ReturningWallet[];
}

const usdOf = (price: string) => {
  const n = Number(String(price).replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) ? n : 0;
};

/** Solana addresses are case-sensitive; EVM ones are not. */
const keyOf = (payer: string, network: string) =>
  `${network.startsWith("solana:") ? "solana" : "evm"}:${payer.startsWith("0x") ? payer.toLowerCase() : payer}`;

export function repeatBuyers(rows: RepeatInputRow[]): RepeatSummary {
  const by = new Map<string, ReturningWallet & { daySet: Set<string>; svc: Map<string, number> }>();
  let totalPayments = 0;
  for (const r of rows) {
    if (r.ours || !r.payer || !r.at) continue;
    totalPayments += 1;
    const k = keyOf(r.payer, r.network);
    const w =
      by.get(k) ??
      {
        payer: r.payer,
        network: r.network,
        payerUrl: r.payerUrl ?? null,
        payments: 0,
        days: 0,
        firstAt: r.at,
        lastAt: r.at,
        usd: 0,
        services: [],
        daySet: new Set<string>(),
        svc: new Map<string, number>(),
      };
    w.payments += 1;
    w.usd = +(w.usd + usdOf(r.price)).toFixed(4);
    w.daySet.add(r.at.slice(0, 10));
    if (r.at < w.firstAt) w.firstAt = r.at;
    if (r.at > w.lastAt) w.lastAt = r.at;
    const name = r.serviceName || r.service;
    w.svc.set(name, (w.svc.get(name) ?? 0) + 1);
    by.set(k, w);
  }
  const wallets: ReturningWallet[] = [...by.values()]
    .map(({ daySet, svc, ...w }) => ({
      ...w,
      days: daySet.size,
      services: [...svc].map(([name, calls]) => ({ name, calls })).sort((a, b) => b.calls - a.calls),
    }))
    .sort((a, b) => b.days - a.days || b.payments - a.payments || (a.lastAt < b.lastAt ? 1 : -1));
  const repeat = wallets.filter((w) => w.payments >= 2);
  return {
    buyers: wallets.length,
    repeatBuyers: repeat.length,
    returnedLaterDay: wallets.filter((w) => w.days >= 2).length,
    repeatRatePct: wallets.length ? Math.round((repeat.length / wallets.length) * 1000) / 10 : 0,
    repeatPayments: repeat.reduce((n, w) => n + w.payments - 1, 0),
    totalPayments,
    wallets,
  };
}
