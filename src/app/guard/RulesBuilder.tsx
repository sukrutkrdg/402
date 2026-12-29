"use client";

import { useState } from "react";
import { Download } from "lucide-react";
import { CodeBlock } from "@/components/ui/CodeBlock";
import { buildGuardPolicy, defaultChoices, GUARD_CHAINS, type GuardChoices } from "@/lib/guard-policy";

export function RulesBuilder() {
  const [c, setC] = useState<GuardChoices>(() => defaultChoices("base"));
  const set = (patch: Partial<GuardChoices>) => setC((old) => ({ ...old, ...patch }));
  const chain = GUARD_CHAINS.find((x) => x.id === c.chain)!;
  const { policy, errors } = buildGuardPolicy(c);
  const json = policy ? `${JSON.stringify(policy, null, 2)}\n` : "";

  function pickChain(id: string) {
    const next = defaultChoices(id);
    // Limits carry over. Addresses do not: one that is right on this network can be wrong on the next.
    setC((old) => ({ ...old, chain: id, payees: "", x402: next.x402, swaps: next.swaps, feeMax: next.feeMax }));
  }
  function download() {
    const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "my-policy.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const money = (key: "payMax" | "payDaily" | "x402Max" | "x402Daily" | "swapMax" | "swapDaily" | "slippagePct" | "feeMax", label: string) => (
    <label className="flex flex-col gap-1 text-sm">
      {label}
      <input className="page-input px-3" inputMode="decimal" autoComplete="off" value={c[key]} onChange={(e) => set({ [key]: e.target.value })} />
    </label>
  );

  return (
    <div className="flex flex-col gap-5">
      <label className="flex flex-col gap-1 text-sm sm:max-w-xs">
        Network
        <select className="page-select px-3" value={c.chain} onChange={(e) => pickChain(e.target.value)}>
          {GUARD_CHAINS.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
      </label>

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-2 font-semibold">Payments</legend>
        <label className="flex flex-col gap-1 text-sm">
          Who may be paid (one address per line)
          <textarea className="page-input font-mono" style={{ padding: ".7rem .8rem" }} rows={3} spellCheck={false} autoComplete="off" value={c.payees} onChange={(e) => set({ payees: e.target.value })} aria-describedby="payees-hint" />
        </label>
        <p id="payees-hint" className="page-small page-muted">
          Public addresses only, never a private key. {policy && policy.payees.length === 0 ? "With no address here, ordinary payments are refused." : ""}
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          {money("payMax", "Most for one payment ($)")}
          {money("payDaily", "Most in 24 hours ($)")}
          {money("feeMax", "Most network fee per transaction ($)")}
        </div>
      </fieldset>

      {chain.example.x402 && (
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-2 font-semibold">Paid APIs (x402)</legend>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={c.x402} onChange={(e) => set({ x402: e.target.checked })} />
            Allow small payments to any paid API, not only the addresses above
          </label>
          {c.x402 && (
            <div className="grid gap-3 sm:grid-cols-3">
              {money("x402Max", "Most for one call ($)")}
              {money("x402Daily", "Most in 24 hours ($)")}
            </div>
          )}
        </fieldset>
      )}

      {chain.example.swaps && (
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-2 font-semibold">Swaps</legend>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={c.swaps} onChange={(e) => set({ swaps: e.target.checked })} />
            Allow swaps
          </label>
          {c.swaps && (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                {money("swapMax", "Most for one swap ($)")}
                {money("swapDaily", "Most in 24 hours ($)")}
                {money("slippagePct", "Worst price below market (%)")}
              </div>
              <p className="page-small page-muted">
                Ready to use: {chain.example.tokens.map((t) => t.symbol).join(", ")}. To add another token, see the guide.
              </p>
            </>
          )}
        </fieldset>
      )}

      <div aria-live="polite" className="flex flex-col gap-3">
        {errors.length > 0 && (
          <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-[color:var(--danger)]">
            {errors.map((e) => <li key={e}>{e}</li>)}
          </ul>
        )}
      </div>
      <button type="button" className="btn btn-primary self-start disabled:opacity-50" disabled={!policy} onClick={download}>
        <Download className="h-4 w-4" aria-hidden="true" /> Download my-policy.json
      </button>
      {policy && (
        <details>
          <summary className="cursor-pointer text-sm">Show the file</summary>
          <div className="mt-3"><CodeBlock label="my-policy.json" code={json} /></div>
        </details>
      )}
      <p className="page-small page-muted">
        The file is made in your browser and nothing you type is sent to us.
        {chain.priceRpc ? ` On ${chain.name}, also set GUARD_PRICE_RPC_URL to an RPC address of ${chain.priceRpc}, where the prices are read.` : ""}
      </p>
    </div>
  );
}
