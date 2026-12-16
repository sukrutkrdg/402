"use client";

/**
 * Swap on Base with your own wallet. The price updates as you type (before a
 * wallet is connected it is quoted for a read-only probe wallet, which is never
 * booked); then approve the exact amount if needed and sign. Wraps
 * /api/swap/base-quote, the same swap agents get from base-swap. Nothing is
 * held by us; the wallet sends it.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useAccount, useBalance, useConnect, useDisconnect, useReadContract, useSwitchChain, useSendTransaction, useWriteContract, usePublicClient } from "wagmi";
import { erc20Abi, formatUnits } from "viem";
import { ArrowDown, Check, ChevronDown, ExternalLink, RefreshCw, Search, Settings2, ShieldCheck, TriangleAlert, Wallet, X } from "lucide-react";
import { BASE_PAGE_TOKENS, BASE_PAGE_TOKEN_INFO } from "@/lib/swap-page-tokens";

type Sym = (typeof BASE_PAGE_TOKENS)[number];
const BASE_ID = 8453;
/** The discovery probe wallet: base-swap never books quotes taken for it. */
const PROBE = "0xd8da6bf26964af9d7eed9e03e53415d37aa96045";
const SLIPPAGES = [50, 100, 200];

interface BaseQuote {
  router: string;
  sell: { symbol: string; address: string; amount: string; amountBaseUnits: string };
  buy: { symbol: string; amount: string | null; minAmount: string | null };
  route: { source: string; sharePct: number }[];
  fees: { integratorFeeBps: number; integratorFee: string | null; zeroExFee: string | null; networkFeeEth: string | null };
  needsApproval: { token: string; spender: string } | null;
  insufficientBalance: boolean;
  tokenSafety: { canSell: boolean | null; riskLevel: string } | null;
  transaction: { to: string; data: string; value: string; gas: string | null };
}

const pretty = (s: string) => s.replace(/_/g, " ");
const num = (v: string | number | null | undefined, digits = 6) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return "—";
  if (n === 0) return "0";
  if (Math.abs(n) < 1e-6) return n.toExponential(2);
  return n.toLocaleString("en-US", { maximumSignificantDigits: digits });
};
const validAmount = (a: string) => /^\d*\.?\d+$/.test(a.trim()) && Number(a) > 0;

function TokenMark({ sym, size = 28 }: { sym: Sym; size?: number }) {
  const hue = BASE_PAGE_TOKEN_INFO[sym].hue;
  return (
    <span
      className="swap-token-mark"
      style={{ width: size, height: size, background: `linear-gradient(135deg, hsl(${hue} 85% 58%), hsl(${hue + 30} 70% 38%))`, fontSize: size * 0.34 }}
      aria-hidden="true"
    >
      {sym.replace(/^cb/, "").slice(0, 3)}
    </span>
  );
}

