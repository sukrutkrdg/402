"use client";

import { useState } from "react";
import { OUR_DATA_SUFFIX } from "@/lib/builder-suffix";
import { AlertTriangle, Check, HelpCircle, ShieldCheck, Snowflake, Zap } from "lucide-react";
import { useAccount, useSendTransaction, useSwitchChain } from "wagmi";
import { useX402Pay, PICK_WALLET } from "@/lib/x402-wallet";
import type { Connector } from "wagmi";
import OnrampButton from "./OnrampButton";
import { isRevokeTargetMismatch } from "@/lib/revoke-target";

interface RevokeItem {
  token: string | null;
  tokenAddress: string | null;
  spender: string | null;
  spenderLabel: string | null;
  unlimited: boolean;
  usdAtRisk: number;
  priority: "high" | "medium" | "low";
}

interface B20Holding {
  token: string;
  symbol: string | null;
  variant: string | null;
  seizable: boolean;
  freezable: boolean;
  pausedNow: boolean;
  rebase: boolean;
  walletBlocked: boolean | null;
  risk: "high" | "medium" | "low";
}

interface B20Result {
  b20Count: number;
  seizableCount: number;
  blockedCount: number;
  verdict: "action_required" | "exposed" | "clear" | "clear_partial" | "no_b20" | "unknown";
  holdings: B20Holding[];
  recommendation: string;
  unreadableCount?: number;
  degraded?: boolean;
}

const short = (a?: string | null) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—");

/**
 * "Protect your wallet" — scans a wallet's token approvals (via the paid
 * approval-advisor service) and lets the user revoke risky ones one tap at a
 * time. Revoke is a real approve(spender, 0) transaction from the connected
 * wallet (needs a little ETH for gas on Base); the scan is the x402 micro-payment.
 */
// approve(spender, 0) with our Builder Code appended; /api/paymaster strips it before its strict check.
const approveZeroData = (spender: string) =>
  ("0x095ea7b3" + spender.slice(2).toLowerCase().padStart(64, "0") + "0".repeat(64) + OUR_DATA_SUFFIX.slice(2)) as `0x${string}`;

