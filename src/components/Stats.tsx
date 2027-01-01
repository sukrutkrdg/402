"use client";

import { useEffect, useState } from "react";
import { repeatBuyers } from "@/lib/returning-agents";

interface Payment {
  from: string;
  amountUsdc: string;
  txHash: string;
  at: string | null;
  /** How the money moved: "x402" for a real settlement, otherwise the ERC-20
   *  call that did it ("transfer", "transferFrom") — see revenue.ts. */
  method?: string;
  isSettlement?: boolean;
  /** Paid by one of our own wallets: never revenue. */
  ours?: boolean;
}
interface Revenue {
  payTo: string | null;
  /** The time the numbers cover, e.g. "24 hours". */
  window: string;
  count: number;
  totalUsdc: string;
  /** What customers settled over x402 — the revenue number. Everything else that
   *  reached the wallet (a bridge delivering, a transfer between our own wallets)
   *  is a balance change, and counting it as income made the panel describe
   *  something other than the business. */
  settledUsdc?: string;
  settledCount?: number;
  ownUsdc?: string;
  ownCount?: number;
  nonSettlementUsdc?: string;
  nonSettlementCount?: number;
  keepalive?: KeepaliveLedger | null;
  payments: Payment[];
  rpcLimited?: boolean;
  note?: string;
  /** Something is broken that only the operator can fix. Raised by the crons
   *  (Anthropic credits exhausted, a published surface gone missing) and kept
   *  in KV until it clears. Surfaced here because there is no other channel. */
  openIncident?: { kind: string; since: string; text: string };
  unpaidRefunds?: { count: number; cents: number };
}

/**
 * What outsiders actually paid, with our own circular settlements taken out.
 *
 * The keepalive moves USDC from our buyer wallet to our seller wallet. Verified
 * on chain: one Transfer log, full amount, no facilitator cut, gas paid by the
 * facilitator. Both wallets are ours, so it costs nothing — it is circulated,
 * not spent, and this panel said "spent" until 2026-09-17.
 *
 * It is still subtracted from revenue: costing nothing does not make it a sale.
 */
interface KeepaliveLedger {
  since: string | null;
  days: number;
  circulatedUsd: number;
  settlements: number;
  circulatedUsdPerDay: number;
  externalUsd: number;
  externalCalls: number;
  externalUsdPerDay: number;
  externalVsCirculated: number | null;
  verdict: string;
}

