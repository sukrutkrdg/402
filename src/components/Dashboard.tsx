"use client";

import { useState } from "react";
import { RefreshCw, ScanSearch } from "lucide-react";
import { PageHero } from "@/components/ui/PageHero";

interface Attribution {
  app: string | null;
  wallet: string | null;
  service: string[];
}

interface AttributionResponse {
  hash: string;
  found: boolean;
  attribution: Attribution | null;
  tx: { from: string; to: string | null; blockNumber: string | null };
}

interface PaymentRecord {
  id: string;
  serviceName: string;
  price: string;
  txHash: string;
  appCode: string;
  clientCode: string;
  createdAt: string;
}

const BASESCAN_TX = (h: string) => `https://basescan.org/tx/${h}`;
const CHECKER = "https://buildercode-checker.vercel.app/";

function CodeRow({ k, label, value }: { k: string; label: string; value: string | null }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-[color:var(--line)] py-2 last:border-0">
      <div className="flex items-center gap-2">
        <span className="grid h-6 w-6 place-items-center rounded-md bg-[color:color-mix(in_srgb,var(--accent)_18%,transparent)] font-mono text-xs font-bold text-[color:var(--accent)]">
          {k}
        </span>
        <span className="text-sm page-muted">{label}</span>
      </div>
      {value ? <code className="codechip">{value}</code> : <span className="page-small page-muted">not set</span>}
    </div>
  );
}

export default function Dashboard() {
  const [hash, setHash] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<AttributionResponse | null>(null);
  const [recent, setRecent] = useState<PaymentRecord[]>([]);
  const [recentToken, setRecentToken] = useState("");
  const [recentState, setRecentState] = useState<"locked" | "loading" | "ready" | "error">("locked");
  const [recentError, setRecentError] = useState("");

  async function loadRecent() {
    const token = recentToken.trim();
    if (!token) {
      setRecent([]);
      setRecentState("locked");
      return;
    }
    setRecentState("loading");
    setRecentError("");
    try {
      const r = await fetch("/api/payments", { headers: { "x-stats-token": token } });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "Could not load recent settlements");
      setRecent(j.payments ?? []);
      setRecentState("ready");
    } catch (e) {
      setRecent([]);
      setRecentState("error");
      setRecentError(e instanceof Error ? e.message : "Could not load recent settlements");
    }
  }

  async function lookup(h?: string) {
    const target = (h ?? hash).trim();
    if (!target) return;
    setHash(target);
    setLoading(true);
    setError(null);
    setData(null);
    try {
      const r = await fetch(`/api/attribution?hash=${encodeURIComponent(target)}`);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "Lookup failed");
      setData(j);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Lookup failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex flex-col">
      <PageHero
        icon={ScanSearch}
        eyebrow="Onchain verification"
        title="Attribution Dashboard"
        description="Paste any Base settlement transaction hash. We read its calldata and decode the ERC-8021 Schema 2 Builder Code suffix — the same data the Base dashboard uses to attribute x402 traffic. No database, no trust: it's all onchain."
      />

      <section className="page-panel flex flex-col gap-3">
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            className="page-input flex-1 font-mono"
            placeholder="0x… settlement transaction hash"
            value={hash}
            onChange={(e) => setHash(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && lookup()}
            aria-label="Settlement transaction hash"
          />
          <button className="btn btn-primary" onClick={() => lookup()} disabled={loading}>
            {loading ? "Reading chain…" : "Decode attribution"}
          </button>
        </div>

        {error && <div className="page-panel page-small text-[color:var(--danger)]">{error}</div>}

        {data && (
          <div className="flex flex-col gap-4 rounded-xl border border-[color:var(--line)] bg-[color:color-mix(in_srgb,var(--text)_3%,transparent)] p-4">
            {data.found && data.attribution ? (
              <>
                <div className="flex items-center gap-2 text-sm text-[color:var(--success)]">
                  <span className="h-2 w-2 rounded-full bg-[color:var(--success)]" /> Builder Code suffix found
                </div>
                <div>
                  <CodeRow k="a" label="App (service endpoint)" value={data.attribution.app} />
                  <CodeRow k="w" label="Wallet (facilitator)" value={data.attribution.wallet} />
                  <CodeRow k="s" label="Service (client)" value={data.attribution.service.length ? data.attribution.service.join(", ") : null} />
                </div>
              </>
            ) : (
              <div className="text-sm text-[color:var(--warning)]">
                No ERC-8021 Builder Code suffix found in this transaction&apos;s calldata.
              </div>
            )}
            <div className="flex flex-wrap gap-x-4 gap-y-1 page-small page-muted">
              <span>from <span className="font-mono text-[color:var(--text)]">{data.tx.from}</span></span>
              {data.tx.blockNumber && <span>block {data.tx.blockNumber}</span>}
              <a className="page-link" href={BASESCAN_TX(data.hash)} target="_blank" rel="noreferrer">BaseScan ↗</a>
              <a className="page-link" href={CHECKER} target="_blank" rel="noreferrer">Coinbase checker ↗</a>
            </div>
          </div>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="page-section-title">Recent settlements</h2>
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void loadRecent();
            }}
          >
            <label className="sr-only" htmlFor="stats-token">Owner stats token</label>
            <input
              id="stats-token"
              type="password"
              autoComplete="off"
              className="page-input w-48 font-mono"
              placeholder="Owner stats token"
              value={recentToken}
              onChange={(event) => setRecentToken(event.target.value)}
            />
            <button className="btn btn-secondary btn-sm" type="submit" disabled={recentState === "loading" || !recentToken.trim()}>
              <RefreshCw size={13} aria-hidden="true" /> {recentState === "loading" ? "Loading…" : "Load recent"}
            </button>
            {recentState === "ready" && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setRecentToken("");
                  setRecent([]);
                  setRecentState("locked");
                }}
              >
                Clear
              </button>
            )}
          </form>
        </div>
        {recentState === "locked" && (
          <div className="page-panel px-4 py-8 text-center page-small page-muted">
            Recent settlements are owner-only. Enter the <code className="codechip">STATS_TOKEN</code> to load them.
          </div>
        )}
        {recentState === "error" && (
          <div className="page-panel px-4 py-8 text-center page-small text-[color:var(--danger)]">
            {recentError || "Could not load recent settlements."}
          </div>
        )}
        {recentState === "ready" && recent.length === 0 && (
          <div className="page-panel px-4 py-8 text-center page-small page-muted">
            No payments yet. Buy something in the{" "}
            <a className="page-link" href="/">marketplace</a>
            {" "}to see it appear here.
          </div>
        )}
        {recentState === "ready" && recent.length > 0 && (
          <div className="page-panel divide-y divide-[color:var(--line)]">
            {recent.map((p) => (
              <button
                key={p.id}
                onClick={() => lookup(p.txHash)}
                className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-[color:color-mix(in_srgb,var(--text)_4%,transparent)]"
              >
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium">{p.serviceName}</div>
                  <div className="truncate font-mono text-[11px] page-muted">{p.txHash}</div>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <code className="codechip hidden sm:inline">{p.appCode}</code>
                  <span className="font-mono text-xs text-[color:var(--success)]">{p.price}</span>
                </div>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