export default function WalletProtect() {
  const { address, isConnected, connector } = useAccount();
  const { pay, picker, setPicker, step } = useX402Pay();
  const { sendTransactionAsync } = useSendTransaction();
  const { switchChainAsync } = useSwitchChain();

  /**
   * Gas-free path: EIP-5792 wallet_sendCalls with our paymaster proxy as the
   * paymasterService capability. Smart wallets (Base App / Coinbase Smart
   * Wallet) sponsor the revoke; wallets without support return null and the
   * caller falls back to a normal (user-pays-gas) transaction.
   */
  async function sendCallsGasless(calls: Array<{ to: `0x${string}`; data: `0x${string}` }>): Promise<string | null> {
    try {
      if (!connector || !address) return null;
      const provider = (await connector.getProvider()) as {
        request: (a: { method: string; params?: unknown[] }) => Promise<unknown>;
      };
      const res = await provider.request({
        method: "wallet_sendCalls",
        params: [
          {
            version: "1.0",
            chainId: "0x2105",
            from: address,
            calls,
            capabilities: { paymasterService: { url: `${window.location.origin}/api/paymaster` } },
          },
        ],
      });
      // Return the real bundle id (so we can poll its status) or null. Never a
      // fake "submitted" sentinel — that would let the caller claim success for an
      // un-tracked bundle.
      const id = typeof res === "string" ? res : (res as { id?: string })?.id;
      return typeof id === "string" && id ? id : null;
    } catch {
      return null;
    }
  }

  /**
   * Wait for an EIP-5792 bundle to actually land. wallet_sendCalls returns a
   * bundle id immediately — the revoke is still PENDING and can revert (paymaster
   * declines, approve reverts, bundle dropped). We must NOT show "revoked" until
   * wallet_getCallsStatus confirms success, or a security tool lies about safety.
   */
  async function confirmCalls(id: string): Promise<boolean> {
    try {
      if (!connector) return false;
      const provider = (await connector.getProvider()) as {
        request: (a: { method: string; params?: unknown[] }) => Promise<unknown>;
      };
      for (let i = 0; i < 24; i++) {
        await new Promise((r) => setTimeout(r, 2500));
        let st: { status?: string | number; receipts?: Array<{ status?: string }> } | undefined;
        try {
          st = (await provider.request({ method: "wallet_getCallsStatus", params: [id] })) as typeof st;
        } catch {
          continue; // transient / not-yet-known
        }
        const receipts = st?.receipts;
        // Any reverted receipt = the revoke did NOT take effect.
        if (receipts?.some((r) => r.status === "0x0" || r.status === "0x00")) return false;
        const s = st?.status;
        const confirmed = s === "CONFIRMED" || s === "confirmed" || s === "success" || s === 200;
        if (confirmed) return !receipts || receipts.every((r) => r.status === "0x1" || r.status === undefined);
      }
      return false; // timed out without confirmation — don't claim success
    } catch {
      return false;
    }
  }

  /** Wait for a normal (user-pays-gas) tx receipt; false if reverted/not mined. */
  async function confirmTx(hash: `0x${string}`): Promise<boolean> {
    try {
      if (!connector) return false;
      const provider = (await connector.getProvider()) as {
        request: (a: { method: string; params?: unknown[] }) => Promise<unknown>;
      };
      for (let i = 0; i < 24; i++) {
        await new Promise((r) => setTimeout(r, 2500));
        const rcpt = (await provider.request({ method: "eth_getTransactionReceipt", params: [hash] }).catch(() => null)) as { status?: string } | null;
        if (rcpt?.status) return rcpt.status === "0x1";
      }
      return false;
    } catch {
      return false;
    }
  }

  const [addr, setAddr] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [queue, setQueue] = useState<RevokeItem[] | null>(null);
  // The wallet the queue belongs to. The address box follows the connected account,
  // so without this a switch to another account after the scan would "revoke"
  // the first wallet's approvals from the second (a no-op that still says done).
  const [scannedFor, setScannedFor] = useState<string | null>(null);
  const [summary, setSummary] = useState<{ totalUsdAtRisk: number; highPriorityCount: number; recommendation: string } | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [done, setDone] = useState<Set<string>>(new Set());
  const [b20, setB20] = useState<B20Result | null>(null);
  const [b20Busy, setB20Busy] = useState(false);
  // Which scan the wallet picker should resume after the user chooses a connector.
  const [action, setAction] = useState<"approvals" | "b20">("approvals");

  const target = (addr.trim() || address || "").trim();
  const valid = /^0x[0-9a-fA-F]{40}$/.test(target);
  const scanned = scannedFor ?? target;
  const revokeMismatch = Boolean(isConnected) && /^0x[0-9a-fA-F]{40}$/.test(scanned) && isRevokeTargetMismatch(scanned, address);
  const mismatchMessage = `Scanned wallet ${short(scanned)} is not the connected wallet ${short(address)}. Connect the scanned wallet to revoke.`;

  async function scan(chosen?: Connector) {
    if (!valid) {
      setErr("Enter a wallet address, or connect your wallet.");
      return;
    }
    setAction("approvals");
    setBusy(true);
    setErr(null);
    setQueue(null);
    setScannedFor(null);
    setSummary(null);
    try {
      const r = await pay(`/api/x402/approval-advisor?address=${target}`, chosen);
      if (r === PICK_WALLET) {
        setBusy(false);
        return;
      }
      const text = await r.text();
      const j = JSON.parse(text);
      if (!r.ok) {
        const m = (j.error as string) || `Scan failed (${r.status})`;
        throw new Error(/insufficient|balance|settle|402/i.test(m) ? `${m} — you may be out of USDC on Base.` : m);
      }
      const d = j.data ?? {};
      setQueue((d.revokeQueue ?? []) as RevokeItem[]);
      setScannedFor(target);
      setSummary({
        totalUsdAtRisk: d.totalUsdAtRisk ?? 0,
        highPriorityCount: d.highPriorityCount ?? 0,
        recommendation: d.recommendation ?? "",
      });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Scan failed");
    } finally {
      setBusy(false);
    }
  }

  /** B20 exposure scan — Base-native freeze/seize powers ERC-20 tools can't see. */
  async function scanB20(chosen?: Connector) {
    if (!valid) {
      setErr("Enter a wallet address, or connect your wallet.");
      return;
    }
    setAction("b20");
    setB20Busy(true);
    setErr(null);
    setB20(null);
    try {
      const r = await pay(`/api/x402/b20-portfolio?wallet=${target}`, chosen);
      if (r === PICK_WALLET) {
        setB20Busy(false);
        return;
      }
      const text = await r.text();
      const j = JSON.parse(text);
      if (!r.ok) {
        const m = (j.error as string) || `Scan failed (${r.status})`;
        throw new Error(/insufficient|balance|settle|402/i.test(m) ? `${m} — you may be out of USDC on Base.` : m);
      }
      const d = j.data ?? {};
      setB20({
        b20Count: d.b20Count ?? 0,
        seizableCount: d.seizableCount ?? 0,
        blockedCount: d.blockedCount ?? 0,
        verdict: d.verdict ?? "no_b20",
        holdings: (d.holdings ?? []) as B20Holding[],
        recommendation: d.recommendation ?? "",
        unreadableCount: d.unreadableCount,
      });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Scan failed");
    } finally {
      setB20Busy(false);
    }
  }

  async function revoke(item: RevokeItem) {
    if (!item.tokenAddress || !item.spender) return;
    if (!isConnected) {
      setErr("Connect your wallet to revoke (revoking is a transaction from your wallet).");
      return;
    }
    if (revokeMismatch) {
      setErr(mismatchMessage);
      return;
    }
    const id = `${item.tokenAddress}-${item.spender}`;
    setRevoking(id);
    setErr(null);
    try {
      // approve(spender, 0) — sets the allowance to zero, killing the approval.
      const data = approveZeroData(item.spender);
      // Gas-free first (smart wallets via paymaster); fall back to a normal tx.
      // Only mark "revoked" after the tx/bundle is actually confirmed on-chain —
      // never on mere submission (it can still revert / be declined).
      const gasless = await sendCallsGasless([{ to: item.tokenAddress as `0x${string}`, data }]);
      const ok = gasless
        ? await confirmCalls(gasless)
        : await (async () => {
            // The approvals live on Base: send there, never on whatever chain the wallet is on
            // (approve() to a code-less address elsewhere "succeeds" and would read as revoked).
            await switchChainAsync({ chainId: 8453 });
            return confirmTx(await sendTransactionAsync({ to: item.tokenAddress as `0x${string}`, data, chainId: 8453 }));
          })();
      if (ok) setDone((s) => new Set(s).add(id));
      else setErr("Revoke didn't confirm on-chain (it may have been rejected, reverted, or is still pending). The allowance may still be live — retry and check your wallet.");
    } catch (e) {
      setErr(e instanceof Error ? e.message.slice(0, 160) : "Revoke failed");
    } finally {
      setRevoking(null);
    }
  }

  /** One-signature, gas-free batch revoke (smart wallets only). */
  async function revokeAll() {
    if (!isConnected || !queue) return;
    if (revokeMismatch) {
      setErr(mismatchMessage);
      return;
    }
    const pending = queue.filter((it) => it.tokenAddress && it.spender && !done.has(`${it.tokenAddress}-${it.spender}`));
    if (pending.length === 0) return;
    setRevoking("all");
    setErr(null);
    try {
      const calls = pending.map((it) => ({ to: it.tokenAddress as `0x${string}`, data: approveZeroData(it.spender!) }));
      const gasless = await sendCallsGasless(calls);
      if (!gasless) {
        setErr("One-tap batch revoke needs a smart wallet (Base App). Revoke items individually instead.");
      } else if (await confirmCalls(gasless)) {
        // Only mark done once the batch actually confirmed on-chain.
        setDone((s) => {
          const n = new Set(s);
          for (const it of pending) n.add(`${it.tokenAddress}-${it.spender}`);
          return n;
        });
      } else {
        setErr("Batch revoke didn't confirm on-chain (rejected, reverted, or still pending). Those allowances may still be live — retry and check your wallet.");
      }
    } finally {
      setRevoking(null);
    }
  }

  const prCls = (p: string) =>
    p === "high" ? "text-red-300" : p === "medium" ? "text-amber-300" : "text-gray-400";

  return (
    <div className="flex flex-col gap-3">
      <p className="text-[11px] leading-relaxed text-gray-400">
        Token approvals are the #1 way wallets get drained. Scan yours, then revoke anything risky —
        one tap each. Scan costs a few cents (x402). Revoking is{" "}
        <strong className="text-emerald-300">gas-free on smart wallets</strong> (Base App — we
        sponsor it); other wallets pay normal gas.
      </p>

      <input
        className="rounded-xl border border-base-line bg-black/40 px-4 py-2.5 text-sm outline-none focus:border-base-blue"
        placeholder={address ? `${short(address)} (connected) — or paste another 0x…` : "0x… wallet address"}
        value={addr}
        onChange={(e) => setAddr(e.target.value)}
      />

      {revokeMismatch && (
        <p role="alert" className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-300">
          {mismatchMessage} Revoke is disabled until then.
        </p>
      )}

      <button
        onClick={() => scan()}
        disabled={busy || b20Busy || !valid}
        className="btn-primary !py-2 text-sm disabled:opacity-40"
      >
        {busy ? (step ?? "Scanning…") : <><ShieldCheck size={14} aria-hidden="true" /> Scan approvals · $0.05</>}
      </button>

      <button
        onClick={() => scanB20()}
        disabled={busy || b20Busy || !valid}
        className="btn-ghost !py-2 text-sm disabled:opacity-40"
      >
        {b20Busy ? (step ?? "Scanning B20s…") : <><Snowflake size={14} aria-hidden="true" /> Scan B20 holdings · freeze/seize risk · $0.06</>}
      </button>

      {picker && (
        <div className="card flex flex-col gap-2 border-base-blue/30 bg-base-blue/10 p-3">
          <span className="text-[11px] text-sky-200">Choose a wallet to pay with:</span>
          <div className="flex flex-wrap gap-2">
            {picker.map((c) => (
              <button
                key={c.uid}
                onClick={() => (action === "b20" ? scanB20(c) : scan(c))}
                className="btn-ghost !px-3 !py-1.5 text-xs"
              >
                {c.name}
              </button>
            ))}
            <button onClick={() => setPicker(null)} className="btn-ghost !px-3 !py-1.5 text-xs opacity-60">
              Cancel
            </button>
          </div>
        </div>
      )}

      {err && (
        <div className="flex flex-col gap-2">
          <div className="card border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300">{err}</div>
          {/insufficient|balance|settle|402/i.test(err) && <OnrampButton />}
        </div>
      )}

      {summary && (
        <div className="card p-3 text-xs">
          <div className="font-semibold">
            {queue?.length ?? 0} approval{(queue?.length ?? 0) === 1 ? "" : "s"} ·{" "}
            <span className="text-emerald-300">${summary.totalUsdAtRisk}</span> at risk ·{" "}
            <span className="text-red-300">{summary.highPriorityCount} high-priority</span>
          </div>
          <p className="mt-1 text-gray-400">{summary.recommendation}</p>
        </div>
      )}

      {queue && queue.filter((it) => !done.has(`${it.tokenAddress}-${it.spender}`)).length > 1 && isConnected && (
        <button
          onClick={revokeAll}
          disabled={revoking !== null || revokeMismatch}
          className="btn-primary !py-2 text-sm disabled:opacity-40"
        >
          {revoking === "all" ? "Revoking all…" : <><Zap size={14} aria-hidden="true" /> Revoke all · one signature · gas-free</>}
        </button>
      )}

      {queue && queue.length > 0 && (
        <div className="card divide-y divide-base-line/60">
          {queue.map((it) => {
            const id = `${it.tokenAddress}-${it.spender}`;
            const isDone = done.has(id);
            return (
              <div key={id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className={`font-semibold ${prCls(it.priority)}`}>{it.priority.toUpperCase()}</span>
                    <span className="truncate font-medium">{it.token ?? short(it.tokenAddress)}</span>
                    {it.unlimited && <span className="pill !px-1.5 !py-0 !text-[9px] text-amber-300">∞</span>}
                  </div>
                  <div className="mt-0.5 truncate text-[10px] text-gray-500">
                    → {it.spenderLabel ?? short(it.spender)} · ${it.usdAtRisk} at risk
                  </div>
                </div>
                {isDone ? (
                  <span className="shrink-0 text-emerald-300"><Check size={13} aria-hidden="true" /> revoked</span>
                ) : (
                  <button
                    onClick={() => revoke(it)}
                    disabled={revoking === id || revokeMismatch}
                    className="btn-ghost shrink-0 !px-3 !py-1 text-[11px]"
                  >
                    {revoking === id ? "…" : "Revoke"}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {queue && queue.length === 0 && (
        <div className="card p-3 text-xs text-emerald-300"><Check size={13} aria-hidden="true" /> No risky approvals found — your wallet looks clean.</div>
      )}

      {b20 && (
        <div className="card p-3 text-xs">
          <div className="font-semibold">
            {b20.verdict === "action_required" ? (
              <span className="text-red-300"><AlertTriangle size={13} aria-hidden="true" /> You are blocked/seizable on {b20.blockedCount} B20 token{b20.blockedCount === 1 ? "" : "s"}</span>
            ) : b20.verdict === "exposed" ? (
              <span className="text-amber-300"><Snowflake size={13} aria-hidden="true" /> {b20.seizableCount} of {b20.b20Count} B20 holding{b20.b20Count === 1 ? "" : "s"} can be frozen/seized</span>
            ) : b20.verdict === "clear" ? (
              <span className="text-emerald-300"><Check size={13} aria-hidden="true" /> {b20.b20Count} B20 holding{b20.b20Count === 1 ? "" : "s"} — no active freeze/seize powers</span>
            ) : b20.verdict === "clear_partial" ? (
              <span className="text-amber-300">◑ {b20.b20Count} B20 holding{b20.b20Count === 1 ? "" : "s"} — clean so far, some could not be fully checked</span>
            ) : b20.verdict === "unknown" ? (
              <span className="text-amber-300"><HelpCircle size={13} aria-hidden="true" /> Could not read your B20 holdings — re-scan shortly</span>
            ) : (
              <span className="text-gray-400">No B20 (Base-native) tokens in this wallet</span>
            )}
          </div>
          {b20.recommendation && <p className="mt-1 text-gray-400">{b20.recommendation}</p>}
          {(b20.unreadableCount ?? 0) > 0 && (
            <p className="mt-1 text-amber-300/80">{b20.unreadableCount} token{b20.unreadableCount === 1 ? "" : "s"} could not be read — rescan shortly.</p>
          )}
        </div>
      )}

      {b20 && b20.holdings.length > 0 && (
        <div className="card divide-y divide-base-line/60">
          {b20.holdings.map((h) => (
            <div key={h.token} className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className={`font-semibold ${prCls(h.risk)}`}>{h.risk.toUpperCase()}</span>
                  <span className="truncate font-medium">{h.symbol ?? short(h.token)}</span>
                  {h.variant && <span className="pill !px-1.5 !py-0 !text-[9px] text-gray-400">{h.variant}</span>}
                </div>
                <div className="mt-0.5 flex flex-wrap gap-x-2 text-[10px] text-gray-500">
                  {h.walletBlocked === true && <span className="text-red-300">YOU ARE BLOCKED</span>}
                  {h.seizable && <span className="text-red-300">seizable</span>}
                  {h.freezable && <span className="text-amber-300">transfer-gated</span>}
                  {h.pausedNow && <span className="text-red-300">paused now</span>}
                  {h.rebase && <span>rebase</span>}
                  {!h.seizable && !h.freezable && !h.pausedNow && !h.rebase && <span className="text-emerald-300">clean</span>}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
