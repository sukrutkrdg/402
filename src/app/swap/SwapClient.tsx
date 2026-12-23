"use client";

/**
 * Swap across chains through NEAR Intents, for people. Three steps:
 *  1. pick what you pay and what you receive (chain, then token) and see the live
 *     price as you type (/api/swap/cross-preview, a dry quote with our fee in it);
 *  2. get a one-time deposit address (/api/swap/quote) and send exactly the quoted
 *     amount there: by QR / copy from any wallet, or from a connected EVM wallet
 *     when the origin is an EVM chain (you sign; the token and amount are checked
 *     against the pinned table first);
 *  3. watch it settle (/api/swap/status).
 * Addresses are checked against their chain here and again on the server.
 * Nothing is held by us: the deposit address belongs to 1Click.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, Check, Wallet } from "lucide-react";
import QRCode from "qrcode";
import { erc20Abi, formatUnits, parseUnits } from "viem";
import { gasReserve } from "@/lib/amount-presets";
import AmountPresets from "./AmountPresets";
import RecentSwaps, { remember } from "./RecentSwaps";
import { useAccount, useBalance, useConnect, useDisconnect, useReadContract, useSendTransaction, useSwitchChain, useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import { CROSS_CHAINS, addressHint, addressProblem, crossAsset, crossParam, type CrossChain } from "@/lib/cross-chain-page";
import { SWAP_CHAINS } from "../app/wagmi-config";
import { pageVisible } from "./visible";
import { normaliseAmount } from "./amount";

interface Quote {
  /** When this page got the quote (ms); a quote restored from storage shows it. */
  savedAt?: number;
  /** The wallet transaction that funded this quote, kept so a reload never offers to send it again. */
  sentTx?: string;
  from: { symbol: string; chain: string; contract?: string | null; decimals?: number };
  to: { symbol: string; chain: string };
  deposit: { address: string; memo: string | null; chain: string; asset: string; amount: string; amountBaseUnits?: string; sendBefore: string };
  amountOut: string;
  amountOutUsd: number | null;
  minAmountOut: string;
  amountInUsd: number | null;
  timeEstimateSec: number | null;
  distributionFeeBps: number;
  tokenSafety: { verdict: string; reasons: string[] } | null;
  /** The page's `SYM@chain` of the origin, kept so "send from wallet" checks against the pinned table. */
  fromParam?: string;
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
interface Preview {
  amountOut: string;
  amountOutUsd: number | null;
  amountInUsd: number | null;
  costPct: number | null;
  timeEstimateSec: number | null;
  serviceFeeBps: number;
}
interface Side {
  chain: string;
  sym: string;
}

const KEY = "x402-swap-pending";
/** Stop offering to send this close to the deadline: a wallet confirmation can take minutes. */
const SEND_MARGIN_MS = 2 * 60_000;
const chainOf = (key: string): CrossChain => CROSS_CHAINS.find((c) => c.key === key) ?? CROSS_CHAINS[0];
const chainName = (key: string) => CROSS_CHAINS.find((c) => c.key === key)?.name ?? key;
const fmt = (v: string | number, digits = 6) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  return n >= 1000 ? n.toLocaleString(undefined, { maximumFractionDigits: 2 }) : Number(n.toPrecision(digits)).toString();
};
const validAmount = (a: string) => /^\d*\.?\d+$/.test(a) && Number(a) > 0;