const BASESCAN_TX = (h: string) => `https://basescan.org/tx/${h}`;
const BASESCAN_TOKENTX = (a: string) => `https://basescan.org/address/${a}#tokentxns`;
const short = (a: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—");

interface UsageRow {
  id: string;
  name: string;
  total: number;
  paid: number;
  internal?: number;
  preview?: number;
  price?: number;
  revenue?: number;
  conversionPct?: number;
  /** Times shown the 402 price. */
  challenge?: number;
  /** Of those shown the price, how many paid (paid ÷ (paid+challenge)). */
  challengePaidPct?: number;
}
interface RecentCall {
  s: string;
  name?: string;
  p: boolean;
  t: number;
  src: string;
  k?: "browser" | "bot" | "api";
  ua?: string;
  ref?: string;
  /** First-party internal-auth call (our own product, e.g. Warden). */
  i?: boolean;
  /** Free-tier teaser (preview) response. */
  pv?: boolean;
  /** Hit the 402 price challenge (and likely walked away). */
  ch?: boolean;
  /** Hashed payer wallet on a paid call. */
  pyr?: string;
}
interface Usage {
  per: UsageRow[];
  recent: RecentCall[];
  totalCalls: number;
  totalPaid: number;
  /** Sum over CURRENT services only (≤ totalCalls, which also counts retired ones). */
  perTotalCalls?: number;
  /** KV was unreachable — numbers this refresh are a best-effort fallback. */
  degraded?: boolean;
  /** Call counting is switched off to save database quota. */
  paused?: boolean;
  totalRevenue?: number;
  paidToday?: number;
  today: number;
  sourcesToday: number;
  botSourcesToday?: number;
  internalSourcesToday?: number;
  externalSourcesToday?: number;
  payersToday?: number;
  youSource?: string;
  ownerSources?: string[];
  credits?: CreditsLedger | null;
  nearCredits?: NearLedger | null;
  nearSwaps?: NearSwapBook | null;
}
/** Swaps routed through near-swap and the distribution fee they earn (src/lib/near-swap-ledger.ts). */
interface NearSwapBook {
  feeOn: boolean;
  feeBps: number;
  userPaysPct: number;
  weKeepPct: number;
  recipient: string | null;
  quotes: number;
  quotedUsd: number;
  completedRecent: number;
  completedRecentUsd: number;
  estFeeRecentUsd: number;
  earned: { balances: { token: string; symbol: string; amount: string; usd: number | null }[]; totalUsd: number } | null;
  recent: { t: string; dep: string; from: string; to: string; usd: number | null; status: string }[];
  base?: {
    feeBps: number;
    quotes: number;
    quotedUsd: number;
    feeIfAllSentUsd: number;
    recent: { t: string; sell: string; buy: string; amount: string; usd: number | null; feeBps: number }[];
  } | null;
}
/** Credit packs bought from NEAR through NEAR Intents (src/lib/near-intents.ts). */
interface NearLedger {
  enabled: boolean;
  quotes: number;
  packsSold: number;
  paidUsd: number;
  conversionPct: number;
  recent?: { t: string; usd: number; creditsUsd: number; tx: string | null; orderId: string }[];
  /** Orders paid at 1Click whose token nobody has claimed yet. */
  open?: {
    unclaimed: { orderId: string; tier: string; usd: number; createdAt: string; claimableUntil: string }[];
    unclaimedUsd: number;
    inFlight: number;
  } | null;
}
/**
 * The prepaid rail's own books. Kept out of the revenue figures above on
 * purpose: a credit spend is a paid call that moves no money, because the money
 * moved when the pack was bought. Mixing them makes both numbers lie.
 */
interface CreditsLedger {
  packsSold: number;
  paidUsd: number;
  creditedUsd: number;
  spentUsd: number;
  spentCalls: number;
  outstandingUsd: number;
  drawdownPct: number;
}
interface PayerWallet {
  wallet: string;
  txCount: number;
  totalUsdc: number;
  firstAt: string | null;
  lastAt: string | null;
  firstService?: string | null;
  /** Every service this wallet has bought, most-bought first. */
  services?: { id: string; name: string; calls: number }[];
  serviceCalls?: number;
  ours?: boolean;
  /** "base" | "solana" | "arbitrum" (Base from CDP, others from the settlement log). */
  chain?: string;
  walletUrl?: string;
  txs: { txHash: string | null; usdc: number; at: string | null; url?: string; service?: string }[];
}
interface Payers {
  date: string;
  available: boolean;
  payTo?: string;
  /** All-time external paid calls split by settlement rail (Base vs Solana). */
  byChain?: { chain: string; calls: number; usd: number }[];
  walletCount?: number;
  txCount?: number;
  totalUsdc?: number;
  /** Paid calls attributed to a service. */
  /** All-time, for the wallets that paid on this date — not calls on this date. */
  paidCallCountAllTime?: number;
  wallets?: PayerWallet[];
  /** Our own wallets, counted apart so testing never reads as demand. */
  ownWallets?: { configured: number; walletCount: number; txCount: number; totalUsdc: number; wallets?: PayerWallet[] };
  /** Dust and look-alike (address-poisoning) transfers, never counted. */
  ignored?: { wallet: string; txCount: number; reason: string; imitates?: string }[];
  note?: string;
}

interface SalesRow { service: string; name: string; calls: number; usd: number }
interface SalesSummary {
  since: string | null;
  periods: { day: SalesRow[]; week: SalesRow[]; month: SalesRow[]; all: SalesRow[] };
  daily: { date: string; calls: number; usd: number; services: SalesRow[] }[];
}
type SalesPeriod = "day" | "week" | "month" | "all";
const PERIOD_LABEL: Record<SalesPeriod, string> = { day: "Today", week: "7 days", month: "30 days", all: "All time" };

interface SettlementRow {
  at: string;
  service: string;
  serviceName: string;
  price: string;
  payer: string;
  tx: string;
  network: string;
  rail: "x402" | "onchain" | "mpp";
  ours: boolean;
  txUrl: string;
  payerUrl: string | null;
}

function timeAgo(t: number): string {
  const s = Math.max(0, Math.floor((Date.now() - t) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

const CHAIN_NAMES: Record<string, string> = {
  "eip155:8453": "Base", "eip155:42161": "Arbitrum", "eip155:1": "Ethereum", "eip155:10": "Optimism", "eip155:137": "Polygon", "eip155:196": "X Layer", "eip155:4217": "Tempo",
};
const chainName = (n: string) => (n.startsWith("solana:") ? "Solana" : CHAIN_NAMES[n] ?? n);

/** Most sales are under a cent, so cents alone would show them as $0.00. */
const usd3 = (n: number) => `$${n.toFixed(n !== 0 && Math.abs(n) < 0.001 ? 6 : 3)}`;

/** A swap service sells a checked offer. Whether the buyer then sent the swap is a separate transaction we do not see here. */
const isSwapOffer = (service: string) => /(^|-)swap(-quote)?$/.test(service);
const SwapNote = () => (
  <span className="ml-1 text-[10px] text-gray-500" title="This payment bought a checked swap offer. The swap itself is a separate transaction from the buyer's wallet.">
    offer, not a swap
  </span>
);

/** Proof rows shown before "show more": the log holds up to 1000 payments. */
const PROOF_PAGE = 10;
const RECENT_ROWS = 5;

export default function Stats() {
  const [data, setData] = useState<Revenue | null>(null);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const [authed, setAuthed] = useState(false);
  // Recent activity defaults to real users only (hide bots + free-tier previews).
  const [showAllActivity, setShowAllActivity] = useState(false);
  // Paying-wallets-by-date drill-down.
  const today = new Date().toISOString().slice(0, 10);
  const [payersDate, setPayersDate] = useState(today);
  const [payers, setPayers] = useState<Payers | null>(null);
  const [payersLoading, setPayersLoading] = useState(false);
  const [openWallet, setOpenWallet] = useState<string | null>(null);
  // Who bought what: settlement log with on-chain proof links.
  const [settled, setSettled] = useState<SettlementRow[] | null>(null);
  const [settledFailed, setSettledFailed] = useState(false);
  const [salesFailed, setSalesFailed] = useState(false);
  const [settledOursHidden, setSettledOursHidden] = useState(true);
  const [proofLimit, setProofLimit] = useState(PROOF_PAGE);
  const [allRecent, setAllRecent] = useState(false);

  // The onchain payment lists only know the USDC transfer; the settlement log
  // knows which service it bought. Join them on the tx hash.
  const serviceByTx = new Map<string, string>();
  for (const r of settled ?? []) if (r.tx) serviceByTx.set(r.tx.toLowerCase(), (r.serviceName || r.service) + (isSwapOffer(r.service) ? " (offer)" : ""));
  const serviceFor = (tx: string | null) => (tx ? serviceByTx.get(tx.toLowerCase()) : undefined);

  // The log keeps the newest 1000 payments, so its first day comes from the data, not from a fixed date.
  const logSince = settled?.length ? settled.reduce((m, r) => (r.at < m ? r.at : m), settled[0].at).slice(0, 10) : null;

  // Sales by service: which services sell, per period, with a 30-day trend.
  const [sales, setSales] = useState<SalesSummary | null>(null);
  const [salesPeriod, setSalesPeriod] = useState<SalesPeriod>("week");
  const [salesOurs, setSalesOurs] = useState(false);
  const [hoverDay, setHoverDay] = useState<number | null>(null);
  async function loadSales(tok: string, ours: boolean) {
    try {
      const r = await fetch(`/api/settlements/summary${ours ? "?ours=1" : ""}`, { headers: { "x-stats-token": tok } });
      if (!r.ok) throw new Error();
      setSales((await r.json()) as SalesSummary);
      setSalesFailed(false);
    } catch {
      setSales(null);
      setSalesFailed(true);
    }
  }

  async function loadSettled(tok: string) {
    try {
      const r = await fetch(`/api/settlements?limit=1000`, { headers: { "x-stats-token": tok } });
      if (!r.ok) throw new Error();
      const rows = ((await r.json()) as { settlements: SettlementRow[] }).settlements;
      // The log has held sales since December 2026: no rows at all means it could not be read.
      if (!rows.length) throw new Error();
      setSettled(rows);
      setSettledFailed(false);
    } catch {
      setSettled(null);
      setSettledFailed(true);
    }
  }

  async function loadPayers(date: string, tok: string) {
    setPayersLoading(true);
    try {
      const r = await fetch(`/api/payers?date=${date}`, { headers: { "x-stats-token": tok } });
      if (r.ok) setPayers(await r.json());
      else setPayers(null);
    } catch {
      setPayers(null);
    } finally {
      setPayersLoading(false);
    }
  }

  async function load(tok: string) {
    setLoading(true);
    setError(null);
    try {
      const r = await fetch(`/api/revenue`, { headers: { "x-stats-token": tok } });
      const j = await r.json();
      if (r.status === 401) {
        try {
          localStorage.removeItem("x402_stats_token");
        } catch {
          /* ignore */
        }
        throw new Error("Wrong password.");
      }
      if (!r.ok) throw new Error(j.error || j.note || "Failed to load");
      setData(j);
      setAuthed(true);
      // usage analytics (best-effort)
      try {
        const ur = await fetch(`/api/usage`, { headers: { "x-stats-token": tok } });
        if (ur.ok) {
          const next = (await ur.json()) as Usage;
          // Don't let a degraded refresh (KV was slow) wipe good numbers we
          // already have — keep the last coherent snapshot instead of flashing 0.
          setUsage((prev) => (next.degraded && prev && !prev.degraded ? prev : next));
        }
      } catch {
        /* ignore */
      }
      loadPayers(payersDate, tok);
      loadSettled(tok);
      loadSales(tok, salesOurs);
      try {
        localStorage.setItem("x402_stats_token", tok);
      } catch {
        /* ignore */
      }
    } catch (e) {
      setAuthed(false);
      setError(e instanceof Error ? e.message : "Failed to load");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let saved = "";
    try {
      saved = localStorage.getItem("x402_stats_token") || "";
    } catch {
      /* ignore */
    }
    if (saved) {
      setToken(saved);
      load(saved);
    }
  }, []);

  // Locked gate — owner enters the STATS_TOKEN password.
  if (!authed) {
    return (
      <div className="mx-auto mt-10 flex max-w-md flex-col gap-4">
        <span className="pill w-fit">🔒 Private</span>
        <h1 className="text-2xl font-bold tracking-tight">Revenue dashboard</h1>
        <p className="text-sm text-gray-400">
          Owner only. Enter the access password (the <code className="codechip">STATS_TOKEN</code> you
          set in the environment).
        </p>
        <input
          type="password"
          className="rounded-lg border border-base-line bg-black/40 px-3 py-2.5 text-sm outline-none focus:border-base-blue"
          placeholder="Access password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && token && load(token)}
        />
        <button className="btn-primary" onClick={() => token && load(token)} disabled={loading || !token}>
          {loading ? "Checking…" : "Unlock"}
        </button>
        {error && (
          <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {error}
          </div>
        )}
      </div>
    );
  }

  function load0() {
    load(token);
  }

  const incident = data?.openIncident;
  const owed = data?.unpaidRefunds;

  return (
    <div className="flex flex-col gap-8">
      {/* Anything here needs a human. It is deliberately the first thing on the
          page and deliberately loud — the last outage took eleven AI endpoints
          down for hours and was found by a call that happened to fail. */}
      {incident && (
        <section className="rounded-xl border border-red-500/40 bg-red-500/10 p-4">
          <div className="flex items-baseline justify-between gap-3">
            <span className="font-semibold text-red-300">⚠ Needs your attention — {incident.kind}</span>
            <span className="text-xs text-red-300/70">
              since {new Date(incident.since).toLocaleString()}
            </span>
          </div>
          <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-red-100/90">{incident.text}</p>
        </section>
      )}
      {owed && owed.count > 0 && (
        <section className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4">
          <span className="font-semibold text-amber-300">⚠ {owed.count} refund(s) we owe and could not pay</span>
          <p className="mt-1 text-sm text-amber-100/90">
            ${(owed.cents / 100).toFixed(2)} total. KV was unreachable when a failed call needed
            refunding, so the credit was never returned.
          </p>
        </section>
      )}
      <section className="flex flex-col gap-2">
        <span className="pill w-fit">💰 Revenue</span>
        <h1 className="text-3xl font-bold tracking-tight">Your earnings, onchain</h1>
        <p className="max-w-2xl text-sm leading-relaxed text-gray-400">
          The first panels show USDC that reached your seller wallet on Base in the last day, read from the
          chain. Sales on Solana and other chains are in the panels further down, from our settlement log.
        </p>
      </section>

      <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {/* Sold, not merely received. This tile used to show every USDC that
            reached the wallet: on 2026-09-14 bridging funds off Base reported
            $8.89 of income — 5 sent from our own buyer wallet and 3.89 delivered
            by the bridge's solver — with nothing bought. An x402 settlement is
            EIP-3009 and says so in the transaction; anything else that arrives
            is a balance change. */}
        <div className="card p-5">
          <div className="label">Settled by customers</div>
          <div className="mt-1 font-mono text-2xl font-bold text-emerald-300">
            {!data ? "—" : data.rpcLimited ? "—" : `$${data.settledUsdc ?? data.totalUsdc}`}
          </div>
          <div className="text-[11px] text-gray-500">
            {data?.rpcLimited
              ? "RPC rate-limited — see BaseScan"
              : `x402 · ${data?.settledCount ?? 0} payment${(data?.settledCount ?? 0) === 1 ? "" : "s"} · last ${data?.window ?? "24 hours"} · Base`}
          </div>
          {!data?.rpcLimited && (data?.ownCount ?? 0) > 0 && (
            <div className="mt-1 text-[11px] text-gray-500">
              Not counted: ${data?.ownUsdc} from our own wallets ({data?.ownCount} payment{data?.ownCount === 1 ? "" : "s"})
            </div>
          )}
          {!data?.rpcLimited && (data?.nonSettlementCount ?? 0) > 0 && (
            <div className="mt-2 border-t border-base-line pt-2 text-[11px] text-amber-300/80">
              + ${data?.nonSettlementUsdc} arrived without a sale ({data?.nonSettlementCount} transfer
              {(data?.nonSettlementCount ?? 0) === 1 ? "" : "s"}) — bridges, refunds or dust. Not revenue.
            </div>
          )}
        </div>

        {/* Discovery is not free: the keepalive settles real payments into this
            wallet to keep listings inside the Bazaar's rolling window, which
            means part of "revenue" is our own money going in a circle. This is
            the only place the two sit side by side. */}
        {data?.keepalive && (
          <div className="card p-5 sm:col-span-2">
            <div className="label">Outside demand, with our own circulation removed</div>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-6 gap-y-1">
              <div>
                <span className="font-mono text-2xl font-bold text-gray-400">
                  ${data.keepalive.circulatedUsd.toFixed(2)}
                </span>
                <span className="ml-1 text-[11px] text-gray-500">
                  circulated (ours, costs nothing) · ${data.keepalive.circulatedUsdPerDay.toFixed(2)}/day
                </span>
              </div>
              <div>
                <span className="font-mono text-2xl font-bold text-emerald-300">
                  ${data.keepalive.externalUsd.toFixed(3)}
                </span>
                <span className="ml-1 text-[11px] text-gray-500">
                  from outside · {data.keepalive.externalCalls} call
                  {data.keepalive.externalCalls === 1 ? "" : "s"} · ${data.keepalive.externalUsdPerDay.toFixed(2)}/day
                </span>
              </div>
              {data.keepalive.externalVsCirculated !== null && (
                <div>
                  <span className="font-mono text-2xl font-bold text-gray-400">
                    {data.keepalive.externalVsCirculated}×
                  </span>
                  <span className="ml-1 text-[11px] text-gray-500">
                    outside vs our own traffic — scale, not return
                  </span>
                </div>
              )}
            </div>
            <div className="mt-2 text-[11px] leading-relaxed text-gray-500">
              {data.keepalive.settlements} keepalive settlement
              {data.keepalive.settlements === 1 ? "" : "s"} over {data.keepalive.days} day
              {data.keepalive.days === 1 ? "" : "s"}
              {data.keepalive.since ? ` since ${data.keepalive.since.slice(0, 10)}` : ""}. External is
              what other wallets paid, on every chain.
            </div>
            <div className="mt-2 border-t border-base-line pt-2 text-[11px] leading-relaxed text-gray-400">
              {data.keepalive.verdict}
            </div>
          </div>
        )}
        <div className="card p-5">
          <div className="label">Payments</div>
          <div className="mt-1 font-mono text-2xl font-bold">{!data ? "—" : data.rpcLimited ? "—" : data.count}</div>
          <div className="text-[11px] text-gray-500">
            {data?.rpcLimited ? "couldn't read chain this refresh" : `all incoming USDC on Base, ours included · last ${data?.window ?? "24 hours"}`}
          </div>
        </div>
        <div className="card p-5">
          <div className="label">Seller wallet</div>
          <div className="mt-1 font-mono text-sm">{short(data?.payTo ?? "")}</div>
          {data?.payTo && (
            <a
              className="text-[11px] text-sky-400 hover:underline"
              href={BASESCAN_TOKENTX(data.payTo)}
              target="_blank"
              rel="noreferrer"
            >
              Full history on BaseScan ↗
            </a>
          )}
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Recent payments</h2>
          <button className="btn-ghost !px-3 !py-1.5 !text-xs" onClick={load0}>
            Refresh
          </button>
        </div>

        {loading && <div className="card animate-pulse px-4 py-8 text-center text-sm text-gray-500">Reading chain…</div>}
        {error && (
          <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">{error}</div>
        )}
        {data?.rpcLimited && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
            {data.note}
          </div>
        )}

        {data && !loading && data.payments.length === 0 && !data.rpcLimited && (
          <div className="card px-4 py-8 text-center text-sm text-gray-500">
            No payments in this window yet. When agents call your paid endpoints, USDC lands here —
            and on{" "}
            {data.payTo && (
              <a className="text-sky-400 hover:underline" href={BASESCAN_TOKENTX(data.payTo)} target="_blank" rel="noreferrer">
                BaseScan
              </a>
            )}
            .
          </div>
        )}

        {data && data.payments.length > 0 && (
          <div className="card divide-y divide-base-line/60">
            {(allRecent ? data.payments : data.payments.slice(0, RECENT_ROWS)).map((p, i) => (
              <div key={p.txHash + i} className="flex items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <div className="text-sm">
                    from <span className="font-mono">{short(p.from)}</span>
                    {p.ours && <span className="ml-1 text-[10px] text-amber-300/70">ours</span>}
                    {p.at && <span className="ml-2 text-[11px] text-gray-500">{timeAgo(Date.parse(p.at))}</span>}
                    {serviceFor(p.txHash) && (
                      <span className="ml-2 rounded bg-sky-500/10 px-1.5 py-0.5 text-[11px] text-sky-300">
                        {serviceFor(p.txHash)}
                      </span>
                    )}
                  </div>
                  <a
                    className="truncate font-mono text-[11px] text-sky-400 hover:underline"
                    href={BASESCAN_TX(p.txHash)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {p.txHash.slice(0, 18)}…
                  </a>
                </div>
                <div className="shrink-0 text-right">
                  <div
                    className={`font-mono text-sm font-bold ${
                      p.isSettlement === false || p.ours ? "text-gray-400" : "text-emerald-300"
                    }`}
                  >
                    ${p.amountUsdc}
                  </div>
                  {p.isSettlement === false && (
                    <div className="text-[10px] text-amber-300/70" title="Money arrived, but nobody bought anything">
                      {p.method === "transfer" ? "sent by hand" : p.method === "transferFrom" ? "pulled in (bridge/DEX)" : p.method === "unknown" ? "type not read yet" : p.method}
                    </div>
                  )}
                </div>
              </div>
            ))}
            {data.payments.length > RECENT_ROWS && (
              <div className="px-4 py-2 text-right">
                <button className="btn-ghost !px-3 !py-1.5 !text-xs" onClick={() => setAllRecent((v) => !v)}>
                  {allRecent ? "Show less" : `Show all ${data.payments.length}`}
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Sales by service</h2>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex rounded-lg border border-base-line p-0.5 text-xs">
              {(Object.keys(PERIOD_LABEL) as SalesPeriod[]).map((k) => (
                <button
                  key={k}
                  onClick={() => setSalesPeriod(k)}
                  className={`rounded-md px-2.5 py-1 ${salesPeriod === k ? "bg-white/10 text-white" : "text-gray-400 hover:text-white"}`}
                >
                  {PERIOD_LABEL[k]}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-2 text-xs text-gray-400">
              <input
                type="checkbox"
                checked={salesOurs}
                onChange={(e) => {
                  setSalesOurs(e.target.checked);
                  loadSales(token, e.target.checked);
                }}
              />
              include our own wallets
            </label>
          </div>
        </div>
        <p className="text-xs text-gray-500">
          Settled payments per service (x402 and the on-chain rail, all chains). Counted from{" "}
          {sales?.since ? sales.since.slice(0, 10) : "the first recorded sale"}; payments before 25 Dec 2026, or made while KV was
          down, are on-chain but not tagged with a service.
        </p>
        {sales === null && <div className="card px-4 py-6 text-center text-sm text-gray-500">{salesFailed ? "Could not read the sales counters. Press Refresh." : "Loading…"}</div>}
        {sales && (() => {
          const rows = sales.periods[salesPeriod];
          const max = Math.max(1, ...rows.map((r) => r.calls));
          const calls = rows.reduce((n, r) => n + r.calls, 0);
          const usd = rows.reduce((n, r) => n + r.usd, 0);
          const dmax = Math.max(1, ...sales.daily.map((d) => d.calls));
          const hd = hoverDay !== null ? sales.daily[hoverDay] : null;
          return (
            <div className="grid gap-3 lg:grid-cols-2">
              <div className="card p-4">
                <div className="flex items-baseline justify-between">
                  <div className="label">{PERIOD_LABEL[salesPeriod]} · by service</div>
                  <div className="font-mono text-xs text-gray-400">
                    {calls} call{calls === 1 ? "" : "s"} · <span className="text-emerald-300">${usd.toFixed(3)}</span>
                  </div>
                </div>
                {rows.length === 0 ? (
                  <p className="mt-4 text-sm text-gray-500">No sales in this period.</p>
                ) : (
                  <ul className="mt-3 flex flex-col gap-2" aria-label="Sales by service">
                    {rows.slice(0, 15).map((r) => (
                      <li key={r.service} className="text-xs" title={`${r.name}: ${r.calls} calls, ${r.usd.toFixed(3)}`}>
                        <div className="mb-1 flex justify-between gap-3">
                          <span className="truncate text-gray-300">{r.name}{isSwapOffer(r.service) && <SwapNote />}</span>
                          <span className="shrink-0 font-mono text-gray-400">
                            {r.calls} · ${r.usd.toFixed(3)}
                          </span>
                        </div>
                        <div className="h-2 w-full rounded bg-white/5">
                          <div className="h-2 rounded bg-sky-400" style={{ width: `${Math.max(2, (r.calls / max) * 100)}%` }} />
                        </div>
                      </li>
                    ))}
                    {rows.length > 15 && <li className="text-[10px] text-gray-500">+{rows.length - 15} more services</li>}
                  </ul>
                )}
              </div>
              <div className="card p-4">
                <div className="flex items-baseline justify-between">
                  <div className="label">Paid calls per day · last 30 days</div>
                  <div className="font-mono text-xs text-gray-400">
                    {hd ? (
                      <>
                        {hd.date}: {hd.calls} · <span className="text-emerald-300">${hd.usd.toFixed(3)}</span>
                      </>
                    ) : (
                      "hover a day"
                    )}
                  </div>
                </div>
                <div className="mt-3 flex h-32 items-end gap-[2px]" onMouseLeave={() => setHoverDay(null)}>
                  {sales.daily.map((d, i) => (
                    <div
                      key={d.date}
                      className="flex h-full flex-1 cursor-default items-end"
                      onMouseEnter={() => setHoverDay(i)}
                      title={`${d.date}: ${d.calls} calls, ${d.usd.toFixed(3)}${d.services.length ? " — " + d.services.slice(0, 3).map((s) => `${s.name} ${s.calls}`).join(", ") : ""}`}
                    >
                      <div
                        className={`w-full rounded-t ${hoverDay === i ? "bg-sky-300" : "bg-sky-400/80"}`}
                        style={{ height: d.calls ? `${Math.max(3, (d.calls / dmax) * 100)}%` : "1px", opacity: d.calls ? 1 : 0.3 }}
                      />
                    </div>
                  ))}
                </div>
                <div className="mt-1 flex justify-between text-[10px] text-gray-500">
                  <span>{sales.daily[0]?.date}</span>
                  <span>{sales.daily[sales.daily.length - 1]?.date}</span>
                </div>
                {hd && hd.services.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {hd.services.map((s) => (
                      <span key={s.service} className="rounded bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-300/90">
                        {s.name} ×{s.calls}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          );
        })()}
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Returning agents</h2>
          <span className="text-[10px] text-gray-500">external wallets only · every chain</span>
        </div>
        <p className="-mt-1 text-xs text-gray-500">
          A first purchase can be a test. A wallet that pays again, above all on a later day, is an agent that kept
          using us: the number that matters most. From the settlement log{logSince ? ` (since ${logSince}, newest 1000 payments, ours included)` : ""}.
        </p>
        {(() => {
          if (settled === null) return <div className="card px-4 py-6 text-center text-sm text-gray-500">{settledFailed ? "Could not read the settlement log. Press Refresh." : "Loading…"}</div>;
          const rb = repeatBuyers(settled);
          if (!rb.buyers) return <div className="card px-4 py-6 text-center text-sm text-gray-500">No external buyers recorded yet.</div>;
          const returning = rb.wallets.filter((w) => w.payments >= 2);
          return (
            <>
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <div className="card p-4">
                  <div className="label">Returning wallets</div>
                  <div className="mt-1 font-mono text-2xl font-bold text-emerald-300">
                    {rb.repeatBuyers}
                    <span className="text-sm text-gray-500"> / {rb.buyers}</span>
                  </div>
                  <div className="mt-1 text-[10px] text-gray-500">paid 2+ times</div>
                </div>
                <div className="card p-4">
                  <div className="label">Repeat rate</div>
                  <div className="mt-1 font-mono text-2xl font-bold">{rb.repeatRatePct}%</div>
                  <div className="mt-1 text-[10px] text-gray-500">of external buyers</div>
                </div>
                <div className="card p-4">
                  <div className="label">Came back another day</div>
                  <div className="mt-1 font-mono text-2xl font-bold text-sky-300">{rb.returnedLaterDay}</div>
                  <div className="mt-1 text-[10px] text-gray-500">paid on 2+ different days</div>
                </div>
                <div className="card p-4">
                  <div className="label">Repeat payments</div>
                  <div className="mt-1 font-mono text-2xl font-bold">
                    {rb.repeatPayments}
                    <span className="text-sm text-gray-500"> / {rb.totalPayments}</span>
                  </div>
                  <div className="mt-1 text-[10px] text-gray-500">2nd+ purchases of all payments</div>
                </div>
              </div>
              {returning.length === 0 ? (
                <div className="card px-4 py-4 text-sm text-gray-400">
                  No wallet has come back yet: all {rb.buyers} external buyer{rb.buyers === 1 ? "" : "s"} paid once.
                </div>
              ) : (
                <div className="card overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="text-[10px] uppercase tracking-wide text-gray-500">
                      <tr>
                        <th className="px-4 py-2 font-medium">Wallet</th>
                        <th className="px-2 py-2 font-medium">Chain</th>
                        <th className="px-2 py-2 text-right font-medium">Payments</th>
                        <th className="px-2 py-2 text-right font-medium">Days</th>
                        <th className="px-2 py-2 font-medium">Services</th>
                        <th className="px-2 py-2 text-right font-medium">Paid</th>
                        <th className="px-4 py-2 font-medium">First → last</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-base-line/40">
                      {returning.map((w) => (
                        <tr key={w.network + w.payer}>
                          <td className="px-4 py-2 font-mono">
                            {w.payerUrl ? (
                              <a className="text-sky-400 hover:underline" href={w.payerUrl} target="_blank" rel="noreferrer">{short(w.payer)}</a>
                            ) : (
                              short(w.payer)
                            )}
                            {w.days >= 2 && <span className="ml-2 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">came back</span>}
                          </td>
                          <td className="px-2 py-2 text-gray-400">{chainName(w.network)}</td>
                          <td className="px-2 py-2 text-right font-mono">{w.payments}×</td>
                          <td className="px-2 py-2 text-right font-mono">{w.days}</td>
                          <td className="max-w-[16rem] truncate px-2 py-2 text-gray-300" title={w.services.map((x) => `${x.name} ×${x.calls}`).join(", ")}>
                            {w.services.map((x) => `${x.name} ×${x.calls}`).join(", ")}
                          </td>
                          <td className="px-2 py-2 text-right font-mono text-emerald-300/90">${w.usd.toFixed(3)}</td>
                          <td className="whitespace-nowrap px-4 py-2 text-gray-500">
                            {w.firstAt.slice(5, 10)} → {w.lastAt.slice(5, 10)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          );
        })()}
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Who bought what — on-chain proofs</h2>
          <label className="flex items-center gap-2 text-xs text-gray-400">
            <input
              type="checkbox"
              checked={settledOursHidden}
              onChange={(e) => {
                setSettledOursHidden(e.target.checked);
                setProofLimit(PROOF_PAGE);
              }}
            />
            hide our own wallets
          </label>
        </div>
        <p className="text-xs text-gray-500">
          Every settled payment{logSince ? ` since ${logSince}` : ""}: the paying wallet, the service it bought and the settlement transaction. Click a
          transaction to check it on the explorer.
        </p>
        {settled === null && <div className="card px-4 py-6 text-center text-sm text-gray-500">{settledFailed ? "Could not read the settlement log. Press Refresh." : "Loading…"}</div>}
        {settled && (() => {
          const rows = settled.filter((s) => !(settledOursHidden && s.ours));
          if (!rows.length) return <div className="card px-4 py-6 text-center text-sm text-gray-500">No settlements recorded yet.</div>;
          return (
            <div className="card overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="text-gray-400">
                  <tr>
                    <th className="px-3 py-2">When</th>
                    <th className="px-3 py-2">Wallet</th>
                    <th className="px-3 py-2">Service</th>
                    <th className="px-3 py-2 text-right">Paid</th>
                    <th className="px-3 py-2">Chain</th>
                    <th className="px-3 py-2">Proof (tx)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-base-line/60">
                  {rows.slice(0, proofLimit).map((s) => (
                    <tr key={s.tx}>
                      <td className="whitespace-nowrap px-3 py-2 text-gray-400" title={s.at}>{timeAgo(Date.parse(s.at))}</td>
                      <td className="px-3 py-2 font-mono">
                        {s.payerUrl ? (
                          <a className="text-sky-400 hover:underline" href={s.payerUrl} target="_blank" rel="noreferrer">{short(s.payer)}</a>
                        ) : "—"}
                        {s.ours && <span className="ml-1 text-[10px] text-amber-300/70">ours</span>}
                      </td>
                      <td className="px-3 py-2">{s.serviceName || s.service}{isSwapOffer(s.service) && <SwapNote />}{s.rail === "onchain" && <span className="ml-1 text-[10px] text-gray-500">on-chain rail</span>}</td>
                      <td className="px-3 py-2 text-right font-mono text-emerald-300">{s.price}</td>
                      <td className="px-3 py-2">{chainName(s.network)}</td>
                      <td className="px-3 py-2 font-mono">
                        <a className="text-sky-400 hover:underline" href={s.txUrl} target="_blank" rel="noreferrer">{s.tx.slice(0, 14)}…</a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {rows.length > PROOF_PAGE && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-base-line/60 px-3 py-2 text-xs text-gray-500">
                  <span>
                    {Math.min(proofLimit, rows.length)} of {rows.length} payments, newest first
                  </span>
                  <span className="flex gap-2">
                    {proofLimit > PROOF_PAGE && (
                      <button className="btn-ghost !px-3 !py-1.5 !text-xs" onClick={() => setProofLimit(PROOF_PAGE)}>
                        Show less
                      </button>
                    )}
                    {proofLimit < rows.length && (
                      <button className="btn-ghost !px-3 !py-1.5 !text-xs" onClick={() => setProofLimit((n) => n + 25)}>
                        Show {Math.min(25, rows.length - proofLimit)} more
                      </button>
                    )}
                  </span>
                </div>
              )}
            </div>
          );
        })()}
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Paying wallets by day</h2>
          <div className="flex items-center gap-2">
            <input
              type="date"
              max={today}
              value={payersDate}
              onChange={(e) => {
                setPayersDate(e.target.value);
                setOpenWallet(null);
                if (e.target.value) loadPayers(e.target.value, token);
              }}
              className="rounded-lg border border-base-line bg-black/40 px-2.5 py-1.5 text-xs outline-none focus:border-base-blue"
            />
            <button className="btn-ghost !px-3 !py-1.5 !text-xs" onClick={() => loadPayers(payersDate, token)}>
              {payersLoading ? "…" : "Load"}
            </button>
          </div>
        </div>

        {payersLoading && (
          <div className="card animate-pulse px-4 py-6 text-center text-sm text-gray-500">Reading chain…</div>
        )}

        {/* Which rail agents pay on — all-time, from the x402 settlement counters
            (captures Solana, which never shows in the Base on-chain figures). */}
        {payers && (payers.byChain?.length ?? 0) > 0 && (
          <div className="card p-4">
            <div className="label">By chain · all time</div>
            <div className="mt-2 flex flex-wrap gap-4">
              {payers.byChain!.map((c) => (
                <div key={c.chain} className="flex items-baseline gap-2">
                  <span className={c.chain === "solana" ? "text-violet-300" : c.chain === "near" ? "text-emerald-300" : "text-sky-300"}>
                    {c.chain === "solana" ? "◎ Solana" : c.chain === "base" ? "⬡ Base" : c.chain === "near" ? "Ⓝ NEAR" : c.chain === "xlayer" ? "X Layer" : c.chain === "tempo" ? "Tempo" : c.chain}
                  </span>
                  <span className="font-mono text-lg font-bold">{c.calls}</span>
                  <span className="text-xs text-gray-500">call{c.calls === 1 ? "" : "s"} · ${c.usd.toFixed(3)}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Gate on whether the chain had ANY payment that day, not on the external
            count — otherwise a day when only our own wallets paid renders nothing
            at all, including the "excluded as ours" line, under a headline saying
            no payments were received. */}
        {payers && payers.available && ((payers.walletCount ?? 0) > 0 || (payers.ownWallets?.walletCount ?? 0) > 0) && (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="card p-4">
                <div className="label">Wallets</div>
                <div className="mt-1 font-mono text-2xl font-bold text-sky-300">{payers.walletCount}</div>
              </div>
              <div className="card p-4">
                <div className="label">Payments</div>
                <div className="mt-1 font-mono text-2xl font-bold">{payers.txCount}</div>
              </div>
              {/* Lifetime, NOT this date: the tally behind it is keyed by wallet
                  with a 120-day window, never by day. Labelled so it cannot be
                  read as "calls on the selected date" beside Payments. */}
              <div className="card p-4">
                <div className="label">Their calls · all time</div>
                <div className="mt-1 font-mono text-2xl font-bold">{payers.paidCallCountAllTime ?? 0}</div>
              </div>
              <div className="card p-4">
                <div className="label">Paid</div>
                <div className="mt-1 font-mono text-2xl font-bold text-emerald-300">{usd3(payers.totalUsdc ?? 0)}</div>
              </div>
            </div>
            {/* Ours settle on chain like anyone's, so they are shown, not hidden —
                just kept out of the four figures above. */}
            {(payers.ownWallets?.walletCount ?? 0) > 0 && (
              <p className="text-[11px] text-gray-500">
                Excluded as ours: {payers.ownWallets!.walletCount} wallet
                {payers.ownWallets!.walletCount === 1 ? "" : "s"}, {payers.ownWallets!.txCount} payment
                {payers.ownWallets!.txCount === 1 ? "" : "s"}, {usd3(payers.ownWallets!.totalUsdc)} —{" "}
                {payers.ownWallets!.wallets?.map((w) => short(w.wallet)).join(", ")}
              </p>
            )}
            {(payers.ignored?.length ?? 0) > 0 && (
              <p className="text-[11px] text-rose-300/80" title="Vanity addresses that copy the start and end of a real wallet and send dust, hoping someone copies them from the history. Never send to an address copied from this list.">
                Ignored (address poisoning / dust, not purchases): {payers.ignored!.length} wallet
                {payers.ignored!.length === 1 ? "" : "s"}, {payers.ignored!.reduce((n, w) => n + w.txCount, 0)} transfer
                {payers.ignored!.reduce((n, w) => n + w.txCount, 0) === 1 ? "" : "s"} —{" "}
                {payers.ignored!.map((w) => short(w.wallet) + (w.imitates ? ` imitates ${short(w.imitates)}` : " dust")).join(", ")}
              </p>
            )}
            {payers.ownWallets?.configured === 1 && (
              <p className="text-[11px] text-amber-400/80">
                Only the seller wallet is registered as ours. Set OWN_WALLETS or OWN_WALLETS_EXTRA (comma-separated) so test and self-buy
                wallets stop counting as demand.
              </p>
            )}
            <div className="card divide-y divide-base-line/60">
              {/* Ours are listed last and tagged, never counted in the figures above. */}
              {[...payers.wallets!, ...(payers.ownWallets?.wallets ?? []).map((w) => ({ ...w, ours: true }))].map((w) => {
                const open = openWallet === w.wallet;
                return (
                  <div key={`${w.chain ?? "base"}:${w.wallet}`}>
                    <button
                      onClick={() => setOpenWallet(open ? null : w.wallet)}
                      className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-white/5"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="text-gray-500">{open ? "▾" : "▸"}</span>
                        <span className={`shrink-0 whitespace-nowrap font-mono text-sm ${w.ours ? "text-gray-500" : ""}`}>{short(w.wallet)}</span>
                        {w.chain && w.chain !== "base" && (
                          <span className="shrink-0 rounded bg-violet-500/15 px-1.5 py-0.5 text-[10px] capitalize text-violet-300">{w.chain}</span>
                        )}
                        {w.ours && <span className="shrink-0 text-[10px] text-amber-300/70">ours</span>}
                        {(() => {
                          // What was bought, visible without opening the row: today's
                          // payments joined to the settlement log, else the lifetime tally.
                          const bought = [...new Set(w.txs.map((t) => t.service ?? serviceFor(t.txHash)).filter(Boolean))] as string[];
                          const names = bought.length ? bought : (w.services ?? []).slice(0, 2).map((x) => x.name);
                          // Two names at most: a wallet that bought ten services must not
                          // squeeze its own address into one character per line.
                          const shown = names.slice(0, 2).join(", ") + (names.length > 2 ? ` +${names.length - 2} more` : "");
                          return names.length ? (
                            <span className="min-w-0 truncate whitespace-nowrap rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-300/90" title={names.join(", ")}>
                              {shown}
                            </span>
                          ) : (
                            <span className="shrink-0 text-[10px] text-gray-600" title="No settlement record for this payment (for example it settled while KV was down)">
                              service not recorded
                            </span>
                          );
                        })()}
                        {w.firstService && (
                          <span className="hidden shrink-0 truncate whitespace-nowrap rounded bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-300/90 sm:inline">
                            first: {w.firstService}
                          </span>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-3 text-xs">
                        <span className="text-gray-500">{w.txCount}×</span>
                        <span className="font-mono font-bold text-emerald-300">{usd3(w.totalUsdc)}</span>
                      </div>
                    </button>
                    {open && (
                      <div className="bg-black/20 px-4 py-2">
                        {/* What this wallet actually buys. The payment alone says
                            someone paid; this says what for, which is the part
                            that tells us whether to build more of it. */}
                        {w.services && w.services.length > 0 ? (
                          <div className="mb-2">
                            {/* The count matters as much as the label. This list is
                                lifetime and the payment row below it is one day, so
                                "6 services" sitting above "1 payment this day" reads
                                as five things delivered unpaid — it did, to the
                                operator, on 2026-09-17. Stating the lifetime paid
                                total makes the two rows reconcile on sight. */}
                            <div className="mb-1 text-[10px] text-gray-500">
                              Everything this wallet has bought — all time, not this day
                              {typeof w.serviceCalls === "number" && (
                                <>
                                  {" "}
                                  · <span className="text-gray-400">{w.serviceCalls} paid call{w.serviceCalls === 1 ? "" : "s"}</span> across{" "}
                                  {w.services.length} service{w.services.length === 1 ? "" : "s"}
                                </>
                              )}
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {w.services.map((s) => (
                                <span key={s.id} className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-300/90">
                                  {s.name} ×{s.calls}
                                </span>
                              ))}
                            </div>
                          </div>
                        ) : w.txs.some((t) => serviceFor(t.txHash)) ? (
                          <p className="mb-2 text-[10px] text-gray-500">
                            Services for these payments come from the settlement log (listed per payment below); no lifetime tally for this wallet yet.
                          </p>
                        ) : (
                          <p className="mb-2 text-[10px] text-gray-500">
                            No service attributed — the settlement predates per-wallet tracking, or it was a direct
                            transfer rather than a paid call.
                          </p>
                        )}
                        <div className="mb-1 flex items-center justify-between text-[10px] text-gray-500">
                          <span>{w.txCount} payment{w.txCount === 1 ? "" : "s"} this day</span>
                          <a className="text-sky-400 hover:underline" href={w.walletUrl ?? BASESCAN_TOKENTX(w.wallet)} target="_blank" rel="noreferrer">
                            wallet on {!w.chain || w.chain === "base" ? "BaseScan" : w.chain === "solana" ? "Solscan" : w.chain === "arbitrum" ? "Arbiscan" : "the explorer"} ↗
                          </a>
                        </div>
                        <div className="divide-y divide-base-line/40">
                          {w.txs.map((t, i) => (
                            <div key={i} className="flex items-center justify-between gap-3 py-1.5 text-xs">
                              <a
                                className="truncate font-mono text-[11px] text-sky-400 hover:underline"
                                href={t.url ?? (t.txHash ? BASESCAN_TX(t.txHash) : "#")}
                                target="_blank"
                                rel="noreferrer"
                              >
                                {t.txHash ? `${t.txHash.slice(0, 18)}…` : "—"}
                              </a>
                              <div className="flex shrink-0 items-center gap-3 text-gray-500">
                                {(t.service ?? serviceFor(t.txHash)) && <span className="text-sky-300">{t.service ?? serviceFor(t.txHash)}</span>}
                                <span className="font-mono text-emerald-300/90">{usd3(t.usdc)}</span>
                                <span>{t.at ? timeAgo(new Date(t.at).getTime()) : "—"}</span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            {payers.note && <p className="text-[10px] text-gray-500">{payers.note}</p>}
          </>
        )}

        {payers && !payersLoading && payers.available && (payers.walletCount ?? 0) === 0 && (
          <div className="card px-4 py-6 text-center text-sm text-gray-500">
            No payments from outside wallets on {payers.date} (UTC).
          </div>
        )}
        {payers && !payers.available && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
            {payers.note}
          </div>
        )}
      </section>

      {usage && (
        <section className="flex flex-col gap-4">
          <h2 className="text-lg font-semibold">Usage &amp; activity</h2>

          {usage.paused && (
            <div className="rounded-lg border border-base-line/60 bg-black/20 px-3 py-2 text-[11px] text-gray-400">
              Call counting is paused to save database quota, so free calls, visitors and conversion are not shown.
              Sales, credits and swaps are still counted.
            </div>
          )}
          {usage.degraded && !usage.paused && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-300">
              ⚠️ Analytics store was slow to reach this refresh — numbers may be understated. Refresh again in a moment.
            </div>
          )}

          {/* Prepaid credits, on their own. A pack is revenue on the day it sells
              and a liability until it is spent, and neither fact is visible in the
              call counts below — where a credit spend looks like any other paid
              call while revenue stays flat. Drawdown is the number that says
              whether the rail is working: credit sold and never spent is a
              customer who paid once and did not come back. */}
          {usage.credits && usage.credits.packsSold > 0 && (
            <div className="rounded-xl border border-violet-500/30 bg-violet-500/5 p-4">
              <div className="mb-3 flex items-baseline gap-2">
                <span className="pill">🎟️ Prepaid credits</span>
                <span className="text-[10px] text-gray-500">
                  bought up front, spent per call — no settlement, no money moving at call time
                </span>
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div>
                  <div className="label">Packs sold</div>
                  <div className="mt-1 font-mono text-2xl font-bold">{usage.credits.packsSold}</div>
                  <div className="text-[10px] text-gray-500">${usage.credits.paidUsd.toFixed(2)} taken</div>
                </div>
                <div>
                  <div className="label">Credit issued</div>
                  <div className="mt-1 font-mono text-2xl font-bold">${usage.credits.creditedUsd.toFixed(2)}</div>
                  <div className="text-[10px] text-gray-500">
                    {usage.credits.creditedUsd > usage.credits.paidUsd
                      ? `incl. $${(usage.credits.creditedUsd - usage.credits.paidUsd).toFixed(2)} prepay bonus`
                      : "no bonus at this tier"}
                  </div>
                </div>
                <div>
                  <div className="label">Drawn down</div>
                  <div className="mt-1 font-mono text-2xl font-bold text-emerald-300">
                    ${usage.credits.spentUsd.toFixed(2)}
                  </div>
                  <div className="text-[10px] text-gray-500">
                    {usage.credits.spentCalls} call{usage.credits.spentCalls === 1 ? "" : "s"} ·{" "}
                    {usage.credits.drawdownPct}% of issued
                  </div>
                </div>
                <div>
                  <div className="label">Outstanding</div>
                  <div className="mt-1 font-mono text-2xl font-bold text-amber-300">
                    ${usage.credits.outstandingUsd.toFixed(2)}
                  </div>
                  <div className="text-[10px] text-gray-500">paid for, not yet used — owed as service</div>
                </div>
              </div>
            </div>
          )}

          {/* NEAR: packs bought with NEAR-side funds via NEAR Intents. These packs are
              also inside the prepaid totals above; this panel says which of them
              came from NEAR — the demand signal the NEAR plan waits on. */}
          {usage.nearCredits && (usage.nearCredits.enabled || usage.nearCredits.quotes > 0) && (
            <div className="rounded-xl border border-teal-500/30 bg-teal-500/5 p-4">
              <div className="mb-3 flex items-baseline gap-2">
                <span className="pill">Ⓝ NEAR</span>
                <span className="text-[10px] text-gray-500">
                  credit packs paid from NEAR via NEAR Intents — settled to you as USDC on Base
                </span>
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div>
                  <div className="label">Packs sold</div>
                  <div className="mt-1 font-mono text-2xl font-bold">{usage.nearCredits.packsSold}</div>
                </div>
                <div>
                  <div className="label">Received</div>
                  <div className="mt-1 font-mono text-2xl font-bold text-emerald-300">
                    ${usage.nearCredits.paidUsd.toFixed(2)}
                  </div>
                  <div className="text-[10px] text-gray-500">USDC on Base</div>
                </div>
                <div>
                  <div className="label">Quotes</div>
                  <div className="mt-1 font-mono text-2xl font-bold">{usage.nearCredits.quotes}</div>
                  <div className="text-[10px] text-gray-500">deposit addresses handed out</div>
                </div>
                <div>
                  <div className="label">Conversion</div>
                  <div className="mt-1 font-mono text-2xl font-bold">{usage.nearCredits.conversionPct}%</div>
                  <div className="text-[10px] text-gray-500">quotes that became a paid pack</div>
                </div>
              </div>
              {usage.nearCredits.open && usage.nearCredits.open.unclaimed.length > 0 && (
                <div className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-[11px] text-amber-200">
                  <div className="font-semibold">
                    Paid, not yet claimed: {usage.nearCredits.open.unclaimed.length} order
                    {usage.nearCredits.open.unclaimed.length === 1 ? "" : "s"} · ${usage.nearCredits.open.unclaimedUsd.toFixed(2)}
                  </div>
                  <div className="mt-1 text-amber-200/80">
                    The swap settled and the USDC reached you, but the buyer never fetched their credit token, so no
                    pack is booked above. They can still claim it with their order secret until the date shown.
                  </div>
                  {usage.nearCredits.open.unclaimed.map((o) => (
                    <div key={o.orderId} className="mt-1 font-mono">
                      ${o.usd.toFixed(2)} · order {o.orderId} · paid {new Date(o.createdAt).toLocaleDateString()} ·
                      claimable until {new Date(o.claimableUntil).toLocaleDateString()}
                    </div>
                  ))}
                </div>
              )}
              {usage.nearCredits.open && usage.nearCredits.open.inFlight > 0 && (
                <div className="mt-2 text-[10px] text-gray-500">
                  {usage.nearCredits.open.inFlight} order{usage.nearCredits.open.inFlight === 1 ? "" : "s"} awaiting deposit or
                  settling
                </div>
              )}
              {usage.nearCredits.recent && usage.nearCredits.recent.length > 0 && (
                <div className="mt-4 flex flex-col gap-1">
                  <div className="label">Latest NEAR sales</div>
                  {usage.nearCredits.recent.map((r) => (
                    <div key={r.orderId} className="flex flex-wrap items-center gap-x-3 text-[11px] text-gray-400">
                      <span className="font-mono text-gray-300">{new Date(r.t).toLocaleString()}</span>
                      <span className="font-mono text-emerald-300">${r.usd.toFixed(2)}</span>
                      <span>→ ${r.creditsUsd.toFixed(2)} credit</span>
                      {r.tx && (
                        <a
                          className="text-sky-400 hover:underline"
                          href={`https://basescan.org/tx/${r.tx}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          tx ↗
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* NEAR swaps: the distribution fee is the only revenue here that grows with
              volume instead of calls. "Earned" is read on-chain from the fee account. */}
          {/* Base swaps (0x): the fee lands in the fee wallet inside each swap tx, so this
              counts quotes and what they would earn; the wallet's USDC history is the truth. */}
          {usage.nearSwaps?.base && (usage.nearSwaps.base.feeBps > 0 || usage.nearSwaps.base.quotes > 0) && (
            <div className="rounded-xl border border-sky-500/30 bg-sky-500/5 p-4">
              <div className="mb-3 flex flex-wrap items-baseline gap-2">
                <span className="pill">🔁 Base swaps</span>
                <span className="text-[10px] text-gray-500">
                  {usage.nearSwaps.base.feeBps > 0
                    ? `fee ${usage.nearSwaps.base.feeBps} bps, paid to your wallet inside each swap (0x takes its own on top)`
                    : "integrator fee is off — set BASE_SWAP_FEE_BPS"}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <div>
                  <div className="label">Swaps quoted</div>
                  <div className="mt-1 font-mono text-2xl font-bold">{usage.nearSwaps.base.quotes}</div>
                </div>
                <div>
                  <div className="label">Stablecoin volume quoted</div>
                  <div className="mt-1 font-mono text-2xl font-bold">${usage.nearSwaps.base.quotedUsd.toFixed(2)}</div>
                </div>
                <div>
                  <div className="label">Fee if all were sent</div>
                  <div className="mt-1 font-mono text-2xl font-bold text-emerald-300">${usage.nearSwaps.base.feeIfAllSentUsd.toFixed(4)}</div>
                  <div className="text-[10px] text-gray-500">real fees: the fee wallet&apos;s USDC history on BaseScan</div>
                </div>
              </div>
              {usage.nearSwaps.base.recent.length > 0 && (
                <div className="mt-4 flex flex-col gap-1">
                  <div className="label">Latest Base quotes</div>
                  {usage.nearSwaps.base.recent.map((r, i) => (
                    <div key={`${r.t}-${i}`} className="flex flex-wrap items-center gap-x-3 text-[11px] text-gray-400">
                      <span className="font-mono text-gray-300">{new Date(r.t).toLocaleString()}</span>
                      <span>
                        {r.amount} {r.sell} → {r.buy}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {usage.nearSwaps && (usage.nearSwaps.feeOn || usage.nearSwaps.quotes > 0) && (
            <div className="rounded-xl border border-teal-500/30 bg-teal-500/5 p-4">
              <div className="mb-3 flex flex-wrap items-baseline gap-2">
                <span className="pill">🔁 NEAR swaps</span>
                <span className="text-[10px] text-gray-500">
                  {usage.nearSwaps.feeOn
                    ? `fee ${usage.nearSwaps.feeBps} bps: the swapper pays ${usage.nearSwaps.userPaysPct}%, you keep ${usage.nearSwaps.weKeepPct}% (1Click keeps half)`
                    : "distribution fee is off — set NEAR_INTENTS_FEE_RECIPIENT and NEAR_INTENTS_FEE_BPS"}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div>
                  <div className="label">Earned</div>
                  <div className="mt-1 font-mono text-2xl font-bold text-emerald-300">
                    {usage.nearSwaps.earned ? `$${usage.nearSwaps.earned.totalUsd.toFixed(4)}` : "—"}
                  </div>
                  <div className="text-[10px] text-gray-500">in your NEAR Intents balance</div>
                </div>
                <div>
                  <div className="label">Swaps quoted</div>
                  <div className="mt-1 font-mono text-2xl font-bold">{usage.nearSwaps.quotes}</div>
                  <div className="text-[10px] text-gray-500">${usage.nearSwaps.quotedUsd.toFixed(2)} offered</div>
                </div>
                <div>
                  <div className="label">Completed (recent)</div>
                  <div className="mt-1 font-mono text-2xl font-bold">{usage.nearSwaps.completedRecent}</div>
                  <div className="text-[10px] text-gray-500">${usage.nearSwaps.completedRecentUsd.toFixed(2)} volume</div>
                </div>
                <div>
                  <div className="label">Fee on those</div>
                  <div className="mt-1 font-mono text-2xl font-bold">${usage.nearSwaps.estFeeRecentUsd.toFixed(4)}</div>
                  <div className="text-[10px] text-gray-500">your share, estimated</div>
                </div>
              </div>
              {usage.nearSwaps.earned && usage.nearSwaps.earned.balances.length > 0 && (
                <div className="mt-3 text-[11px] text-gray-400">
                  Held for you in NEAR Intents:{" "}
                  {usage.nearSwaps.earned.balances.map((b) => `${b.amount} ${b.symbol}`).join(" · ")} — withdraw at
                  near-intents.org with the fee account's wallet.
                </div>
              )}
              {usage.nearSwaps.recent.length > 0 && (
                <div className="mt-4 flex flex-col gap-1">
                  <div className="label">Latest swaps</div>
                  {usage.nearSwaps.recent.map((r) => (
                    <div key={r.dep} className="flex flex-wrap items-center gap-x-3 text-[11px] text-gray-400">
                      <span className="font-mono text-gray-300">{new Date(r.t).toLocaleString()}</span>
                      <span>
                        {r.from} → {r.to}
                      </span>
                      <span className="font-mono">{r.usd !== null ? `$${r.usd.toFixed(2)}` : ""}</span>
                      <span className={r.status === "SUCCESS" ? "text-emerald-300" : "text-gray-500"}>{r.status}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {!usage.paused && (<>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="card p-4">
              <div className="label">Total calls</div>
              <div className="mt-1 font-mono text-2xl font-bold">{usage.totalCalls}</div>
              <div className="text-[10px] text-gray-500">
                {usage.totalCalls > 0 ? ((usage.totalPaid / usage.totalCalls) * 100).toFixed(1) : "0"}% paid
                {typeof usage.perTotalCalls === "number" && usage.perTotalCalls !== usage.totalCalls
                  ? ` · ${usage.perTotalCalls} on current services`
                  : ""}
              </div>
            </div>
            <div className="card p-4">
              <div className="label">Est. revenue</div>
              <div className="mt-1 font-mono text-2xl font-bold text-emerald-300">
                ${(usage.totalRevenue ?? 0).toFixed(2)}
              </div>
              <div className="text-[10px] text-gray-500">
                {usage.totalPaid} paid · {usage.paidToday ?? 0} today · {usage.payersToday ?? 0} 👛 wallet{(usage.payersToday ?? 0) === 1 ? "" : "s"}
              </div>
            </div>
            <div className="card p-4">
              <div className="label">Real visitors today</div>
              <div className="mt-1 font-mono text-2xl font-bold text-sky-300">
                {usage.externalSourcesToday ?? usage.sourcesToday}
              </div>
              <div className="text-[10px] text-gray-500">excl. you &amp; bots</div>
            </div>
            <div className="card p-4">
              <div className="label">Sources today</div>
              <div className="mt-1 font-mono text-2xl font-bold">{usage.sourcesToday}</div>
              <div className="text-[10px] text-gray-500">
                all · {usage.botSourcesToday ?? 0} bots
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-base-line/60 bg-black/20 px-3 py-2 text-[11px] text-gray-400">
            {usage.totalPaid > 0
              ? "Paid calls here include our own tests and credit spends. For outside demand, see Returning agents above."
              : (usage.externalSourcesToday ?? 0) > 0
                ? `👀 ${usage.externalSourcesToday} real visitor${(usage.externalSourcesToday ?? 0) > 1 ? "s" : ""} today (not you, not bots) tried it for free. Real interest — watch 'Paid' next.`
                : "🧪 Today's traffic is just you / bots / crons. Share the link + outreach to get real visitors."}
          </div>
          {usage.youSource && (
            <p className="text-[10px] text-gray-500">
              You (this device) ={" "}
              <span className="font-mono text-gray-300">{usage.youSource}</span> · calls from this src
              are marked <span className="text-amber-300">you</span> below. Add other devices via the{" "}
              <span className="font-mono">OWNER_SOURCES</span> env to exclude them from “real visitors”.
            </p>
          )}

          {usage.recent.length > 0 && (
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <div className="label">Recent activity{showAllActivity ? "" : " · real users only"}</div>
                <button
                  onClick={() => setShowAllActivity((v) => !v)}
                  className="text-[10px] text-sky-400 hover:underline"
                >
                  {showAllActivity ? "hide bots & previews" : "show all"}
                </button>
              </div>
              <div className="card max-h-64 divide-y divide-base-line/60 overflow-auto">
                {(showAllActivity ? usage.recent : usage.recent.filter((r) => r.p || (r.k !== "bot" && !r.pv))).map((r, i) => {
                  const isYou =
                    r.src === usage.youSource || (usage.ownerSources ?? []).includes(r.src);
                  const isBot = r.k === "bot";
                  const who = isYou
                    ? { label: "you", cls: "bg-amber-500/15 text-amber-300" }
                    : r.i
                      ? { label: "internal", cls: "bg-violet-500/15 text-violet-300" }
                      : isBot
                        ? { label: "bot", cls: "bg-white/5 text-gray-500" }
                        : { label: "visitor", cls: "bg-sky-500/15 text-sky-300" };
                  return (
                    <div key={i} className="flex items-center justify-between gap-3 px-4 py-2 text-xs">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                            r.p
                              ? "bg-emerald-500/15 text-emerald-300"
                              : r.ch
                                ? "bg-amber-500/15 text-amber-300"
                                : r.pv
                                  ? "bg-sky-500/15 text-sky-300"
                                  : "bg-white/5 text-gray-400"
                          }`}
                          title={r.ch ? "shown the 402 price, walked away" : undefined}
                        >
                          {r.p ? "PAID" : r.ch ? "402⚡" : r.pv ? "preview" : "free"}
                        </span>
                        {r.p && r.pyr && (
                          <span className="shrink-0 font-mono text-[10px] text-emerald-300/70" title={`payer wallet ${r.pyr}`}>
                            👛{r.pyr}
                          </span>
                        )}
                        <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${who.cls}`}>
                          {who.label}
                        </span>
                        <span className="truncate">{r.name ?? r.s}</span>
                        {r.ua && (
                          <span className="shrink-0 rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-gray-400">
                            {r.ua}
                          </span>
                        )}
                        {r.ref && (
                          <span className="shrink-0 truncate text-[10px] text-violet-300/80">
                            ← {r.ref}
                          </span>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-2 text-gray-500">
                        <span className="font-mono">src {r.src}</span>
                        <span>{timeAgo(r.t)}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
              <p className="mt-1 text-[10px] text-gray-500">
                “src” = pseudonymous caller id (hashed IP). Same src across calls = same caller (likely you).
              </p>
            </div>
          )}

          {usage.per.length > 0 && (
            <div>
              <div className="mb-1.5 flex items-baseline justify-between">
                <div className="label">By service</div>
                {typeof usage.totalRevenue === "number" && (
                  <div className="text-xs">
                    <span className="text-gray-500">Est. revenue </span>
                    <span className="font-mono font-bold text-emerald-300">${usage.totalRevenue.toFixed(2)}</span>
                  </div>
                )}
              </div>
              <div className="card divide-y divide-base-line/60">
                {usage.per.map((r) => {
                  // "free" = genuine free FULL calls only. total counts every
                  // logged event (paid + 402-challenge + preview + internal +
                  // free), so challenge/preview must be subtracted too or they'd
                  // be shown twice (as ⚡/👁 AND folded into f) and the pills
                  // wouldn't sum to the total on the right.
                  const free = Math.max(0, r.total - r.paid - (r.internal ?? 0) - (r.preview ?? 0) - (r.challenge ?? 0));
                  const conv = r.conversionPct ?? 0;
                  const convCls =
                    conv >= 20 ? "text-emerald-300" : conv >= 5 ? "text-amber-300" : "text-gray-500";
                  const chPct = r.challengePaidPct ?? 0;
                  return (
                    <div key={r.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                      <div className="min-w-0 flex-1 truncate text-sm">{r.name}</div>
                      <div className="flex shrink-0 items-center gap-2.5 text-xs">
                        {r.revenue ? (
                          <span className="font-mono font-semibold text-emerald-300">${r.revenue.toFixed(2)}</span>
                        ) : null}
                        <span className={`w-10 text-right font-mono ${convCls}`} title="conversion: paid ÷ external calls">
                          {conv}%
                        </span>
                        {r.challenge ? (
                          <span
                            className="font-mono text-amber-300/80"
                            title={`shown the 402 price ${r.challenge}× · ${chPct}% of those paid`}
                          >
                            {r.challenge}⚡{chPct > 0 ? `·${chPct}%` : ""}
                          </span>
                        ) : null}
                        <span className="text-emerald-300/90">{r.paid}p</span>
                        {r.preview ? <span className="text-sky-300/80">{r.preview}👁</span> : null}
                        <span className="text-gray-500">{free}f</span>
                        {r.internal ? <span className="text-violet-300/70">{r.internal}i</span> : null}
                        <span className="w-8 text-right font-mono font-bold">{r.total}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
              <p className="mt-1 text-[10px] text-gray-500">
                <span className="text-emerald-300">$</span> est. revenue (paid×price) ·{" "}
                <span className="text-emerald-300">%</span> conversion (paid ÷ external) ·{" "}
                <b className="text-amber-300">⚡</b> shown the price (·% = of those, how many paid) ·{" "}
                <b>p</b> paid · <b>👁</b> preview/teaser · <b>f</b> free full call · <b>i</b> internal.{" "}
                ⚡+p+👁+f+i = the total on the right.
              </p>
            </div>
          )}
          </>)}
        </section>
      )}

      <section className="card flex flex-col gap-2 p-5 text-xs text-gray-400">
        <div className="label">Where to see everything</div>
        <p>
          • <strong className="text-gray-200">This page</strong> — incoming USDC on Base from the chain, and every recorded sale with its service.
        </p>
        <p>
          • <strong className="text-gray-200">BaseScan / Solscan</strong> — complete payment history of your wallets.
        </p>
        <p>
          • <strong className="text-gray-200">dashboard.base.org</strong> — Builder Code analytics (x402 traffic attributed to your app).
        </p>
      </section>
    </div>
  );
}
