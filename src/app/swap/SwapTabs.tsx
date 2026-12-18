"use client";

import { useEffect, useState } from "react";
import { Providers } from "../app/providers";
import SwapClient from "./SwapClient";
import BaseSwapClient from "./BaseSwapClient";
import StockSwapClient from "./StockSwapClient";

/** Three ways to swap: on Base with a connected wallet (default), Coinbase tokenized stocks on Base, or across chains by deposit address. */
export default function SwapTabs() {
  const [tab, setTab] = useState<"base" | "stocks" | "cross">("base");
  // /swap?tab=stocks (or cross) opens on that tab, so a link can carry it.
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("tab");
    if (t === "stocks" || t === "cross") setTab(t);
  }, []);
  return (
    <div className="flex w-full flex-col gap-3">
      <div className="swap-tabs" role="tablist" aria-label="Swap type">
        <button type="button" role="tab" aria-selected={tab === "base"} className={tab === "base" ? "is-on" : ""} onClick={() => setTab("base")}>
          On Base
        </button>
        <button type="button" role="tab" aria-selected={tab === "stocks"} className={tab === "stocks" ? "is-on" : ""} onClick={() => setTab("stocks")}>
          Stocks
        </button>
        <button type="button" role="tab" aria-selected={tab === "cross"} className={tab === "cross" ? "is-on" : ""} onClick={() => setTab("cross")}>
          Cross-chain
        </button>
      </div>
      {tab === "base" ? (
        <Providers>
          <BaseSwapClient />
        </Providers>
      ) : tab === "stocks" ? (
        <Providers>
          <StockSwapClient />
        </Providers>
      ) : (
        <div className="swap-card">
          <SwapClient />
        </div>
      )}
    </div>
  );
}
