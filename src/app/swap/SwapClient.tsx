"use client";

/**
 * Swap across chains through NEAR Intents, for people. Wraps /api/swap/quote and
 * /api/swap/status: pick what you pay and what you want, say where the output
 * goes and where a refund goes, then send the quoted amount from your own
 * wallet to a one-time deposit address. Nothing to connect, nothing held by us.
 */

import { useEffect, useState } from "react";
import { ArrowDown } from "lucide-react";
import { NEAR_PAGE_ASSETS } from "@/lib/swap-page-tokens";

/** Common pairs; the server resolves `SYMBOL@chain` against NEAR Intents' list. */
const ASSETS = NEAR_PAGE_ASSETS;

interface Quote {
  from: { symbol: string; chain: string };
  to: { symbol: string; chain: string };
  deposit: { address: string; memo: string | null; chain: string; asset: string; amount: string; sendBefore: string };
  amountOut: string;
  amountOutUsd: number | null;
  minAmountOut: string;
  amountInUsd: number | null;
  timeEstimateSec: number | null;
  distributionFeeBps: number;
  tokenSafety: { verdict: string; reasons: string[] } | null;
  next: string[];
}
interface Status {
  status: string;
  meaning: string | null;
  done: boolean;
  amountOut?: string | null;
  refunded?: string | null;
  refundReason?: string | null;
  destinationTxs?: string[];
}

const KEY = "x402-swap-pending";

