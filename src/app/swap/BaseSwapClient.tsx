"use client";

/**
 * Swap on Base (or another chain of /api/chains) with your own wallet. The price updates as you type (before a
 * wallet is connected it is quoted for a read-only probe wallet, which is never
 * booked); then approve the exact amount if needed and sign. Wraps
 * /api/swap/base-quote, the same swap agents get from base-swap. Nothing is
 * held by us; the wallet sends it.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAccount, useBalance, useConnect, useDisconnect, useReadContract, useSwitchChain, useSendTransaction, useWriteContract, usePublicClient } from "wagmi";
import { erc20Abi, formatUnits, parseUnits } from "viem";
import { ArrowDown, Check, ChevronDown, ExternalLink, RefreshCw, Search, Settings2, ShieldCheck, TriangleAlert, Wallet, X } from "lucide-react";
import { BASE_PAGE_TOKENS, BASE_PAGE_TOKEN_INFO } from "@/lib/swap-page-tokens";
import { OUR_DATA_SUFFIX } from "@/lib/builder-suffix";
import { gasReserve } from "@/lib/amount-presets";
import AmountPresets from "./AmountPresets";
import { afterWhileVisible } from "./visible";
import { normaliseAmount } from "./amount";

type Major = (typeof BASE_PAGE_TOKENS)[number];
/** A listed major's symbol, or a pasted token address (lowercased 0x…). */
type Sym = string;
interface TokenInfo {
  symbol: string;
  name: string;
  address: `0x${string}` | null;
  decimals: number;
  hue: number;
  custom: boolean;
}
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const hueOf = (a: string) => parseInt(a.slice(2, 8), 16) % 360;
const NATIVE = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
/** The discovery probe wallet: base-swap never books quotes taken for it. */
const PROBE = "0xd8da6bf26964af9d7eed9e03e53415d37aa96045";
const SLIPPAGES = [50, 100, 200];
/**
 * A chain the page swaps on. Base keeps its page token list and its own quote
 * route (symbols); every other chain comes from /api/chains and is quoted by
 * address through /api/swap/evm-quote.
 */
export interface PageNet {
  id: number;
  key: string;
  name: string;
  nativeSymbol: string;
  explorer: { name: string; url: string };
  majors: TokenInfo[];
  chips: string[];
  defaults: [Sym, Sym];
  /** The only contracts a swap or an approval may target on this chain. */
  targets: Set<string>;
}

const majorInfo = (s: Major): TokenInfo => ({ symbol: s, ...BASE_PAGE_TOKEN_INFO[s], custom: false });

export const BASE_NET: PageNet = {
  id: 8453,
  key: "base",
  name: "Base",
  nativeSymbol: "ETH",
  explorer: { name: "BaseScan", url: "https://basescan.org" },
  majors: BASE_PAGE_TOKENS.map(majorInfo),
  chips: ["ETH", "USDC", "cbBTC", "AERO"],
  defaults: ["USDC", "ETH"],
  // 0x AllowanceHolder, the LCX Liberty DEX router and its fee contract.
  targets: new Set([
    "0x0000000000001ff3684f28c67538d4d072c22734",
    "0x0000000000b1ae06c96ab73ff4360d7aeaab56f0",
    "0xa21cc8129ac9ed88435c67b889f66c0279bf63ce",
  ]),
};

/** An /api/chains entry → a page chain. */
export function netFromDirectory(
  c: { key: string; name: string; chainId: number | string; tokens: { symbol: string; address: string; decimals: number; usdStable: boolean }[]; safeSwap: { swapTargets: string[] } },
  explorer: { name: string; url: string },
): PageNet {
  const majors: TokenInfo[] = c.tokens.map((t) => {
    const native = t.address.toLowerCase() === NATIVE.toLowerCase();
    return { symbol: t.symbol, name: native ? `${c.name} native token` : `${t.symbol} on ${c.name}`, address: native ? null : (t.address as `0x${string}`), decimals: t.decimals, hue: hueOf(native ? "0x5a5a5a" : t.address), custom: false };
  });
  const nativeSymbol = majors.find((m) => m.address === null)?.symbol ?? "ETH";
  const stable = c.tokens.find((t) => t.usdStable && /^USDC/i.test(t.symbol)) ?? c.tokens.find((t) => t.usdStable);
  return {
    id: Number(c.chainId),
    key: c.key,
    name: c.name,
    nativeSymbol,
    explorer,
    majors,
    chips: [nativeSymbol, ...(stable ? [stable.symbol] : []), ...majors.filter((m) => m.address && m.symbol !== stable?.symbol).slice(1, 3).map((m) => m.symbol)],
    defaults: [stable?.symbol ?? majors[1].symbol, nativeSymbol],
    targets: new Set(c.safeSwap.swapTargets.map((t) => t.toLowerCase())),
  };
}

