"use client";

import { useState } from "react";
import { Providers } from "../app/providers";
import SwapClient from "./SwapClient";
import BaseSwapClient from "./BaseSwapClient";

/** Two ways to swap: on Base with a connected wallet (default), or across chains by deposit address. */
export default function SwapTabs() {
  const [tab, setTab] = useState<"base" | "cross">("base");
  return (
    <div className="flex w-full flex-col gap-3">
      <div className="swap-tabs" role="tablist" aria-label="Swap type">
        <button type="button" role="tab" aria-selected={tab === "base"} className={tab === "base" ? "is-on" : ""} onClick={() => setTab("base")}>
          On Base
        </button>
        <button type="button" role="tab" aria-selected={tab === "cross"} className={tab === "cross" ? "is-on" : ""} onClick={() => setTab("cross")}>
          Cross-chain
        </button>
      </div>
      {tab === "base" ? (
        <Providers>
          <BaseSwapClient />
        </Providers>
      ) : (
        <div className="swap-card">
          <SwapClient />
        </div>
      )}
    </div>
  );
}
