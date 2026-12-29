"use client";

import { useState, type FormEvent } from "react";
import type { CheckStatus, Grant, WalletCheck } from "@/lib/wallet-check-types";

const VERDICT: Record<WalletCheck["verdict"], { title: string; text: string; cls: string }> = {
  action_required: { title: "Act on this", text: "At least one risky permission can move funds from this wallet. Start with the ones marked high risk.", cls: "text-[color:var(--danger)]" },
  review: { title: "Review these permissions", text: "Someone can move funds without a new signature. Keep only the permissions you still use.", cls: "text-[color:var(--warning)]" },
  clean: { title: "Nothing found", text: "None of the checks below found an address that can move funds without a new signature.", cls: "text-[color:var(--success)]" },
  unknown: { title: "Could not finish", text: "Part of the data could not be read, so we cannot call this wallet clean. Try again shortly.", cls: "page-muted" },
};
const STATUS: Record<CheckStatus, { label: string; cls: string }> = {
  high: { label: "High risk", cls: "badge-danger" },
  review: { label: "Review", cls: "badge-warning" },
  ok: { label: "OK", cls: "badge-success" },
  unknown: { label: "Not read", cls: "badge-neutral" },
};
const FIRST = 10;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

function GrantCard({ g }: { g: Grant }) {
  const s = STATUS[g.level];
  return (
    <li className="page-panel flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">
          {g.assetUrl ? <a className="hover:underline" href={g.assetUrl} target="_blank" rel="noopener noreferrer">{g.asset}</a> : g.asset}
          <span className="page-muted font-normal"> · {g.kind}</span>
        </h3>
        <span className={`badge ${s.cls}`}>{s.label}</span>
      </div>
      <p className="break-words text-sm">
        <a className="page-link" href={g.spenderUrl} target="_blank" rel="noopener noreferrer">{g.spenderLabel ?? short(g.spender)}</a>{" "}
        can take: <strong>{g.amount}</strong>
        {g.held !== null && <> (you hold {g.held})</>}
        {g.usdAtRisk !== null && g.usdAtRisk > 0 && <> · ${g.usdAtRisk.toLocaleString("en-US")} at risk now</>}
      </p>
      <p className="page-small page-muted break-words">{g.why}</p>
      <p className="page-small">
        {g.revoke.url ? <a className="page-link" href={g.revoke.url} target="_blank" rel="noopener noreferrer">{g.revoke.text}</a> : g.revoke.text}
        {g.revoke.command && <>: <code className="codechip break-all">{g.revoke.command}</code></>}
      </p>
    </li>
  );
}

export default function WalletCheckClient() {
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<WalletCheck | null>(null);
  const [shown, setShown] = useState(FIRST);

  async function check(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setResult(null);
    setShown(FIRST);
    try {
      const res = await fetch("/api/wallet-check", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address: address.trim() }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json) throw new Error(json?.error ?? "The check did not finish. Please try again.");
      setResult(json as WalletCheck);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The check did not finish. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const v = result && VERDICT[result.verdict];
  return (
    <div className="flex flex-col gap-6">
      <form onSubmit={check} className="page-panel flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="field min-w-0 flex-1">
          <label htmlFor="wallet">Wallet address</label>
          <input id="wallet" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="0x… or a Solana address" autoComplete="off" spellCheck={false} required maxLength={64} />
        </div>
        <button type="submit" className="btn btn-primary" disabled={busy || !address.trim()}>{busy ? "Checking…" : "Check wallet"}</button>
      </form>

      <div aria-live="polite" className="flex flex-col gap-6">
        {busy && <p className="page-muted text-sm">Reading approvals and permissions. A wallet with many of them can take 10 seconds.</p>}
        {error && <p className="text-sm text-[color:var(--danger)]">{error}</p>}
        {result && v && (
          <>
            <section className="page-panel flex flex-col gap-4">
              <div>
                <p className="page-small page-muted">{result.chain === "base" ? "Base" : "Solana"} · {short(result.wallet)}</p>
                <h2 className={`text-2xl font-semibold ${v.cls}`}>{v.title}</h2>
                <p className="text-sm">{v.text}</p>
                {result.usdAtRisk !== null && result.usdAtRisk > 0 && <p className="text-sm">Reachable through token approvals right now: <strong>${result.usdAtRisk.toLocaleString("en-US")}</strong></p>}
              </div>
              <ul className="flex flex-col gap-3">
                {result.checks.map((c) => (
                  <li key={c.id} className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-3">
                    <span className={`badge shrink-0 ${STATUS[c.status].cls}`}>{STATUS[c.status].label}</span>
                    <span className="min-w-0 break-words text-sm"><strong>{c.title}.</strong> {c.detail}</span>
                  </li>
                ))}
              </ul>
            </section>
            {result.grants.length > 0 && (
              <section className="flex flex-col gap-3">
                <h2 className="text-xl font-semibold">Who can move funds</h2>
                <ul className="flex flex-col gap-3">
                  {result.grants.slice(0, shown).map((g, i) => <GrantCard key={i} g={g} />)}
                </ul>
                {result.grants.length > shown && (
                  <button type="button" className="btn btn-secondary self-start" onClick={() => setShown((n) => n + 25)}>
                    Show more ({result.grants.length - shown} left)
                  </button>
                )}
                {result.omitted > 0 && <p className="page-small page-muted">{result.omitted} more are not listed here.</p>}
              </section>
            )}
          </>
        )}
      </div>

      <section className="page-panel page-panel-muted flex flex-col gap-2 text-sm">
        <h2 className="text-lg font-semibold">What this does not cover</h2>
        <p>
          It looks at Base and Solana only. It does not cover NFT approvals, off-chain signatures such as Permit2, or a
          leaked private key. If a key leaked, revoking is not enough: move the funds to a new wallet.
        </p>
        <p>
          Building an agent? The same checks are paid APIs:{" "}
          <a className="page-link" href="/services">agent-wallet-audit</a> for Base and sol-wallet-audit for Solana. Not financial advice.
        </p>
      </section>
    </div>
  );
}
