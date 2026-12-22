"use client";

import { useEffect, useState } from "react";
import { Providers } from "../app/providers";
import { SWAP_CHAINS } from "../app/wagmi-config";
import SwapClient from "./SwapClient";
import BaseSwapClient, { BASE_NET, netFromDirectory, type PageNet } from "./BaseSwapClient";
import StockSwapClient from "./StockSwapClient";

type DirectoryChain = Parameters<typeof netFromDirectory>[0];

/** The page chains: Base, then every EVM chain /api/chains lists that the wallet config knows. */
function useNets(): PageNet[] {
  const [nets, setNets] = useState<PageNet[]>([BASE_NET]);
  useEffect(() => {
    let live = true;
    fetch("/api/chains")
      .then((r) => r.json())
      .then((d: { chains?: DirectoryChain[] }) => {
        if (!live || !Array.isArray(d.chains)) return;
        const more = d.chains.flatMap((c) => {
          const wc = SWAP_CHAINS.find((w) => w.id === Number(c.chainId));
          if (!wc || c.key === "base") return [];
          const ex = wc.blockExplorers?.default;
          return [netFromDirectory(c, { name: ex?.name ?? "explorer", url: ex?.url ?? "" })];
        });
        setNets([BASE_NET, ...more]);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return nets;
}

/** Three ways to swap: with a connected wallet on Base or another EVM chain (default), Coinbase tokenized stocks on Base, or across chains by deposit address. */
export default function SwapTabs() {
  const [tab, setTab] = useState<"base" | "stocks" | "cross">("base");
  const nets = useNets();
  const [netKey, setNetKey] = useState("base");
  // /swap?tab=stocks (or cross) opens on that tab, and ?chain=arbitrum on that chain, so a link can carry them.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const t = q.get("tab");
    if (t === "stocks" || t === "cross") setTab(t);
    const c = q.get("chain");
    if (c) setNetKey(c.toLowerCase());
  }, []);
  const net = nets.find((n) => n.key === netKey) ?? BASE_NET;
  // The page's headline follows the tab (CSS reads this attribute; see .swap-v-* in globals.css).
  useEffect(() => {
    document.documentElement.dataset.swapTab = tab;
    return () => {
      delete document.documentElement.dataset.swapTab;
    };
  }, [tab]);
  return (
    <div className="flex w-full flex-col gap-3">
      <div className="swap-tabs" role="tablist" aria-label="Swap type">
        <button type="button" role="tab" aria-selected={tab === "base"} className={tab === "base" ? "is-on" : ""} onClick={() => setTab("base")}>
          Swap
        </button>
        <button type="button" role="tab" aria-selected={tab === "stocks"} className={tab === "stocks" ? "is-on" : ""} onClick={() => setTab("stocks")}>
          Stocks
        </button>
        <button type="button" role="tab" aria-selected={tab === "cross"} className={tab === "cross" ? "is-on" : ""} onClick={() => setTab("cross")}>
          Cross-chain
        </button>
      </div>
      {tab === "base" ? (
        <>
          {nets.length > 1 && (
            <label className="catalog-filter">
              <span className="sr-only">Chain to swap on</span>
              <select value={net.key} onChange={(e) => setNetKey(e.target.value)}>
                {nets.map((n) => (
                  <option key={n.key} value={n.key}>
                    {n.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <Providers>
            {/* key: a new chain starts a fresh card (tokens, amounts, quotes). */}
            <BaseSwapClient key={net.key} net={net} />
          </Providers>
        </>
      ) : tab === "stocks" ? (
        <Providers>
          <StockSwapClient />
        </Providers>
      ) : (
        <Providers>
          <div className="swap-card">
            <SwapClient />
          </div>
        </Providers>
      )}
    </div>
  );
}
