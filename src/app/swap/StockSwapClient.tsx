"use client";

/**
 * Buy or sell a Coinbase tokenized stock on Base from your own wallet.
 * The page asks /api/swap/stock-quote (stock-safe-swap: eligibility, stock
 * checks, price vs reference, guarded LiFi transaction), shows every check,
 * then re-checks the transaction here before the wallet opens: LiFi Diamond as
 * target and spender, your wallet as sender and receiver, Base, no ETH.
 * Not offered to US persons.
 */

import { useEffect, useRef, useState } from "react";
import { OUR_DATA_SUFFIX } from "@/lib/builder-suffix";
import { useAccount, useBalance, useConnect, useDisconnect, useReadContract, useSendTransaction, useSwitchChain, useWriteContract, usePublicClient } from "wagmi";
import { erc20Abi, formatUnits, parseUnits } from "viem";
import AmountPresets from "./AmountPresets";
import { gasReserve } from "@/lib/amount-presets";
import { Check, ChevronDown, ExternalLink, RefreshCw, ShieldCheck, TriangleAlert, Wallet } from "lucide-react";
import { afterWhileVisible } from "./visible";
import { normaliseAmount } from "./amount";

const BASE_ID = 8453;
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as const;
const DIAMOND = "0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae";
/** The stocks with real Base liquidity (DexScreener, 2026-12-18: each over $25k, most over $150k). Others may have no pool and get STOP. */
const POPULAR = ["NVDA", "GOOGL", "META", "AAPL", "MSFT", "ORCL", "MCD", "TSLA", "AMZN"];
/** Coinbase's iShares ETF tokens with a real Base pool (DexScreener, 2026-12-19: IQQc ~$540k, IVVc ~$359k, SOXXc ~$207k on Aerodrome). The other eight have under $500 and get STOP. */
const ETFS = [
  { t: "IVV", label: "S&P 500" },
  { t: "IQQ", label: "Nasdaq 100" },
  { t: "SOXX", label: "Semiconductors" },
];
const ALL_CHIPS = [...POPULAR, ...ETFS.map((e) => e.t)];

interface CheckRow { rule: string; ok: boolean; detail: string }
interface StockAnswer {
  decision: "GO" | "STOP";
  reason: string;
  side: "buy" | "sell";
  stock: { symbol: string; ticker: string; name: string; token: string };
  checks: CheckRow[];
  quote?: { router: string; out: number; outMin: number | null; outToken: string; deviationBps: number; reference: { source: string; price: number } | null; referenceFrozen: boolean };
  needsApproval?: { token: string; spender: string; amountBaseUnits: string } | null;
  transaction: { chainId: number; from: string; to: string; data: string; value: string; gas: string | null } | null;
}

const validAmount = (a: string) => /^\d*\.?\d+$/.test(a.trim()) && Number(a) > 0;
const num = (v: number | null | undefined, d = 6) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : v.toLocaleString("en-US", { maximumSignificantDigits: d }));

