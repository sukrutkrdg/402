"use client";

import { PRESETS, presetAmount } from "@/lib/amount-presets";

/** 25% · 50% · 75% · MAX of the connected wallet's balance (less a gas reserve for the native coin). */
export default function AmountPresets({ balance, reserve = 0n, decimals, onPick }: { balance: bigint | null | undefined; reserve?: bigint; decimals: number; onPick: (amount: string) => void }) {
  if (balance === null || balance === undefined) return null;
  return (
    <span className="swap-presets" role="group" aria-label="Amount presets">
      {PRESETS.map((p) => {
        const v = presetAmount(balance, reserve, p, decimals);
        return (
          <button key={p} type="button" className="swap-max" disabled={!v} onClick={() => v && onPick(v)} aria-label={p === 100 ? "Use the maximum" : `Use ${p}% of your balance`}>
            {p === 100 ? "MAX" : `${p}%`}
          </button>
        );
      })}
    </span>
  );
}