function Copy({ label, value }: { label: string; value: string }) {
  const [ok, setOk] = useState(false);
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-medium text-[color:var(--muted)]">{label}</span>
      <div className="flex flex-wrap items-center gap-2">
        <code className="xc-code">{value}</code>
        <button
          type="button"
          className="xc-btn"
          onClick={() => {
            navigator.clipboard.writeText(value).then(() => {
              setOk(true);
              setTimeout(() => setOk(false), 1500);
            });
          }}
        >
          {ok ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}

export default function SwapClient() {
  const [from, setFrom] = useState("USDC");
  const [to, setTo] = useState("NEAR");
  const [amount, setAmount] = useState("");
  const [recipient, setRecipient] = useState("");
  const [refundTo, setRefundTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [status, setStatus] = useState<Status | null>(null);

  // A pending swap survives a closed tab: the deposit address is how you check on it.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) setQuote(JSON.parse(raw) as Quote);
    } catch {
      /* no storage */
    }
  }, []);

  // Past the deadline with nothing deposited, the address is dead: stop polling and say so.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  const expired =
    !!quote && now > Date.parse(quote.deposit.sendBefore) + 10 * 60_000 && (!status || status.status === "PENDING_DEPOSIT" || status.status === "NOT_FOUND");

  useEffect(() => {
    if (!quote || status?.done || expired) return;
    let stop = false;
    const tick = async () => {
      try {
        const r = await fetch(`/api/swap/status?depositAddress=${encodeURIComponent(quote.deposit.address)}`);
        const j = (await r.json()) as Status;
        if (!stop && r.ok) setStatus(j);
      } catch {
        /* try again next tick */
      }
    };
    tick();
    const id = setInterval(tick, 10_000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [quote, status?.done, expired]);

  async function getQuote(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const r = await fetch("/api/swap/quote", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ from, to, amount, recipient: recipient.trim(), refundTo: refundTo.trim() }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `Error ${r.status}`);
      setQuote(j as Quote);
      try {
        localStorage.setItem(KEY, JSON.stringify(j));
      } catch {
        /* no storage */
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setQuote(null);
    setStatus(null);
    try {
      localStorage.removeItem(KEY);
    } catch {
      /* no storage */
    }
  }

  const label = (v: string) => ASSETS.find((a) => a.v === v)?.label ?? v;
  const sym = (v: string) => label(v).split(" · ")[0];
  const chainName = (v: string) => label(v).split(" · ")[1] ?? "NEAR";

  if (quote) {
    const fresh = quote.deposit.chain === "near" && /^[0-9a-f]{64}$/.test(quote.deposit.address);
    if (expired) {
      return (
        <div className="flex flex-col gap-3">
          <div className="swap-alert swap-alert-warning">
            This quote expired on {new Date(quote.deposit.sendBefore).toLocaleString()} and nothing was deposited. Do not send to its address — get a new quote.
          </div>
          <button type="button" onClick={reset} className="swap-cta">New swap</button>
        </div>
      );
    }
    const st = status?.status ?? "PENDING_DEPOSIT";
    return (
      <div className="flex flex-col gap-3">
        <div className="swap-box">
          <div className="swap-box-top"><span>You send</span><span>on {quote.deposit.chain}</span></div>
          <div className="xc-big">{quote.deposit.amount} {quote.deposit.asset}</div>
        </div>
        <div className="swap-box">
          <div className="swap-box-top"><span>You receive about</span><span>on {quote.to.chain}</span></div>
          <div className="xc-big xc-good">
            {Number(quote.amountOut).toPrecision(6)} {quote.to.symbol}
            {quote.amountOutUsd !== null && <small> ≈ ${quote.amountOutUsd.toFixed(2)}</small>}
          </div>
          <div className="text-xs text-[color:var(--muted)]">at least {Number(quote.minAmountOut).toPrecision(6)} {quote.to.symbol}</div>
        </div>
        <Copy label="Deposit address — send exactly the amount above" value={quote.deposit.address} />
        {quote.deposit.memo && <Copy label="Memo (required)" value={quote.deposit.memo} />}
        <ul className="xc-notes">
          <li>Send before {new Date(quote.deposit.sendBefore).toLocaleString()}. Late or short deposits are refunded to your refund address.</li>
          <li>Send from a wallet you control, not an exchange withdrawal — exchanges deduct a fee and the deposit arrives short.</li>
          {fresh && <li>If your NEAR wallet says “account does not exist”, send 0.01 NEAR to the address first, then the {quote.deposit.asset}.</li>}
          <li>Route: NEAR Intents — market makers compete; the best offer is locked in this quote. Includes a {quote.distributionFeeBps / 100}% service fee{quote.timeEstimateSec ? ` · usually done ~${quote.timeEstimateSec}s after the deposit` : ""}.</li>
        </ul>
        {quote.tokenSafety && quote.tokenSafety.verdict !== "GO" && (
          <div className="swap-alert swap-alert-warning">Token check: {quote.tokenSafety.verdict} — {quote.tokenSafety.reasons.join(" ")}</div>
        )}
        <div className={`xc-status ${st === "SUCCESS" ? "is-done" : ""}`} aria-live="polite">
          <span className="xc-dot" aria-hidden="true" />
          <span>
            <strong>{status?.status ?? "Waiting for your deposit…"}</strong>
            {status?.meaning && <> — {status.meaning}</>}
          </span>
          {status?.refunded && status.refunded !== "0" && <div className="w-full text-xs">Refunded {status.refunded}{status.refundReason ? ` (${status.refundReason})` : ""}</div>}
          {status?.destinationTxs?.map((t) => (
            <div key={t} className="w-full break-all font-mono text-xs">{t}</div>
          ))}
        </div>
        <button type="button" onClick={reset} className="xc-btn self-start">{status?.done ? "New swap" : "Start over"}</button>
      </div>
    );
  }

  return (
    <form onSubmit={getQuote} className="flex flex-col gap-2">
      <div className="swap-box">
        <div className="swap-box-top"><span>You pay</span><span>{chainName(from)}</span></div>
        <div className="swap-box-row">
          <input className="swap-amount" inputMode="decimal" placeholder="0" aria-label="Amount to pay" value={amount} onChange={(e) => setAmount(e.target.value.replace(",", ".").replace(/[^\d.]/g, ""))} required />
          <select className="xc-select" aria-label="Asset you pay" value={from} onChange={(e) => setFrom(e.target.value)}>
            {ASSETS.map((a) => (
              <option key={a.v} value={a.v}>{a.label}</option>
            ))}
          </select>
        </div>
      </div>
      <div className="swap-flip-wrap">
        <button type="button" className="swap-flip" aria-label="Switch pay and receive" onClick={() => { setFrom(to); setTo(from); }}>
          <ArrowDown size={17} aria-hidden="true" />
        </button>
      </div>
      <div className="swap-box">
        <div className="swap-box-top"><span>You receive</span><span>{chainName(to)}</span></div>
        <div className="swap-box-row">
          <div className="swap-amount swap-amount-out">{sym(to)}</div>
          <select className="xc-select" aria-label="Asset you receive" value={to} onChange={(e) => setTo(e.target.value)}>
            {ASSETS.map((a) => (
              <option key={a.v} value={a.v}>{a.label}</option>
            ))}
          </select>
        </div>
      </div>
      <label className="xc-field">
        <span>Receive at — your address on {chainName(to)}</span>
        <input placeholder="alice.near · 0x… · bc1… · base58" value={recipient} onChange={(e) => setRecipient(e.target.value.trim())} required />
      </label>
      <label className="xc-field">
        <span>Refund to — your address on {chainName(from)}</span>
        <input placeholder="used only if the swap cannot complete" value={refundTo} onChange={(e) => setRefundTo(e.target.value.trim())} required />
      </label>
      {error && <div className="swap-alert swap-alert-danger">{error}</div>}
      <button disabled={busy} className="swap-cta">
        {busy ? "Getting a quote…" : "Get deposit address"}
      </button>
    </form>
  );
}