export default function StockSwapClient() {
  const { address, isConnected, chainId } = useAccount();
  const { connectAsync, connectors } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChainAsync } = useSwitchChain();
  const { sendTransactionAsync } = useSendTransaction();
  const { writeContractAsync } = useWriteContract();
  const client = usePublicClient({ chainId: BASE_ID });

  const [side, setSide] = useState<"buy" | "sell">("buy");
  /** What a buy is paid with: USDC, or ETH (priced by Chainlink, routed in one transaction). */
  const [payWith, setPayWith] = useState<"USDC" | "ETH">("USDC");
  const payEth = side === "buy" && payWith === "ETH";
  const [ticker, setTicker] = useState("NVDA");
  // The field keeps what was typed ("1,000.50"); everything else reads the normalised number.
  const [amountText, setAmount] = useState("");
  const amount = normaliseAmount(amountText);
  const [notUs, setNotUs] = useState(false);
  const [ans, setAns] = useState<StockAnswer | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [details, setDetails] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);

  const usdcBal = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId: BASE_ID,
    query: { enabled: Boolean(address && side === "buy") },
  });
  const stockAddr = ans?.stock.token as `0x${string}` | undefined;
  const stockBal = useReadContract({
    address: stockAddr,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId: BASE_ID,
    query: { enabled: Boolean(address && stockAddr) },
  });
  const ethBal = useBalance({ address, chainId: BASE_ID, query: { enabled: Boolean(address && payEth) } });
  const eth = ethBal.data ? formatUnits(ethBal.data.value, 18) : null;
  const usdc = usdcBal.data !== undefined ? formatUnits(usdcBal.data as bigint, 6) : null;
  const shares = stockBal.data !== undefined ? formatUnits(stockBal.data as bigint, 8) : null;

  // Quote only for a connected wallet that has made the statement: the answer is built for that wallet.
  const seq = useRef(0);
  useEffect(() => {
    setAns(null);
    setQuoteError(null);
    if (!isConnected || !address || !notUs || !validAmount(amount) || !ticker.trim()) {
      setQuoting(false);
      return;
    }
    const id = ++seq.current;
    setQuoting(true);
    const t = setTimeout(async () => {
      try {
        const qs = new URLSearchParams({
          sell: side === "buy" ? payWith : ticker.trim(),
          buy: side === "buy" ? ticker.trim() : "USDC",
          amount: amount.trim(),
          taker: address,
          notUsPerson: "1",
        });
        const r = await fetch(`/api/swap/stock-quote?${qs}`);
        const j = await r.json();
        if (id !== seq.current) return;
        if (!r.ok) throw new Error(j.error || `Error ${r.status}`);
        setAns(j as StockAnswer);
      } catch (e) {
        if (id === seq.current) setQuoteError((e as Error).message);
      } finally {
        if (id === seq.current) setQuoting(false);
      }
    }, 900);
    return () => clearTimeout(t);
  }, [side, payWith, ticker, amount, address, isConnected, notUs, nonce]);

  useEffect(() => {
    setDone(null);
  }, [address, chainId]);

  // A quote ages: refresh every 30s while it is on screen and nothing is in flight.
  useEffect(() => {
    if (!ans || ans.decision !== "GO" || busy) return;
    return afterWhileVisible(30000, () => setNonce((n) => n + 1));
  }, [ans, busy]);

  async function run<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(label);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError((e as { shortMessage?: string }).shortMessage || (e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  const ensureBase = async () => {
    if (chainId !== BASE_ID) await switchChainAsync({ chainId: BASE_ID });
  };

  /** The page's own last check, independent of the server. */
  const assertSafe = (a: StockAnswer) => {
    const tx = a.transaction;
    if (a.decision !== "GO" || !tx) throw new Error(`Refused: ${a.reason}`);
    if (!address || tx.from.toLowerCase() !== address.toLowerCase()) throw new Error("Refused: this quote was built for a different wallet. Wait for a fresh quote.");
    if (!tx.data.toLowerCase().includes(address.slice(2).toLowerCase())) throw new Error("Refused: the trade does not pay out to your wallet.");
    if (Number(tx.chainId) !== BASE_ID) throw new Error("Refused: the trade is not for Base.");
    if (tx.to.toLowerCase() !== DIAMOND) throw new Error(`Refused: the trade targets an unknown contract (${tx.to}).`);
    const wantValue = payEth ? parseUnits(amount.trim(), 18) : 0n;
    if (BigInt(tx.value || "0") !== wantValue) throw new Error(payEth ? "Refused: the trade would send a different amount of ETH than you entered." : "Refused: the trade would also send ETH.");
    if (a.needsApproval && a.needsApproval.spender.toLowerCase() !== DIAMOND) throw new Error("Refused: the approval is for an unknown spender.");
  };

  const approve = () =>
    run("Approve in your wallet…", async () => {
      if (!ans?.needsApproval) return;
      assertSafe(ans);
      await ensureBase();
      const hash = await writeContractAsync({
        address: ans.needsApproval.token as `0x${string}`,
        abi: erc20Abi,
        functionName: "approve",
        args: [ans.needsApproval.spender as `0x${string}`, BigInt(ans.needsApproval.amountBaseUnits)],
        chainId: BASE_ID,
        dataSuffix: OUR_DATA_SUFFIX,
      });
      setBusy("Waiting for the approval to confirm…");
      const ar = await client?.waitForTransactionReceipt({ hash, timeout: 600_000 });
      // A reverted approval used to loop silently back to "Approve" with gas spent.
      if (ar && ar.status !== "success")
        throw new Error("The approval reverted (only gas was spent). Some tokens, like USDT on Ethereum, refuse a new allowance while an old one is set: revoke it to 0 first, then approve again.");
      setNonce((n) => n + 1);
    });

  const trade = () =>
    run("Confirm the trade in your wallet…", async () => {
      if (!ans) return;
      assertSafe(ans);
      await ensureBase();
      const tx = ans.transaction!;
      const hash = await sendTransactionAsync({
        to: tx.to as `0x${string}`,
        data: tx.data as `0x${string}`,
        value: BigInt(tx.value || "0"),
        ...(tx.gas ? { gas: BigInt(tx.gas) } : {}),
        chainId: BASE_ID,
      });
      setBusy("Waiting for confirmation…");
      // Slow chains can take minutes. On a timeout the transaction may still land, so clear the
      // amount and say so instead of showing a plain error that invites a second trade.
      const rc = await client?.waitForTransactionReceipt({ hash, timeout: 600_000 }).catch((e: unknown) => {
        if (e instanceof Error && /timed? ?out/i.test(e.name + e.message)) {
          setAmount("");
          throw new Error(`Still unconfirmed after 10 minutes. The trade may still go through: check transaction ${hash} on the explorer before trying again.`);
        }
        throw e;
      });
      if (rc && rc.status !== "success") throw new Error("The trade reverted (the price moved beyond the minimum). Only gas was spent. Try again for a fresh quote.");
      setDone(hash);
      setAmount("");
      usdcBal.refetch();
      ethBal.refetch();
      stockBal.refetch();
    });

  const web = connectors.filter((c) => !/farcaster/i.test(c.id + c.name));
  const announced = web.filter((c) => c.type === "injected" && c.id !== "injected");
  const hasInjected = typeof window !== "undefined" && Boolean((window as unknown as { ethereum?: unknown }).ethereum);
  const walletChoices = web.filter((c) => (c.id === "injected" ? announced.length === 0 && hasInjected : true));

  const cta = (() => {
    if (busy) return { label: busy, onClick: undefined, disabled: true };
    if (!isConnected) return { label: "Connect wallet", onClick: () => setConnectOpen((o) => !o), disabled: false };
    if (!notUs) return { label: "Confirm you are not a US person", onClick: undefined, disabled: true };
    if (!validAmount(amount)) return { label: "Enter an amount", onClick: undefined, disabled: true };
    if (quoting) return { label: "Checking the stock and the price…", onClick: undefined, disabled: true };
    if (quoteError) return { label: "Try again", onClick: () => setNonce((n) => n + 1), disabled: false };
    if (!ans) return { label: side === "buy" ? "Buy" : "Sell", onClick: undefined, disabled: true };
    if (ans.decision !== "GO") return { label: "STOP — not offered", onClick: undefined, disabled: true };
    if (ans.needsApproval) return { label: `Approve ${side === "buy" ? "USDC" : ans.stock.symbol}`, onClick: approve, disabled: false };
    return { label: `${side === "buy" ? "Buy" : "Sell"} ${ans.stock.symbol}`, onClick: trade, disabled: false };
  })();

  const failed = ans?.checks.filter((c) => !c.ok) ?? [];
  const passed = ans?.checks.filter((c) => c.ok).length ?? 0;

  return (
    <div className="swap-card">
      <div className="swap-card-head">
        <div className="flex items-center gap-2">
          <span className="swap-chain-chip"><span className="swap-chain-dot" aria-hidden="true" /> Base · stocks</span>
          {isConnected ? (
            <button type="button" className="swap-wallet-chip" onClick={() => disconnect()} title="Disconnect">
              <Wallet size={13} aria-hidden="true" /> {address?.slice(0, 6)}…{address?.slice(-4)}
              {chainId !== BASE_ID && <span className="text-[color:var(--warning)]"> · switch to Base</span>}
            </button>
          ) : null}
        </div>
        <button type="button" className="swap-icon-btn" aria-label="Refresh quote" onClick={() => setNonce((n) => n + 1)} disabled={!validAmount(amount)}>
          <RefreshCw size={15} className={quoting ? "animate-spin" : ""} aria-hidden="true" />
        </button>
      </div>

      <div className="swap-settings">
        <div className="flex gap-1" role="radiogroup" aria-label="Buy or sell">
          {(["buy", "sell"] as const).map((s) => (
            <button key={s} type="button" role="radio" aria-checked={side === s} className={`swap-pill ${side === s ? "is-on" : ""}`} onClick={() => { setSide(s); setAmount(""); }}>
              {s === "buy" ? "Buy" : "Sell"}
            </button>
          ))}
        </div>
        <span className="text-xs text-[color:var(--muted)]">Coinbase tokenized stocks &amp; iShares ETFs</span>
      </div>

      <div className="swap-box">
        <div className="swap-box-top"><span>Stock</span></div>
        <div className="flex flex-wrap gap-1">
          {POPULAR.map((t) => (
            <button key={t} type="button" className={`swap-pill ${ticker.toUpperCase() === t ? "is-on" : ""}`} onClick={() => setTicker(t)}>
              {t}
            </button>
          ))}
          <input
            className="swap-pill"
            style={{ width: "6.5rem" }}
            aria-label="Other ticker"
            placeholder="Other…"
            value={ALL_CHIPS.includes(ticker.toUpperCase()) ? "" : ticker}
            onChange={(e) => setTicker(e.target.value.toUpperCase().replace(/[^A-Z0-9.]/g, "").slice(0, 10))}
          />
        </div>
        <div className="swap-box-top mt-2"><span>iShares ETFs</span></div>
        <div className="flex flex-wrap gap-1">
          {ETFS.map((e) => (
            <button key={e.t} type="button" title={e.label} className={`swap-pill ${ticker.toUpperCase() === e.t ? "is-on" : ""}`} onClick={() => setTicker(e.t)}>
              {e.t} <span className="text-[color:var(--muted)]">{e.label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="swap-box">
        <div className="swap-box-top">
          {side === "buy" ? (
            <span className="flex items-center gap-1">
              You pay
              {(["USDC", "ETH"] as const).map((p) => (
                <button key={p} type="button" className={`swap-pill ${payWith === p ? "is-on" : ""}`} style={{ padding: ".05rem .5rem" }} onClick={() => { setPayWith(p); setAmount(""); }} aria-pressed={payWith === p}>
                  {p}
                </button>
              ))}
            </span>
          ) : (
            <span>{`You sell (${ticker || "shares"})`}</span>
          )}
          {payEth && eth !== null && (
            <span>
              Balance {num(Number(eth))} <AmountPresets balance={ethBal.data?.value} reserve={gasReserve(true, "ETH", BASE_ID, 18)} decimals={18} onPick={setAmount} />
            </span>
          )}
          {side === "buy" && !payEth && usdc !== null && (
            <span>
              Balance {num(Number(usdc))} <AmountPresets balance={usdcBal.data as bigint | undefined} decimals={6} onPick={setAmount} />
            </span>
          )}
          {side === "sell" && shares !== null && (
            <span>
              Balance {num(Number(shares), 8)} <AmountPresets balance={stockBal.data as bigint | undefined} decimals={8} onPick={setAmount} />
            </span>
          )}
        </div>
        <div className="swap-box-row">
          <input
            className="swap-amount"
            inputMode="decimal"
            placeholder="0"
            aria-label={side === "buy" ? `${payWith} to spend` : "Shares to sell"}
            value={amountText}
            onChange={(e) => setAmount(e.target.value.replace(/[^\d.,]/g, ""))}
          />
        </div>
      </div>

      <div className="swap-box">
        <div className="swap-box-top">
          <span>You receive</span>
          {ans?.quote?.outMin ? <span>at least {num(ans.quote.outMin, 8)}</span> : null}
        </div>
        <div className="swap-box-row">
          <div className={`swap-amount swap-amount-out ${quoting ? "is-loading" : ""}`} aria-live="polite">
            {quoting ? <span className="swap-skeleton" /> : ans?.quote ? `${num(ans.quote.out, 8)} ${ans.quote.outToken}` : "0"}
          </div>
        </div>
      </div>

      <label className="flex items-start gap-2 text-xs text-gray-300">
        <input type="checkbox" checked={notUs} onChange={(e) => setNotUs(e.target.checked)} className="mt-0.5" />
        <span>I am not a US person and not acting for one. Coinbase&apos;s tokenized stocks are not offered in the US; requests from the US are refused.</span>
      </label>

      {ans && (
        <div className="xc-sub" aria-live="polite">
          {/* Always name the company: a ticker alone can look like the one you meant. */}
          {side === "buy" ? "Buying" : "Selling"} <strong>{ans.stock.name}</strong> ({ans.stock.ticker}, token {ans.stock.symbol})
        </div>
      )}
      {ans && (
        <div className="swap-summary">
          <button type="button" className="swap-summary-row" onClick={() => setDetails((d) => !d)} aria-expanded={details}>
            <span>
              {ans.quote?.reference ? `Reference $${num(ans.quote.reference.price)} (${ans.quote.reference.source}) · ${ans.quote.deviationBps >= 0 ? "+" : ""}${(ans.quote.deviationBps / 100).toFixed(2)}%` : ans.stock.name}
            </span>
            <span className="flex items-center gap-2">
              {ans.decision === "GO" ? (
                <span className="badge badge-success"><ShieldCheck size={11} aria-hidden="true" /> {passed}/{ans.checks.length} checks</span>
              ) : (
                <span className="badge badge-warning"><TriangleAlert size={11} aria-hidden="true" /> STOP</span>
              )}
              <ChevronDown size={15} className={details ? "rotate-180 transition" : "transition"} aria-hidden="true" />
            </span>
          </button>
          {details && (
            <dl className="swap-details">
              {ans.checks.map((c) => (
                <div key={c.rule}><dt>{c.ok ? "✓" : "✗"} {c.rule}</dt><dd>{c.detail}</dd></div>
              ))}
              {ans.quote && <div><dt>Routed by</dt><dd>{ans.quote.router}</dd></div>}
            </dl>
          )}
        </div>
      )}

      {quoteError && <div className="swap-alert swap-alert-danger">{quoteError}</div>}
      {ans && ans.decision !== "GO" && (
        <div className="swap-alert swap-alert-danger">
          <strong>STOP — nothing to sign.</strong>{" "}
          {failed.length ? failed.map((c) => `${c.rule}: ${c.detail}`).join("; ") : ans.reason}
        </div>
      )}
      {ans?.quote?.referenceFrozen && ans.decision === "GO" && (
        <div className="swap-alert swap-alert-warning">The US market is closed: the reference is the last close, so the price can move at the open.</div>
      )}

      <button type="button" className="swap-cta" disabled={cta.disabled} onClick={cta.onClick}>
        {cta.label}
      </button>

      {!isConnected && connectOpen && (
        <div className="swap-connect">
          {walletChoices.map((c) => (
            <button key={c.uid} type="button" onClick={() => run("Connecting…", () => connectAsync({ connector: c, chainId: BASE_ID }))}>
              {c.icon ? <img src={c.icon} alt="" width={18} height={18} className="rounded" /> : <Wallet size={15} aria-hidden="true" />}
              <span>{c.id === "injected" ? "Browser wallet" : /coinbase/i.test(c.id) ? "Coinbase Wallet" : c.name}</span>
            </button>
          ))}
        </div>
      )}

      {error && <div className="swap-alert swap-alert-danger">{error}</div>}
      {done && (
        <div className="swap-alert swap-alert-success">
          <Check size={14} aria-hidden="true" /> Done.{" "}
          <a className="underline" href={`https://basescan.org/tx/${done}`} target="_blank" rel="noreferrer">
            View on BaseScan <ExternalLink size={11} className="inline" aria-hidden="true" />
          </a>
        </div>
      )}
      <p className="text-[11px] leading-relaxed text-[color:var(--muted)]">
        Every trade is checked first: Coinbase&apos;s stock, transfers open, your wallet may hold it, price within 1% of the reference, and a
        transaction that only goes to LiFi and pays only you. Coinbase can pause or seize a stock: the controls of a securities wrapper. Not financial advice.
      </p>
    </div>
  );
}