function CopyRow({ label, value }: { label: string; value: string }) {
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

function Picker({ label, side, onChange, children, sub }: { label: string; side: Side; onChange: (s: Side) => void; children: React.ReactNode; sub?: React.ReactNode }) {
  const chain = chainOf(side.chain);
  return (
    <div className="swap-box">
      <div className="swap-box-top">
        <span>{label}</span>
        <select
          className="xc-select xc-chain"
          aria-label={`${label}: chain`}
          value={side.chain}
          onChange={(e) => {
            const next = chainOf(e.target.value);
            onChange({ chain: next.key, sym: next.tokens.some((t) => t.sym === side.sym) ? side.sym : next.tokens[0].sym });
          }}
        >
          {CROSS_CHAINS.map((c) => (
            <option key={c.key} value={c.key}>
              on {c.name}
            </option>
          ))}
        </select>
      </div>
      <div className="swap-box-row">
        {children}
        <select className="xc-select" aria-label={`${label}: token`} value={side.sym} onChange={(e) => onChange({ ...side, sym: e.target.value })}>
          {chain.tokens.map((t) => (
            <option key={t.sym} value={t.sym}>
              {t.sym}
            </option>
          ))}
        </select>
      </div>
      {sub && <div className="xc-sub">{sub}</div>}
    </div>
  );
}

function AddressField({ label, chain, value, onChange, wallet }: { label: string; chain: CrossChain; value: string; onChange: (v: string) => void; wallet?: string }) {
  const [touched, setTouched] = useState(false);
  const problem = addressProblem(chain, value);
  const show = touched && value.length > 0;
  return (
    <label className="xc-field">
      <span className="flex items-center justify-between gap-2">
        <span>
          {label} — your {chain.name} address
        </span>
        {wallet && chain.kind === "evm" && value.toLowerCase() !== wallet.toLowerCase() && (
          <button type="button" className="xc-inline-btn" onClick={() => onChange(wallet)}>
            Use connected wallet
          </button>
        )}
      </span>
      <input
        placeholder={addressHint(chain.kind)}
        value={value}
        spellCheck={false}
        autoComplete="off"
        aria-invalid={show && !!problem}
        onBlur={() => setTouched(true)}
        onChange={(e) => {
          setTouched(true);
          onChange(e.target.value.trim());
        }}
      />
      {show && (problem ? <span className="xc-bad">{problem}</span> : <span className="xc-ok"><Check size={12} aria-hidden="true" /> {chain.name} address</span>)}
    </label>
  );
}

function Steps({ at }: { at: 0 | 1 | 2 | 3 }) {
  const names = ["Quote", "Send", "Swap", "Done"];
  return (
    <ol className="xc-steps" aria-label="Progress">
      {names.map((n, i) => (
        <li key={n} className={i < at ? "is-done" : i === at ? "is-on" : ""}>
          {i < at ? <Check size={11} aria-hidden="true" /> : <span>{i + 1}</span>} {n}
        </li>
      ))}
    </ol>
  );
}

export default function SwapClient() {
  const [from, setFrom] = useState<Side>({ chain: "base", sym: "USDC" });
  const [to, setTo] = useState<Side>({ chain: "sol", sym: "SOL" });
  // The field keeps what was typed ("1,000.50"); everything else reads the normalised number.
  const [amountText, setAmount] = useState("");
  const amount = normaliseAmount(amountText);
  const [recipient, setRecipient] = useState("");
  const [refundTo, setRefundTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [sentChainId, setSentChainId] = useState<number | undefined>(undefined);
  // "Sent" means mined: a hash the wallet returned can still revert or drop.
  const sentReceipt = useWaitForTransactionReceipt({ hash: (sent ?? undefined) as `0x${string}` | undefined, chainId: sentChainId, query: { enabled: Boolean(sent && sentChainId) } });
  const sentStatus: "pending" | "success" | "reverted" | "unknown" = !sent
    ? "unknown"
    : sentReceipt.data
      ? sentReceipt.data.status === "success" ? "success" : "reverted"
      : sentReceipt.isError ? "unknown" : "pending";
  const [sendError, setSendError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const { address, isConnected, chainId } = useAccount();
  const { connectAsync, connectors } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChainAsync } = useSwitchChain();
  const { sendTransactionAsync } = useSendTransaction();
  const { writeContractAsync } = useWriteContract();

  const fromChain = chainOf(from.chain);
  const toChain = chainOf(to.chain);

  // The connected wallet's balance of what it pays, on the chain it pays from (EVM chains only).
  const payToken = fromChain.tokens.find((t) => t.sym === from.sym);
  const balChain = SWAP_CHAINS.find((c) => c.id === fromChain.evmId)?.id;
  const canReadBal = Boolean(isConnected && address && balChain && payToken);
  const nativeBal = useBalance({ address, chainId: balChain, query: { enabled: canReadBal && !payToken?.contract, refetchInterval: 15_000 } });
  const tokenBal = useReadContract({
    address: (payToken?.contract ?? undefined) as `0x${string}` | undefined,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId: balChain,
    query: { enabled: canReadBal && Boolean(payToken?.contract), refetchInterval: 15_000 },
  });
  const payBalance: bigint | null = !canReadBal || !payToken ? null : payToken.contract ? ((tokenBal.data as bigint | undefined) ?? null) : (nativeBal.data?.value ?? null);

  // A pending swap survives a closed tab: the deposit address is how you check on it.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) {
        const q = JSON.parse(raw) as Quote;
        // A damaged entry must not crash the page (Start over would be unreachable).
        if (q?.deposit?.address && typeof q.deposit.sendBefore === "string" && !Number.isNaN(Date.parse(q.deposit.sendBefore))) {
          setQuote(q);
          if (q.sentTx) setSent(q.sentTx);
        } else localStorage.removeItem(KEY);
      }
    } catch {
      /* no storage */
    }
  }, []);

  // A connected EVM wallet fills the EVM side(s); a value it filled is cleared when that side stops being EVM.
  const filled = useRef<{ r: string | null; f: string | null }>({ r: null, f: null });
  useEffect(() => {
    const w = isConnected && address ? address : null;
    if (toChain.kind === "evm") {
      if (w && !recipient) {
        setRecipient(w);
        filled.current.r = w;
      }
    } else if (filled.current.r && recipient === filled.current.r) {
      setRecipient("");
      filled.current.r = null;
    }
    if (fromChain.kind === "evm") {
      if (w && !refundTo) {
        setRefundTo(w);
        filled.current.f = w;
      }
    } else if (filled.current.f && refundTo === filled.current.f) {
      setRefundTo("");
      filled.current.f = null;
    }
    // Only when the wallet or a chain changes, not on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, isConnected, toChain.kind, fromChain.kind]);

  // Live price while typing: a dry quote, debounced, the stale one dropped.
  useEffect(() => {
    setPreview(null);
    setPreviewError(null);
    if (!validAmount(amount) || (from.chain === to.chain && from.sym === to.sym)) return;
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      setPreviewing(true);
      try {
        const qs = new URLSearchParams({ from: crossParam(from.chain, from.sym), to: crossParam(to.chain, to.sym), amount });
        const r = await fetch(`/api/swap/cross-preview?${qs}`, { signal: ctl.signal });
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || `Error ${r.status}`);
        setPreview(j as Preview);
      } catch (e) {
        if ((e as Error).name !== "AbortError") setPreviewError((e as Error).message);
      } finally {
        if (!ctl.signal.aborted) setPreviewing(false);
      }
    }, 550);
    return () => {
      clearTimeout(t);
      ctl.abort();
      setPreviewing(false);
    };
  }, [from, to, amount]);

  // Past the deadline with nothing deposited, the address is dead: stop polling and say so.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!quote) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [quote]);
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
    const id = setInterval(() => pageVisible() && tick(), 15_000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [quote, status?.done, expired]);

  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    if (!quote) {
      setQr(null);
      return;
    }
    QRCode.toDataURL(quote.deposit.address, { margin: 1, width: 264 })
      .then(setQr)
      .catch(() => setQr(null));
  }, [quote]);

  // "Send from wallet": only when the quote's origin token and amount are exactly what the pinned table says.
  const walletSend = useMemo(() => {
    if (!quote?.fromParam) return null;
    const a = crossAsset(quote.fromParam);
    if (!a || a.chain.kind !== "evm" || !a.chain.evmId || a.chain.key !== quote.deposit.chain) return null;
    if (!/^0x[0-9a-fA-F]{40}$/.test(quote.deposit.address) || quote.deposit.memo) return null;
    // Native coin: both null. ERC-20: the quote's contract must be the pinned one.
    if ((quote.from.contract ? quote.from.contract.toLowerCase() : null) !== a.token.contract) return null;
    if (quote.from.decimals !== a.token.decimals) return null;
    let units: bigint;
    try {
      units = parseUnits(quote.deposit.amount, a.token.decimals);
    } catch {
      return null;
    }
    if (!quote.deposit.amountBaseUnits || units.toString() !== quote.deposit.amountBaseUnits || units <= BigInt(0)) return null;
    return { chainId: a.chain.evmId, token: a.token, units, to: quote.deposit.address as `0x${string}` };
  }, [quote]);

  // The wallet's balance of exactly what the quote asks it to send, on that chain.
  const sendChain = SWAP_CHAINS.find((c) => c.id === walletSend?.chainId)?.id;
  const sendNative = useBalance({ address, chainId: sendChain, query: { enabled: Boolean(address && sendChain && walletSend && !walletSend.token.contract), refetchInterval: 15_000 } });
  const sendToken = useReadContract({
    address: (walletSend?.token.contract ?? undefined) as `0x${string}` | undefined,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId: sendChain,
    query: { enabled: Boolean(address && sendChain && walletSend?.token.contract), refetchInterval: 15_000 },
  });
  const sendBalance: bigint | null = !walletSend ? null : walletSend.token.contract ? ((sendToken.data as bigint | undefined) ?? null) : (sendNative.data?.value ?? null);
  const shortOfFunds = walletSend !== null && sendBalance !== null && sendBalance < walletSend.units;

  const recipientProblem = addressProblem(toChain, recipient);
  const refundProblem = addressProblem(fromChain, refundTo);
  const same = from.chain === to.chain && from.sym === to.sym;

  async function getQuote(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const fromParam = crossParam(from.chain, from.sym);
      const r = await fetch("/api/swap/quote", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ from: fromParam, to: crossParam(to.chain, to.sym), amount, recipient: recipient.trim(), refundTo: refundTo.trim() }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `Error ${r.status}`);
      const q = { ...(j as Quote), fromParam, savedAt: Date.now() };
      setNow(Date.now());
      setQuote(q);
      remember({ address: q.deposit.address, send: `${q.deposit.amount} ${q.deposit.asset} on ${chainName(q.deposit.chain)}`, receive: `${q.to.symbol} on ${chainName(q.to.chain)}`, toChain: q.to.chain, at: Date.now() });
      try {
        localStorage.setItem(KEY, JSON.stringify(q));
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
    setSent(null);
    setSendError(null);
    try {
      localStorage.removeItem(KEY);
    } catch {
      /* no storage */
    }
  }

  async function sendFromWallet() {
    if (!walletSend || !quote) return;
    if (Date.parse(quote.deposit.sendBefore) - Date.now() < SEND_MARGIN_MS) {
      setSendError("Too close to this quote's deadline: a deposit now would arrive late and be refunded. Start over for a fresh quote.");
      return;
    }
    setSending(true);
    setSendError(null);
    try {
      if (chainId !== walletSend.chainId) await switchChainAsync({ chainId: walletSend.chainId });
      const hash = walletSend.token.contract
        ? await writeContractAsync({ address: walletSend.token.contract as `0x${string}`, abi: erc20Abi, functionName: "transfer", args: [walletSend.to, walletSend.units], chainId: walletSend.chainId })
        : await sendTransactionAsync({ to: walletSend.to, value: walletSend.units, chainId: walletSend.chainId });
      setSentChainId(walletSend.chainId);
      setSent(hash);
      try {
        localStorage.setItem(KEY, JSON.stringify({ ...quote, sentTx: hash }));
      } catch {
        /* no storage */
      }
    } catch (e) {
      const m = (e as Error).message || "";
      setSendError(/reject|denied|cancel/i.test(m) ? "You cancelled in the wallet. Nothing was sent." : m.split("\n")[0].slice(0, 200));
    } finally {
      setSending(false);
    }
  }

  const web = connectors.filter((c) => !/farcaster/i.test(c.id + c.name));
  const announced = web.filter((c) => c.type === "injected" && c.id !== "injected");
  const hasInjected = typeof window !== "undefined" && Boolean((window as unknown as { ethereum?: unknown }).ethereum);
  const walletChoices = web.filter((c) => (c.id === "injected" ? announced.length === 0 && hasInjected : true));

  const head = (
    <div className="swap-card-head">
      <span className="text-xs text-[color:var(--muted)]">Across chains · NEAR Intents</span>
      {isConnected ? (
        <button type="button" className="swap-wallet-chip" onClick={() => disconnect()} title="Disconnect">
          <Wallet size={13} aria-hidden="true" /> {address?.slice(0, 6)}…{address?.slice(-4)}
        </button>
      ) : (
        <button type="button" className="swap-wallet-chip" onClick={() => setConnectOpen((o) => !o)} aria-expanded={connectOpen}>
          <Wallet size={13} aria-hidden="true" /> Connect wallet
        </button>
      )}
    </div>
  );
  const connectList =
    connectOpen && !isConnected ? (
      <div className="flex flex-col gap-1">
        {walletChoices.length === 0 && <span className="xc-sub">No browser wallet found. You can still paste addresses and send by QR.</span>}
        {walletChoices.map((c) => (
          <button
            key={c.uid}
            type="button"
            className="xc-btn text-left"
            onClick={() => {
              connectAsync({ connector: c })
                .then(() => setConnectOpen(false))
                .catch(() => {});
            }}
          >
            {c.name}
          </button>
        ))}
      </div>
    ) : null;

  if (quote) {
    const fresh = quote.deposit.chain === "near" && /^[0-9a-f]{64}$/.test(quote.deposit.address);
    if (expired) {
      return (
        <div className="flex flex-col gap-3">
          <div className="swap-alert swap-alert-warning">
            This quote expired on {new Date(quote.deposit.sendBefore).toLocaleString()} and nothing was deposited. Do not send to its address: get a new quote.
          </div>
          <button type="button" onClick={reset} className="swap-cta">New swap</button>
        </div>
      );
    }
    const st = status?.status ?? "PENDING_DEPOSIT";
    const failed = st === "REFUNDED" || st === "FAILED";
    const at: 0 | 1 | 2 | 3 = st === "SUCCESS" ? 3 : st === "PROCESSING" || st === "KNOWN_DEPOSIT_TX" ? 2 : 1;
    const left = Math.max(0, Date.parse(quote.deposit.sendBefore) - now);
    const hh = Math.floor(left / 3_600_000);
    const mm = Math.floor((left % 3_600_000) / 60_000);
    const ss = Math.floor((left % 60_000) / 1000);
    const leftText = hh > 0 ? `${hh}h ${mm}m` : `${mm}:${String(ss).padStart(2, "0")}`;
    // Sending is offered only while nothing has arrived and there is time for it to land.
    const tooLate = left < SEND_MARGIN_MS;
    const canSend = !tooLate && (st === "PENDING_DEPOSIT" || st === "NOT_FOUND");
    const explorer = walletSend ? SWAP_CHAINS.find((c) => c.id === walletSend.chainId)?.blockExplorers?.default.url : undefined;
    return (
      <div className="flex flex-col gap-3">
        {head}
        <Steps at={at} />
        <div className="swap-box">
          <div className="swap-box-top"><span>You send</span><span>on {chainName(quote.deposit.chain)}</span></div>
          <div className="xc-big">{quote.deposit.amount} {quote.deposit.asset}</div>
        </div>
        <div className="swap-box">
          <div className="swap-box-top"><span>You receive about</span><span>on {chainName(quote.to.chain)}</span></div>
          <div className="xc-big xc-good">
            {fmt(quote.amountOut)} {quote.to.symbol}
            {quote.amountOutUsd !== null && <small> ≈ ${quote.amountOutUsd.toFixed(2)}</small>}
          </div>
          <div className="xc-sub">at least {fmt(quote.minAmountOut)} {quote.to.symbol}</div>
        </div>

        {at === 1 && !failed && (
          <>
            <div className="xc-deposit">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {qr && <img src={qr} alt={`QR code of the deposit address ${quote.deposit.address}`} className="xc-qr" width={132} height={132} />}
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <CopyRow label={`Deposit address on ${chainName(quote.deposit.chain)}: send exactly ${quote.deposit.amount} ${quote.deposit.asset}`} value={quote.deposit.address} />
                {quote.deposit.memo && <CopyRow label="Memo (required)" value={quote.deposit.memo} />}
                <span className="xc-sub">
                  Send within <strong>{leftText}</strong>
                </span>
              </div>
            </div>
            {quote.savedAt && now - quote.savedAt > 10 * 60_000 && !sent && (
              <div className="xc-sub">
                Saved quote from {new Date(quote.savedAt).toLocaleString()}: nothing has been deposited to this address yet. Send to it, or Start over for a fresh quote.
              </div>
            )}
            {tooLate && !sent && (
              <div className="xc-sub">
                <strong>Do not send now:</strong> this quote&apos;s deadline is too close, so a deposit would arrive late and be refunded. Start over for a fresh quote.
              </div>
            )}
            {st === "INCOMPLETE_DEPOSIT" && (
              <div className="xc-sub">
                Part of the deposit has arrived, less than the quote. Do not send the full amount again: wait for NEAR Intents to refund it, or Start over.
              </div>
            )}
            {walletSend && !sent && canSend && (isConnected ? (
              <button type="button" className="swap-cta" disabled={sending || shortOfFunds} onClick={sendFromWallet}>
                {sending ? "Confirm in your wallet…" : shortOfFunds ? `Not enough ${quote.deposit.asset} in this wallet` : `Send ${quote.deposit.amount} ${quote.deposit.asset} from my wallet`}
              </button>
            ) : (
              <button type="button" className="xc-btn" onClick={() => setConnectOpen(true)}>
                Connect a wallet to send from it, or send by QR / copy
              </button>
            ))}
            {connectList}
            {sendError && <div className="swap-alert swap-alert-danger">{sendError}</div>}
            {sent && (
              <div className={`swap-alert ${sentStatus === "reverted" ? "swap-alert-danger" : sentStatus === "success" ? "swap-alert-success" : "swap-alert-warning"}`}>
                {sentStatus === "success"
                  ? "Deposit confirmed on-chain."
                  : sentStatus === "reverted"
                    ? "The deposit transaction failed on-chain — nothing was deposited. Start over for a fresh quote."
                    : sentStatus === "pending"
                      ? "Submitted — waiting for the network to confirm it."
                      : "Submitted — could not read its status; check it in the explorer."}{" "}
                {explorer ? (
                  <a href={`${explorer}/tx/${sent}`} target="_blank" rel="noopener noreferrer" className="underline">View transaction</a>
                ) : (
                  <code className="break-all">{sent}</code>
                )}{" "}
                {sentStatus !== "reverted" && "Then NEAR Intents picks it up."}
              </div>
            )}
          </>
        )}

        {quote.tokenSafety && quote.tokenSafety.verdict !== "GO" && (
          <div className="swap-alert swap-alert-warning">Token check: {quote.tokenSafety.verdict}: {quote.tokenSafety.reasons.join(" ")}</div>
        )}
        <div className={`xc-status ${st === "SUCCESS" ? "is-done" : ""}`} aria-live="polite">
          <span className="xc-dot" aria-hidden="true" />
          <span>
            <strong>{failed ? st : at === 1 ? (sent ? "Waiting for your deposit to arrive…" : "Waiting for your deposit…") : at === 3 ? "Done" : "Swapping…"}</strong>
            {status?.meaning && <> — {status.meaning}</>}
          </span>
          {status?.refunded && status.refunded !== "0" && <div className="w-full text-xs">Refunded {status.refunded}{status.refundReason ? ` (${status.refundReason})` : ""}</div>}
          {status?.destinationTxs?.map((t) => (
            <div key={t} className="w-full break-all font-mono text-xs">{t}</div>
          ))}
        </div>
        <ul className="xc-notes">
          <li>Late or short deposits are refunded to your refund address.</li>
          <li>Send from a wallet you control, not an exchange withdrawal: exchanges deduct a fee and the deposit arrives short.</li>
          {fresh && <li>If your NEAR wallet says “account does not exist”, send 0.01 NEAR to the address first, then the {quote.deposit.asset}.</li>}
          <li>
            Route: NEAR Intents. Market makers compete; the best offer is locked in this quote. Includes a {quote.distributionFeeBps / 100}% service fee
            {quote.timeEstimateSec ? ` · usually done ~${quote.timeEstimateSec}s after the deposit` : ""}.
          </li>
        </ul>
        {at === 2 && !failed ? (
          <div className="xc-sub">Your deposit arrived and the swap is running: keep this page open, or come back later — it is listed under your recent swaps.</div>
        ) : (
          <button type="button" onClick={reset} className="xc-btn self-start">{status?.done ? "New swap" : "Start over"}</button>
        )}
        <RecentSwaps exclude={quote.deposit.address} />
      </div>
    );
  }

  const canQuote = validAmount(amount) && !same && !recipientProblem && !refundProblem && !busy;
  const cta = busy
    ? "Getting a deposit address…"
    : !validAmount(amount)
      ? "Enter an amount"
      : same
        ? "Pick two different assets"
        : recipientProblem
          ? `Enter your ${toChain.name} address`
          : refundProblem
            ? `Enter your ${fromChain.name} refund address`
            : "Get deposit address";

  return (
    <form onSubmit={getQuote} className="flex flex-col gap-2">
      {head}
      {connectList}
      <Steps at={0} />
      <Picker
        label="You pay"
        side={from}
        onChange={setFrom}
        sub={
          preview?.amountInUsd != null || (payBalance !== null && payToken) ? (
            <span className="flex flex-wrap items-center justify-between gap-2">
              <span>{preview?.amountInUsd != null ? `≈ $${preview.amountInUsd.toFixed(2)}` : ""}</span>
              {payBalance !== null && payToken && (
                <span>
                  Balance {Number(formatUnits(payBalance, payToken.decimals)).toLocaleString("en-US", { maximumFractionDigits: 6 })}{" "}
                  <AmountPresets balance={payBalance} reserve={gasReserve(!payToken.contract, payToken.sym, fromChain.evmId, payToken.decimals)} decimals={payToken.decimals} onPick={setAmount} />
                </span>
              )}
            </span>
          ) : undefined
        }
      >
        <input className="swap-amount" inputMode="decimal" placeholder="0" aria-label="Amount to pay" value={amountText} onChange={(e) => setAmount(e.target.value.replace(/[^\d.,]/g, ""))} />
      </Picker>
      <div className="swap-flip-wrap">
        <button
          type="button"
          className="swap-flip"
          aria-label="Switch pay and receive"
          onClick={() => {
            setFrom(to);
            setTo(from);
            setRecipient(refundTo);
            setRefundTo(recipient);
            filled.current = { r: filled.current.f, f: filled.current.r };
          }}
        >
          <ArrowDown size={17} aria-hidden="true" />
        </button>
      </div>
      <Picker
        label="You receive"
        side={to}
        onChange={setTo}
        sub={
          previewError ? (
            <span className="xc-bad">{previewError}</span>
          ) : preview ? (
            <>
              {preview.amountOutUsd != null && <>≈ ${preview.amountOutUsd.toFixed(2)} · </>}
              {preview.costPct != null && <>fees &amp; price impact {preview.costPct}% · </>}
              {preview.timeEstimateSec ? `~${preview.timeEstimateSec}s` : "about a minute"}
            </>
          ) : undefined
        }
      >
        <div className={`swap-amount swap-amount-out ${previewing ? "opacity-50" : ""}`} aria-live="polite">
          {preview ? fmt(preview.amountOut) : previewing ? "…" : "0"}
        </div>
      </Picker>
      {preview && preview.costPct !== null && preview.costPct > 3 && (
        <div className="swap-alert swap-alert-warning">High cost: {preview.costPct}% of the value goes to fees and price impact at this size.</div>
      )}
      <AddressField label="Receive at" chain={toChain} value={recipient} onChange={setRecipient} wallet={isConnected ? address : undefined} />
      <AddressField label="Refund to" chain={fromChain} value={refundTo} onChange={setRefundTo} wallet={isConnected ? address : undefined} />
      {error && <div className="swap-alert swap-alert-danger">{error}</div>}
      <button disabled={!canQuote} className="swap-cta">
        {cta}
      </button>
      <p className="xc-sub text-center">Nothing to approve: you get a one-time address and send to it. Refunded automatically if the swap cannot complete.</p>
      <RecentSwaps />
    </form>
  );
}
