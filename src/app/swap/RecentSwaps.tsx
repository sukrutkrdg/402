"use client";

import { useEffect, useState } from "react";
import { pageVisible } from "./visible";

/** Swaps started on this device (deposit addresses), so a finished one is never lost from view. */
export const HISTORY_KEY = "x402-swap-history";

export interface SwapRecord {
  address: string;
  send: string; // "0.684443 USDC on Base"
  receive: string; // "SOL on Solana"
  toChain: string;
  at: number;
}

interface Row extends SwapRecord {
  status?: string;
  done?: boolean;
  amountOut?: string | null;
  tx?: string;
}

export function remember(r: SwapRecord) {
  try {
    const all = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]") as SwapRecord[];
    const next = [r, ...all.filter((x) => x.address !== r.address)].slice(0, 8);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
  } catch {
    /* no storage */
  }
}

const LABEL: Record<string, string> = { SUCCESS: "Done", PROCESSING: "Swapping…", KNOWN_DEPOSIT_TX: "Swapping…", REFUNDED: "Refunded", FAILED: "Failed", INCOMPLETE_DEPOSIT: "Short deposit" };

function txLink(chain: string, tx: string): string | null {
  if (chain === "sol") return `https://solscan.io/tx/${tx}`;
  const evm: Record<string, string> = { base: "https://basescan.org", eth: "https://etherscan.io", arb: "https://arbiscan.io", op: "https://optimistic.etherscan.io", bsc: "https://bscscan.com", pol: "https://polygonscan.com", avax: "https://snowtrace.io" };
  return evm[chain] ? `${evm[chain]}/tx/${tx}` : null;
}

/** The last swaps that received a deposit, with live status; never-funded quotes are left out. */
export default function RecentSwaps({ exclude }: { exclude?: string }) {
  const [rows, setRows] = useState<Row[]>([]);
  useEffect(() => {
    let stop = false;
    let list: Row[] = [];
    try {
      list = (JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]") as SwapRecord[]).filter((r) => r.address !== exclude && Date.now() - r.at < 7 * 86_400_000).slice(0, 5);
    } catch {
      return;
    }
    if (!list.length) return;
    const check = async () => {
      const next = await Promise.all(
        list.map(async (r): Promise<Row> => {
          try {
            const res = await fetch(`/api/swap/status?depositAddress=${encodeURIComponent(r.address)}`);
            const j = await res.json();
            return res.ok ? { ...r, status: j.status, done: j.done, amountOut: j.amountOut ?? null, tx: j.destinationTxs?.[0] } : r;
          } catch {
            return r;
          }
        }),
      );
      if (stop) return;
      list = next;
      setRows(next.filter((r) => r.status && r.status !== "PENDING_DEPOSIT" && r.status !== "NOT_FOUND"));
    };
    check();
    const id = setInterval(() => {
      if (pageVisible() && list.some((r) => r.status && !r.done && r.status !== "PENDING_DEPOSIT" && r.status !== "NOT_FOUND")) check();
    }, 30_000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [exclude]);

  if (!rows.length) return null;
  return (
    <div className="xc-recent">
      <div className="xc-sub">Your recent swaps on this device</div>
      {rows.map((r) => {
        const link = r.tx ? txLink(r.toChain, r.tx) : null;
        return (
          <div key={r.address} className="xc-recent-row">
            <span>
              {r.send} → {r.amountOut ? `${r.amountOut} ` : ""}{r.receive}
            </span>
            <span className={r.status === "SUCCESS" ? "xc-good" : ""}>
              {LABEL[r.status ?? ""] ?? r.status}
              {link && (
                <>
                  {" · "}
                  <a href={link} target="_blank" rel="noopener noreferrer" className="underline">tx</a>
                </>
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}