interface BaseQuote {
  router: string;
  sell: { symbol: string; address: string; amount: string; amountBaseUnits: string };
  buy: { symbol: string; amount: string | null; minAmount: string | null };
  route: { source: string; sharePct: number }[];
  fees: { integratorFeeBps: number; integratorFee: string | null; zeroExFee: string | null; networkFeeEth: string | null };
  needsApproval: { token: string; spender: string; resetToZeroFirst?: boolean } | null;
  insufficientBalance: boolean;
  tokenSafety: { canSell: boolean | null; riskLevel: string } | null;
  transaction: { to: string; data: string; value: string; gas: string | null; from?: string; chainId?: number };
  /** Set when a pasted token went through safe-swap. */
  decision?: "GO" | "STOP";
  reason?: string;
  verdict?: { verdict: string; confidence: string; reasons: string[] };
}
interface Blocked {
  blocked: true;
  decision: "STOP";
  reason: string;
  verdict: { verdict: string; confidence: string; reasons: string[] };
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

function TokenMark({ info, size = 28 }: { info: TokenInfo; size?: number }) {
  const hue = info.hue;
  return (
    <span
      className="swap-token-mark"
      style={{ width: size, height: size, background: `linear-gradient(135deg, hsl(${hue} 85% 58%), hsl(${hue + 30} 70% 38%))`, fontSize: size * 0.34 }}
      aria-hidden="true"
    >
      {info.symbol.replace(/^cb/, "").slice(0, 3)}
    </span>
  );
}

export default function BaseSwapClient({ net = BASE_NET }: { net?: PageNet }) {
  const majorOf = (t: string) => net.majors.find((m) => m.symbol === t);
  const isMajor = (t: string) => Boolean(majorOf(t));
  const { address, isConnected, chainId } = useAccount();
  const { connectAsync, connectors } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChainAsync } = useSwitchChain();
  const { sendTransactionAsync } = useSendTransaction();
  const { writeContractAsync } = useWriteContract();
  const client = usePublicClient({ chainId: net.id });

  const [sell, setSell] = useState<Sym>(net.defaults[0]);
  const [buy, setBuy] = useState<Sym>(net.defaults[1]);
  // The field keeps what was typed ("1,000.50"); everything else reads the normalised number.
  const [amountText, setAmount] = useState("");
  const amount = normaliseAmount(amountText);
  const [slippage, setSlippage] = useState(100);
  const [custom, setCustom] = useState<Record<string, TokenInfo>>({});
  const [blocked, setBlocked] = useState<Blocked | null>(null);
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

  const infoOf = (t: Sym): TokenInfo =>
    majorOf(t) ?? custom[t] ?? { symbol: `${t.slice(0, 6)}…`, name: t, address: t as `0x${string}`, decimals: 18, hue: hueOf(t), custom: true };
  const sellInfo = infoOf(sell);
  const buyInfo = infoOf(buy);
  const anyCustom = sellInfo.custom || buyInfo.custom;

