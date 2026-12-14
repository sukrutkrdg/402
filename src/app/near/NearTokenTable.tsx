"use client";

import { useState } from "react";

export interface NearTokenRow {
  symbol: string;
  contractAddress: string;
  price: string;
  gateHref: string;
}

export function NearTokenTable({ rows }: { rows: NearTokenRow[] }) {
  const [expanded, setExpanded] = useState(false);
  const visible = 8;

  return (
    <div className="flex flex-col gap-3">
      <noscript>
        <style>{`.page-table tr[hidden]{display:table-row!important}.near-token-toggle{display:none!important}`}</style>
      </noscript>
      <div className="overflow-x-auto">
        <table className="page-table">
          <thead>
            <tr>
              <th>Token</th><th>Contract</th><th className="text-right">Price</th><th className="text-right">Check</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={row.contractAddress} hidden={!expanded && index >= visible}>
                <td className="font-semibold">{row.symbol}</td>
                <td className="font-mono text-[11px] page-muted">
                  {row.contractAddress.length > 28 ? `${row.contractAddress.slice(0, 12)}…${row.contractAddress.slice(-8)}` : row.contractAddress}
                </td>
                <td className="text-right font-mono">{row.price}</td>
                <td className="text-right">
                  <a className="page-link text-xs" href={row.gateHref}>gate</a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > visible && (
        <button
          type="button"
          className="btn btn-secondary btn-sm near-token-toggle w-fit"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "Show fewer" : `Show all ${rows.length}`}
        </button>
      )}
    </div>
  );
}