export default function BaseSwapClient() {
  const { address, isConnected, chainId } = useAccount();
  const { connectAsync, connectors } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChainAsync } = useSwitchChain();
  const { sendTransactionAsync } = useSendTransaction();
  const { writeContractAsync } = useWriteContract();
  const client = usePublicClient({ chainId: BASE_ID });

  const [sell, setSell] = useState<Sym>("USDC");
  const [buy, setBuy] = useState<Sym>("ETH");
  const [amount, setAmount] = useState("");
  const [slippage, setSlippage] = useState(100);
  const [quote, setQuote] = useState<BaseQuote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [picker, setPicker] = useState<"sell" | "buy" | null>(null);
  const [details, setDetails] = useState(false);
  const [settings, setSettings] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);

  const sellInfo = BASE_PAGE_TOKEN_INFO[sell];
  const erc20Bal = useReadContract({
    address: sellInfo.address ?? undefined,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId: BASE_ID,
    query: { enabled: Boolean(address && sellInfo.address) },
  });
  const ethBal = useBalance({ address, chainId: BASE_ID, query: { enabled: Boolean(address && !sellInfo.address) } });
  const balanceRaw = sellInfo.address ? (erc20Bal.data as bigint | undefined) : ethBal.data?.value;
  const balance = balanceRaw !== undefined ? formatUnits(balanceRaw, sellInfo.decimals) : null;

  // Quote as the user types: debounced, and only the latest request may land.
  const seq = useRef(0);
  useEffect(() => {
    setQuote(null);
    setQuoteError(null);
    if (!validAmount(amount) || sell === buy) {
      setQuoting(false);
      return;
    }
    const id = ++seq.current;
    setQuoting(true);
    const t = setTimeout(async () => {
      try {
        const qs = new URLSearchParams({ sell, buy, amount: amount.trim(), taker: address ?? PROBE, slippage: String(slippage) });
        const r = await fetch(`/api/swap/base-quote?${qs}`);
        const j = await r.json();
        if (id !== seq.current) return;
        if (!r.ok) throw new Error(j.error || `Error ${r.status}`);
        setQuote(j as BaseQuote);
      } catch (e) {
        if (id === seq.current) setQuoteError((e as Error).message);
      } finally {
        if (id === seq.current) setQuoting(false);
      }
    }, 600);
    return () => clearTimeout(t);
  }, [sell, buy, amount, address, slippage, nonce]);

  useEffect(() => {
    setDone(null);
  }, [address, chainId]);

  const pick = (side: "sell" | "buy", v: Sym) => {
    if (side === "sell") {
      if (v === buy) setBuy(sell);
      setSell(v);
    } else {
      if (v === sell) setSell(buy);
      setBuy(v);
    }
    setPicker(null);
  };
  const flip = () => {
    setSell(buy);
    setBuy(sell);
    if (quote?.buy.amount) setAmount(String(Number(Number(quote.buy.amount).toPrecision(8))));
  };
  const setMax = () => {
    if (!balance) return;
    // Keep a little ETH back for gas.
    const v = sellInfo.address ? Number(balance) : Math.max(0, Number(balance) - 0.0005);
    setAmount(String(Number(v.toPrecision(10))));
  };

  async function run<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(label);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      const m = (e as { shortMessage?: string; message?: string }).shortMessage || (e as Error).message;
      setError(m);
    } finally {
      setBusy(null);
    }
  }

  const ensureBase = async () => {
    if (chainId !== BASE_ID) await switchChainAsync({ chainId: BASE_ID });
  };

  const approve = () =>
    run("Approve in your wallet…", async () => {
      if (!quote?.needsApproval) return;
      await ensureBase();
      const hash = await writeContractAsync({
        address: quote.needsApproval.token as `0x${string}`,
        abi: erc20Abi,
        functionName: "approve",
        args: [quote.needsApproval.spender as `0x${string}`, BigInt(quote.sell.amountBaseUnits)],
        chainId: BASE_ID,
      });
      setBusy("Waiting for the approval to confirm…");
      await client?.waitForTransactionReceipt({ hash });
      // Quotes are short-lived; take a fresh one now that the allowance is set.
      setNonce((n) => n + 1);
    });

  const swap = () =>
    run("Confirm the swap in your wallet…", async () => {
      if (!quote) return;
      await ensureBase();
      const hash = await sendTransactionAsync({
        to: quote.transaction.to as `0x${string}`,
        data: quote.transaction.data as `0x${string}`,
        value: BigInt(quote.transaction.value || "0"),
        ...(quote.transaction.gas ? { gas: BigInt(quote.transaction.gas) } : {}),
        chainId: BASE_ID,
      });
      setBusy("Waiting for confirmation…");
      const rc = await client?.waitForTransactionReceipt({ hash });
      if (rc && rc.status !== "success") throw new Error("The swap reverted (the price moved beyond your slippage). Only gas was spent. Try again for a fresh quote.");
      setDone(hash);
      setAmount("");
      erc20Bal.refetch();
      ethBal.refetch();
    });

  const web = connectors.filter((c) => !/farcaster/i.test(c.id + c.name));
  const live = quote && isConnected && !quoting;
  const rate = quote?.buy.amount && Number(quote.sell.amount) > 0 ? Number(quote.buy.amount) / Number(quote.sell.amount) : null;
  const risky = quote?.tokenSafety && quote.tokenSafety.riskLevel !== "low";

  const cta = (() => {
    if (busy) return { label: busy, onClick: undefined, disabled: true };
    if (!isConnected) return { label: "Connect wallet", onClick: () => setConnectOpen((o) => !o), disabled: false };
    if (!validAmount(amount)) return { label: "Enter an amount", onClick: undefined, disabled: true };
    if (quoting) return { label: "Finding the best route…", onClick: undefined, disabled: true };
    if (quoteError) return { label: "Try again", onClick: () => setNonce((n) => n + 1), disabled: false };
    if (!live || !quote) return { label: "Swap", onClick: undefined, disabled: true };
    if (quote.insufficientBalance) return { label: `Not enough ${quote.sell.symbol}`, onClick: undefined, disabled: true };
    if (quote.needsApproval) return { label: `Approve ${quote.sell.symbol}`, onClick: approve, disabled: false };
    return { label: risky ? "Swap anyway" : "Swap", onClick: swap, disabled: false };
  })();

  const pickerList = useMemo(() => BASE_PAGE_TOKENS.slice(), []);

  return (
    <div className="swap-card">
      <div className="swap-card-head">
        <div className="flex items-center gap-2">
          <span className="swap-chain-chip"><span className="swap-chain-dot" aria-hidden="true" /> Base</span>
          {isConnected ? (
            <button type="button" className="swap-wallet-chip" onClick={() => disconnect()} title="Disconnect">
              <Wallet size={13} aria-hidden="true" /> {address?.slice(0, 6)}…{address?.slice(-4)}
              {chainId !== BASE_ID && <span className="text-[color:var(--warning)]"> · switch to Base</span>}
            </button>
          ) : null}
        </div>
        <div className="flex items-center gap-1">
          <button type="button" className="swap-icon-btn" aria-label="Refresh quote" onClick={() => setNonce((n) => n + 1)} disabled={!validAmount(amount)}>
            <RefreshCw size={15} className={quoting ? "animate-spin" : ""} aria-hidden="true" />
          </button>
          <button type="button" className="swap-icon-btn" aria-label="Slippage settings" aria-expanded={settings} onClick={() => setSettings((s) => !s)}>
            <Settings2 size={15} aria-hidden="true" />
          </button>
        </div>
      </div>

      {settings && (
        <div className="swap-settings">
          <span>Max slippage</span>
          <div className="flex gap-1">
            {SLIPPAGES.map((s) => (
              <button key={s} type="button" className={`swap-pill ${slippage === s ? "is-on" : ""}`} onClick={() => setSlippage(s)}>
                {s / 100}%
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="swap-box">
        <div className="swap-box-top">
          <span>You pay</span>
          {balance !== null && (
            <span>
              Balance {num(balance)}{" "}
              <button type="button" className="swap-max" onClick={setMax}>MAX</button>
            </span>
          )}
        </div>
        <div className="swap-box-row">
          <input
            className="swap-amount"
            inputMode="decimal"
            placeholder="0"
            aria-label={`Amount of ${sell} to pay`}
            value={amount}
            onChange={(e) => setAmount(e.target.value.replace(",", ".").replace(/[^\d.]/g, ""))}
          />
          <button type="button" className="swap-token-btn" onClick={() => setPicker("sell")} aria-label={`Pay with ${sell}, change token`}>
            <TokenMark sym={sell} /> {sell} <ChevronDown size={15} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="swap-flip-wrap">
        <button type="button" className="swap-flip" onClick={flip} aria-label="Switch pay and receive tokens">
          <ArrowDown size={17} aria-hidden="true" />
        </button>
      </div>

      <div className="swap-box">
        <div className="swap-box-top">
          <span>You receive</span>
          {quote?.buy.minAmount && <span>at least {num(quote.buy.minAmount)}</span>}
        </div>
        <div className="swap-box-row">
          <div className={`swap-amount swap-amount-out ${quoting ? "is-loading" : ""}`} aria-live="polite">
            {quoting ? <span className="swap-skeleton" /> : quote?.buy.amount ? num(quote.buy.amount, 8) : "0"}
          </div>
          <button type="button" className="swap-token-btn" onClick={() => setPicker("buy")} aria-label={`Receive ${buy}, change token`}>
            <TokenMark sym={buy} /> {buy} <ChevronDown size={15} aria-hidden="true" />
          </button>
        </div>
      </div>

      {quote && rate !== null && (
        <div className="swap-summary">
          <button type="button" className="swap-summary-row" onClick={() => setDetails((d) => !d)} aria-expanded={details}>
            <span>
              1 {quote.sell.symbol} = {num(rate)} {quote.buy.symbol}
            </span>
            <span className="flex items-center gap-2">
              {risky ? (
                <span className="badge badge-warning"><TriangleAlert size={11} aria-hidden="true" /> Risk {quote.tokenSafety?.riskLevel}</span>
              ) : (
                <span className="badge badge-success"><ShieldCheck size={11} aria-hidden="true" /> {quote.tokenSafety ? "Checked" : "Base major"}</span>
              )}
              <ChevronDown size={15} className={details ? "rotate-180 transition" : "transition"} aria-hidden="true" />
            </span>
          </button>
          {details && (
            <dl className="swap-details">
              <div><dt>Minimum received</dt><dd>{num(quote.buy.minAmount)} {quote.buy.symbol}</dd></div>
              <div><dt>Max slippage</dt><dd>{slippage / 100}%</dd></div>
              <div><dt>Service fee</dt><dd>{quote.fees.integratorFeeBps / 100}%{quote.fees.integratorFee ? ` · ${quote.fees.integratorFee}` : ""}</dd></div>
              {quote.fees.zeroExFee && <div><dt>Aggregator fee</dt><dd>{quote.fees.zeroExFee}</dd></div>}
              {quote.fees.networkFeeEth && <div><dt>Network fee</dt><dd>≈ {num(quote.fees.networkFeeEth, 2)} ETH</dd></div>}
              <div><dt>Token check</dt><dd>{quote.tokenSafety ? `risk ${quote.tokenSafety.riskLevel}` : "listed Base major"}</dd></div>
              <div><dt>Routed by</dt><dd>{quote.router}</dd></div>
              <div className="swap-route">
                <dt>Route</dt>
                <dd>
                  {quote.route.map((r) => (
                    <span key={r.source} className="swap-route-row">
                      <span className="swap-route-bar"><span style={{ width: `${Math.max(4, r.sharePct)}%` }} /></span>
                      <span>{pretty(r.source)}</span>
                      <span className="font-mono text-[color:var(--muted)]">{r.sharePct}%</span>
                    </span>
                  ))}
                </dd>
              </div>
            </dl>
          )}
        </div>
      )}

      {quoteError && <div className="swap-alert swap-alert-danger">{quoteError}</div>}
      {risky && <div className="swap-alert swap-alert-warning">Our token check rates {quote?.buy.symbol} as {quote?.tokenSafety?.riskLevel} risk. Make sure you mean to buy it.</div>}

      <button type="button" className="swap-cta" disabled={cta.disabled} onClick={cta.onClick}>
        {cta.label}
      </button>

      {!isConnected && connectOpen && (
        <div className="swap-connect">
          {web.map((c) => (
            <button key={c.uid} type="button" onClick={() => run("Connecting…", () => connectAsync({ connector: c, chainId: BASE_ID }))}>
              <Wallet size={15} aria-hidden="true" /> {c.id === "injected" ? "Browser wallet (MetaMask, Rabby…)" : c.name}
            </button>
          ))}
        </div>
      )}

      {error && <div className="swap-alert swap-alert-danger">{error}</div>}
      {done && (
        <div className="swap-alert swap-alert-success">
          <Check size={14} aria-hidden="true" /> Swapped.{" "}
          <a className="underline" href={`https://basescan.org/tx/${done}`} target="_blank" rel="noreferrer">
            View on BaseScan <ExternalLink size={11} className="inline" aria-hidden="true" />
          </a>
        </div>
      )}

      {picker && (
        <div className="swap-modal" role="dialog" aria-modal="true" aria-label="Select a token" onClick={() => setPicker(null)}>
          <TokenPicker
            list={pickerList}
            current={picker === "sell" ? sell : buy}
            onPick={(v) => pick(picker, v)}
            onClose={() => setPicker(null)}
          />
        </div>
      )}
    </div>
  );
}

function TokenPicker({ list, current, onPick, onClose }: { list: Sym[]; current: Sym; onPick: (v: Sym) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const shown = list.filter((s) => (s + BASE_PAGE_TOKEN_INFO[s].name).toLowerCase().includes(q.trim().toLowerCase()));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="swap-picker" onClick={(e) => e.stopPropagation()}>
      <div className="swap-picker-head">
        <strong>Select a token</strong>
        <button type="button" className="swap-icon-btn" aria-label="Close token list" onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <label className="swap-search">
        <Search size={15} aria-hidden="true" />
        <input autoFocus placeholder="Search name or symbol" aria-label="Search tokens" value={q} onChange={(e) => setQ(e.target.value)} />
      </label>
      <div className="swap-chips">
        {(["ETH", "USDC", "cbBTC", "AERO"] as Sym[]).map((s) => (
          <button key={s} type="button" className="swap-pill" onClick={() => onPick(s)}>
            <TokenMark sym={s} size={18} /> {s}
          </button>
        ))}
      </div>
      <ul className="swap-token-list">
        {shown.map((s) => (
          <li key={s}>
            <button type="button" onClick={() => onPick(s)} className={s === current ? "is-current" : ""}>
              <TokenMark sym={s} size={34} />
              <span className="flex flex-col items-start">
                <strong>{s}</strong>
                <small>{BASE_PAGE_TOKEN_INFO[s].name}</small>
              </span>
              {s === current && <Check size={16} className="ml-auto" aria-hidden="true" />}
            </button>
          </li>
        ))}
        {shown.length === 0 && <li className="swap-empty">No token matches. Agents can swap any Base token through the base-swap API.</li>}
      </ul>
    </div>
  );
}