  /** Read a pasted token's symbol, name and decimals on this chain. Throws if it is not an ERC-20. */
  const customRef = useRef(custom);
  customRef.current = custom;
  const importToken = useCallback(async (addr: string): Promise<TokenInfo> => {
    const a = addr.toLowerCase() as `0x${string}`;
    if (customRef.current[a]) return customRef.current[a];
    if (!client) throw new Error(`No ${net.name} connection`);
    const [symbol, name, decimals] = await Promise.all([
      client.readContract({ address: a, abi: erc20Abi, functionName: "symbol" }),
      client.readContract({ address: a, abi: erc20Abi, functionName: "name" }).catch(() => ""),
      client.readContract({ address: a, abi: erc20Abi, functionName: "decimals" }),
    ]);
    const info: TokenInfo = { symbol: String(symbol).slice(0, 12) || "TOKEN", name: String(name) || a, address: a, decimals: Number(decimals), hue: hueOf(a), custom: true };
    setCustom((c) => ({ ...c, [a]: info }));
    return info;
  }, [client]);

  // /swap?buy=0x… (or ?sell=) opens with that token, so a link can carry it.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const b = q.get("buy");
    const s = q.get("sell");
    const amt = q.get("amount");
    if (amt && validAmount(amt)) setAmount(amt);
    for (const [side, v] of [["buy", b], ["sell", s]] as const) {
      if (!v) continue;
      if (isMajor(v)) (side === "buy" ? setBuy : setSell)(v);
      else if (ADDR.test(v))
        importToken(v)
          .then(() => (side === "buy" ? setBuy : setSell)(v.toLowerCase()))
          .catch(() => setQuoteError(`${v} is not a token on ${net.name}`));
    }
    // Once, on load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const erc20Bal = useReadContract({
    address: sellInfo.address ?? undefined,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId: net.id,
    query: { enabled: Boolean(address && sellInfo.address) },
  });
  const ethBal = useBalance({ address, chainId: net.id, query: { enabled: Boolean(address && !sellInfo.address) } });
  const balanceRaw = sellInfo.address ? (erc20Bal.data as bigint | undefined) : ethBal.data?.value;
  const balance = balanceRaw !== undefined ? formatUnits(balanceRaw, sellInfo.decimals) : null;

  // Quote as the user types: debounced, and only the latest request may land.
  const seq = useRef(0);
  useEffect(() => {
    setQuote(null);
    setBlocked(null);
    setQuoteError(null);
    if (!validAmount(amount) || sell === buy) {
      setQuoting(false);
      return;
    }
    const id = ++seq.current;
    setQuoting(true);
    const t = setTimeout(async () => {
      try {
        // Base quotes by page symbol; other chains by address (the native coin as 0xEeee…).
        const param = (t: Sym) => (net.key === "base" ? t : (infoOf(t).address ?? NATIVE));
        const qs = new URLSearchParams({ sell: param(sell), buy: param(buy), amount: amount.trim(), taker: address ?? PROBE, slippage: String(slippage) });
        const r = await fetch(net.key === "base" ? `/api/swap/base-quote?${qs}` : `/api/swap/evm-quote?chain=${net.key}&${qs}`);
        const j = await r.json();
        if (id !== seq.current) return;
        if (!r.ok) throw new Error(j.error || `Error ${r.status}`);
        if (j.blocked) setBlocked(j as Blocked);
        else setQuote(j as BaseQuote);
      } catch (e) {
        if (id === seq.current) setQuoteError((e as Error).message);
      } finally {
        if (id === seq.current) setQuoting(false);
      }
    }, anyCustom ? 900 : 600);
    return () => clearTimeout(t);
    // anyCustom follows from sell/buy.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sell, buy, amount, address, slippage, nonce]);

  useEffect(() => {
    setDone(null);
  }, [address, chainId]);

  // A quote ages: refresh it every 25s while it is on screen and nothing is in flight,
  // so nobody signs a price from minutes ago.
  useEffect(() => {
    if (!quote || busy) return;
    return afterWhileVisible(25000, () => setNonce((n) => n + 1));
  }, [quote, busy]);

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

  const ensureChain = async () => {
    if (chainId !== net.id) await switchChainAsync({ chainId: net.id });
  };

  /**
   * The page's own last check before the wallet opens, independent of the
   * server: the swap goes to a known swap contract, the approval is for that
   * contract and the token sold, and ETH leaves only when selling ETH.
   */
  const assertSafe = (q: BaseQuote) => {
    const to = q.transaction.to.toLowerCase();
    // The swap pays out to the wallet it was built for: never sign one built for another.
    if (!address || (q.transaction.from ?? "").toLowerCase() !== address.toLowerCase()) throw new Error("Refused: this quote was built for a different wallet. Wait for a fresh quote.");
    if (!q.transaction.data.toLowerCase().includes(address.slice(2).toLowerCase())) throw new Error("Refused: the swap does not pay out to your wallet.");
    if (q.transaction.chainId !== undefined && Number(q.transaction.chainId) !== net.id) throw new Error(`Refused: the swap is not for ${net.name}.`);
    if (!net.targets.has(to)) throw new Error(`Refused: the swap targets an unknown contract (${to}).`);
    if (q.needsApproval) {
      if (!net.targets.has(q.needsApproval.spender.toLowerCase())) throw new Error("Refused: the approval is for an unknown spender.");
      if (sellInfo.address && q.needsApproval.token.toLowerCase() !== sellInfo.address.toLowerCase()) throw new Error("Refused: the approval is for a different token.");
    }
    if (BigInt(q.transaction.value || "0") > 0n && sellInfo.address) throw new Error(`Refused: the swap would also send ${net.nativeSymbol}.`);
    // Selling the native coin: the transaction must send exactly what was typed, no more.
    if (!sellInfo.address) {
      let want = -1n;
      try {
        want = parseUnits(amount.trim(), 18);
      } catch {
        want = -1n;
      }
      if (BigInt(q.transaction.value || "0") !== want || q.sell.amountBaseUnits !== want.toString())
        throw new Error(`Refused: the swap would send a different amount of ${net.nativeSymbol} than you entered.`);
    }
    if (q.decision && q.decision !== "GO" && !q.insufficientBalance) throw new Error(`Refused: ${q.reason}`);
  };

  const approve = () =>
    run("Approve in your wallet…", async () => {
      if (!quote?.needsApproval) return;
      assertSafe(quote);
      await ensureChain();
      // USDT on Ethereum refuses a new allowance while an old one is set: clear it to 0 first.
      if (quote.needsApproval.resetToZeroFirst) {
        setBusy("Step 1 of 2: clear the old allowance in your wallet…");
        const reset = await writeContractAsync({
          address: quote.needsApproval.token as `0x${string}`,
          abi: erc20Abi,
          functionName: "approve",
          args: [quote.needsApproval.spender as `0x${string}`, 0n],
          chainId: net.id,
          dataSuffix: OUR_DATA_SUFFIX,
        });
        const rr = await client?.waitForTransactionReceipt({ hash: reset, timeout: 600_000 });
        if (rr && rr.status !== "success") throw new Error("Clearing the old allowance reverted (only gas was spent). Nothing was approved.");
        setBusy("Step 2 of 2: approve in your wallet…");
      }
      const hash = await writeContractAsync({
        address: quote.needsApproval.token as `0x${string}`,
        abi: erc20Abi,
        functionName: "approve",
        args: [quote.needsApproval.spender as `0x${string}`, BigInt(quote.sell.amountBaseUnits)],
        chainId: net.id,
        // Builder Code on the approval too (Base: "every transaction your app sends").
        dataSuffix: OUR_DATA_SUFFIX,
      });
      setBusy("Waiting for the approval to confirm…");
      const ar = await client?.waitForTransactionReceipt({ hash, timeout: 600_000 });
      // A reverted approval used to loop silently back to "Approve" with gas spent.
      if (ar && ar.status !== "success")
        throw new Error("The approval reverted (only gas was spent). Some tokens, like USDT on Ethereum, refuse a new allowance while an old one is set: revoke it to 0 first, then approve again.");
      // Quotes are short-lived; take a fresh one now that the allowance is set.
      setNonce((n) => n + 1);
    });

  const swap = () =>
    run("Confirm the swap in your wallet…", async () => {
      if (!quote) return;
      assertSafe(quote);
      await ensureChain();
      const hash = await sendTransactionAsync({
        to: quote.transaction.to as `0x${string}`,
        data: quote.transaction.data as `0x${string}`,
        value: BigInt(quote.transaction.value || "0"),
        ...(quote.transaction.gas ? { gas: BigInt(quote.transaction.gas) } : {}),
        chainId: net.id,
      });
      setBusy("Waiting for confirmation…");
      // Slow chains can take minutes. On a timeout the transaction may still land, so clear the
      // amount and say so instead of showing a plain error that invites a second trade.
      const rc = await client?.waitForTransactionReceipt({ hash, timeout: 600_000 }).catch((e: unknown) => {
        if (e instanceof Error && /timed? ?out/i.test(e.name + e.message)) {
          setAmount("");
          throw new Error(`Still unconfirmed after 10 minutes. The swap may still go through: check transaction ${hash} on the explorer before trying again.`);
        }
        throw e;
      });
      if (rc && rc.status !== "success") throw new Error("The swap reverted (the price moved beyond your slippage). Only gas was spent. Try again for a fresh quote.");
      setDone(hash);
      setAmount("");
      erc20Bal.refetch();
      ethBal.refetch();
    });

  // Wallets the browser announced (EIP-6963: MetaMask, Rabby, Phantom…) come with
  // their own name and icon; the generic "injected" entry is only a fallback.
  const web = connectors.filter((c) => !/farcaster/i.test(c.id + c.name));
  const announced = web.filter((c) => c.type === "injected" && c.id !== "injected");
  const hasInjected = typeof window !== "undefined" && Boolean((window as unknown as { ethereum?: unknown }).ethereum);
  const walletChoices = web.filter((c) => (c.id === "injected" ? announced.length === 0 && hasInjected : true));
  const live = quote && isConnected && !quoting;
  const rate = quote?.buy.amount && Number(quote.sell.amount) > 0 ? Number(quote.buy.amount) / Number(quote.sell.amount) : null;
  const risky = Boolean((quote?.tokenSafety && quote.tokenSafety.riskLevel !== "low") || quote?.verdict?.verdict === "CAUTION");

  const cta = (() => {
    if (busy) return { label: busy, onClick: undefined, disabled: true };
    if (!isConnected) return { label: "Connect wallet", onClick: () => setConnectOpen((o) => !o), disabled: false };
    if (!validAmount(amount)) return { label: "Enter an amount", onClick: undefined, disabled: true };
    if (blocked) return { label: `Blocked: ${blocked.verdict?.verdict ?? "STOP"}`, onClick: undefined, disabled: true };
    if (quoting) return { label: "Finding the best route…", onClick: undefined, disabled: true };
    if (quoteError) return { label: "Try again", onClick: () => setNonce((n) => n + 1), disabled: false };
    if (!live || !quote) return { label: "Swap", onClick: undefined, disabled: true };
    if (quote.insufficientBalance) return { label: `Not enough ${quote.sell.symbol}`, onClick: undefined, disabled: true };
    if (quote.needsApproval) return { label: `Approve ${quote.sell.symbol}`, onClick: approve, disabled: false };
    return { label: risky ? "Swap anyway" : "Swap", onClick: swap, disabled: false };
  })();

  const pickerList = useMemo(() => [...net.majors, ...Object.values(custom)], [net, custom]);

  return (
    <div className="swap-card">
      <div className="swap-card-head">
        <div className="flex items-center gap-2">
          <span className="swap-chain-chip"><span className="swap-chain-dot" aria-hidden="true" /> {net.name}</span>
          {isConnected ? (
            <button type="button" className="swap-wallet-chip" onClick={() => disconnect()} title="Disconnect">
              <Wallet size={13} aria-hidden="true" /> {address?.slice(0, 6)}…{address?.slice(-4)}
              {chainId !== net.id && <span className="text-[color:var(--warning)]"> · switch to {net.name}</span>}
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
              <AmountPresets balance={balanceRaw} reserve={gasReserve(!sellInfo.address, sellInfo.symbol, net.id, sellInfo.decimals)} decimals={sellInfo.decimals} onPick={setAmount} />
            </span>
          )}
        </div>
        <div className="swap-box-row">
          <input
            className="swap-amount"
            inputMode="decimal"
            placeholder="0"
            aria-label={`Amount of ${sellInfo.symbol} to pay`}
            value={amountText}
            onChange={(e) => setAmount(e.target.value.replace(/[^\d.,]/g, ""))}
          />
          <button type="button" className="swap-token-btn" onClick={() => setPicker("sell")} aria-label={`Pay with ${sellInfo.symbol}, change token`}>
            <TokenMark info={sellInfo} /> {sellInfo.symbol} <ChevronDown size={15} aria-hidden="true" />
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
          <button type="button" className="swap-token-btn" onClick={() => setPicker("buy")} aria-label={`Receive ${buyInfo.symbol}, change token`}>
            <TokenMark info={buyInfo} /> {buyInfo.symbol} <ChevronDown size={15} aria-hidden="true" />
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
                <span className="badge badge-success"><ShieldCheck size={11} aria-hidden="true" /> {quote.verdict ? `Verdict ${quote.verdict.verdict}` : quote.tokenSafety ? "Checked" : `${net.name} major`}</span>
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
              {quote.fees.networkFeeEth && <div><dt>Network fee</dt><dd>≈ {num(quote.fees.networkFeeEth, 2)} {net.nativeSymbol}</dd></div>}
              <div><dt>Token check</dt><dd>{quote.verdict ? `token-verdict ${quote.verdict.verdict} (${quote.verdict.confidence})` : quote.tokenSafety ? `risk ${quote.tokenSafety.riskLevel}` : `listed ${net.name} major`}</dd></div>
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
      {risky && (
        <div className="swap-alert swap-alert-warning">
          {quote?.verdict ? (
            <>token-verdict rates {quote.buy.symbol} CAUTION: {quote.verdict.reasons.slice(0, 2).map((r) => r.replace(/^\[[^\]]+\] ?/, "")).join("; ")}. Make sure you mean to buy it.</>
          ) : (
            <>Our token check rates {quote?.buy.symbol} as {quote?.tokenSafety?.riskLevel} risk. Make sure you mean to buy it.</>
          )}
        </div>
      )}
      {blocked && (
        <div className="swap-alert swap-alert-danger">
          <strong>STOP — no swap offered.</strong> token-verdict: {blocked.verdict?.verdict ?? "—"}. {blocked.reason}
          {blocked.verdict?.reasons?.length ? (
            <ul className="mt-1 list-disc pl-4">
              {blocked.verdict.reasons.slice(0, 3).map((r) => (
                <li key={r}>{r.replace(/^\[[^\]]+\] ?/, "")}</li>
              ))}
            </ul>
          ) : null}
        </div>
      )}

      <button type="button" className="swap-cta" disabled={cta.disabled} onClick={cta.onClick}>
        {cta.label}
      </button>

      {!isConnected && connectOpen && (
        <div className="swap-connect">
          {walletChoices.map((c) => (
            <button key={c.uid} type="button" onClick={() => run("Connecting…", () => connectAsync({ connector: c, chainId: net.id }))}>
              {c.icon ? <img src={c.icon} alt="" width={18} height={18} className="rounded" /> : <Wallet size={15} aria-hidden="true" />}
              <span className="flex flex-col items-start">
                <span>{c.id === "injected" ? "Browser wallet" : /coinbase/i.test(c.id) ? "Coinbase Wallet" : c.name}</span>
                <small className="text-[color:var(--muted)]">
                  {/coinbase/i.test(c.id) ? "Smart Wallet with a passkey — no extension needed — or the Coinbase Wallet app" : c.id === "injected" ? "The wallet extension in this browser" : "Detected in this browser"}
                </small>
              </span>
            </button>
          ))}
          {!hasInjected && (
            <p className="swap-connect-note">
              No wallet extension found in this browser. Coinbase Wallet above works with just a passkey, or install{" "}
              <a className="underline" href="https://metamask.io/download/" target="_blank" rel="noreferrer">MetaMask</a> or{" "}
              <a className="underline" href="https://rabby.io/" target="_blank" rel="noreferrer">Rabby</a>.
            </p>
          )}
        </div>
      )}

      {error && <div className="swap-alert swap-alert-danger">{error}</div>}
      {done && (
        <div className="swap-alert swap-alert-success">
          <Check size={14} aria-hidden="true" /> Swapped.{" "}
          <a className="underline" href={`${net.explorer.url}/tx/${done}`} target="_blank" rel="noreferrer">
            View on {net.explorer.name} <ExternalLink size={11} className="inline" aria-hidden="true" />
          </a>
        </div>
      )}

      {picker && (
        <div className="swap-modal" role="dialog" aria-modal="true" aria-label="Select a token" onClick={() => setPicker(null)}>
          <TokenPicker
            list={pickerList}
            net={net}
            current={picker === "sell" ? sell : buy}
            onPick={(v) => pick(picker, v)}
            onImport={importToken}
            onClose={() => setPicker(null)}
          />
        </div>
      )}
    </div>
  );
}

function TokenPicker({
  list,
  net,
  current,
  onPick,
  onClose,
  onImport,
}: {
  list: TokenInfo[];
  net: PageNet;
  current: Sym;
  onPick: (v: Sym) => void;
  onClose: () => void;
  onImport: (addr: string) => Promise<TokenInfo>;
}) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<TokenInfo | null>(null);
  const [lookErr, setLookErr] = useState<string | null>(null);
  const query = q.trim();
  const pasted = ADDR.test(query);
  const keyOf = (t: TokenInfo) => (t.custom && t.address ? t.address.toLowerCase() : t.symbol);
  const shown = pasted
    ? list.filter((t) => t.address?.toLowerCase() === query.toLowerCase())
    : list.filter((t) => (t.symbol + t.name).toLowerCase().includes(query.toLowerCase()));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  useEffect(() => {
    setFound(null);
    setLookErr(null);
    if (!pasted || shown.length) return;
    let live = true;
    onImport(query)
      .then((t) => {
        if (live) setFound(t);
      })
      .catch(() => {
        if (live) setLookErr(`Not a token contract on ${net.name}.`);
      });
    return () => {
      live = false;
    };
    // shown follows from query.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, pasted, onImport]);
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
        <input autoFocus placeholder={`Search, or paste any ${net.name} token address (0x…)`} aria-label="Search tokens or paste an address" value={q} onChange={(e) => setQ(e.target.value)} />
      </label>
      <div className="swap-chips">
        {net.chips.map((s) => net.majors.find((m) => m.symbol === s)).filter((m): m is TokenInfo => Boolean(m)).map((m) => (
          <button key={m.symbol} type="button" className="swap-pill" onClick={() => onPick(m.symbol)}>
            <TokenMark info={m} size={18} /> {m.symbol}
          </button>
        ))}
      </div>
      <ul className="swap-token-list">
        {shown.map((t) => (
          <li key={keyOf(t)}>
            <button type="button" onClick={() => onPick(keyOf(t))} className={keyOf(t) === current ? "is-current" : ""}>
              <TokenMark info={t} size={34} />
              <span className="flex flex-col items-start">
                <strong>{t.symbol}</strong>
                <small>{t.custom ? `${t.name} · checked before any quote` : t.name}</small>
              </span>
              {keyOf(t) === current && <Check size={16} className="ml-auto" aria-hidden="true" />}
            </button>
          </li>
        ))}
        {found && (
          <li>
            <button type="button" onClick={() => onPick(keyOf(found))}>
              <TokenMark info={found} size={34} />
              <span className="flex flex-col items-start">
                <strong>{found.symbol}</strong>
                <small>{found.name} · unlisted: token-verdict runs first, AVOID or UNKNOWN is refused</small>
              </span>
              <ShieldCheck size={16} className="ml-auto text-[color:var(--success)]" aria-hidden="true" />
            </button>
          </li>
        )}
        {pasted && !found && !lookErr && !shown.length && <li className="swap-empty">Reading the token on {net.name}…</li>}
        {lookErr && <li className="swap-empty">{lookErr}</li>}
        {!pasted && shown.length === 0 && <li className="swap-empty">No listed token matches. Paste the token&apos;s {net.name} address (0x…) to check and swap it.</li>}
      </ul>
    </div>
  );
}
