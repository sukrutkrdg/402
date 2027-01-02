"use client";

/**
 * Base App mini-app: a mobile Base token-safety suite.
 *  - Free instant rug-score check (free tier, no wallet needed).
 *  - Several paid checks (AI verdict, sellability, deep DD, holder forensics,
 *    exit liquidity, contract danger) paid in-app over x402 using the user's
 *    Base wallet (gasless EIP-3009 signature) — a real transacting Base App user.
 */

import { useEffect, useState } from "react";
import { sdk } from "@farcaster/miniapp-sdk";
import { useAccount, useConnect, type Connector } from "wagmi";
import { createPublicClient, http, encodeFunctionData } from "viem";
import { base } from "viem/chains";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { BuilderCodeClientExtension } from "@x402/extensions/builder-code";
import OnrampButton from "@/components/OnrampButton";
import WalletProtect from "@/components/WalletProtect";
import { PAY_TO } from "@/lib/x402-wallet";
import { UNKNOWN_VERDICT_STATUS, verdictStatusFromData, type VerdictStatus } from "@/lib/verdict-status";
import { PENDING_PAYMENT_KEY, parsePendingPayment, type PendingPayment } from "@/lib/pending-payment";
import { onchainRedeemMessage } from "@/lib/onchain-proof";

// On-chain pay rail (opt-in): a REAL USDC transfer broadcast from the user's own
// wallet, so it registers as a Base App transacting user (climbs App Rankings).
// The gasless x402 flow below is unchanged and stays the default.
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
// PAY_TO is imported from @/lib/x402-wallet — one client-side source of truth,
// so the on-chain transfer target and the self-pay guard can't drift apart.
const ERC20_TRANSFER_ABI = [
  { type: "function", name: "transfer", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ type: "bool" }] },
] as const;
const priceToCents = (price: string) => Math.round((parseFloat(price.replace(/[^0-9.]/g, "")) || 0) * 100);

type TypedData = {
  domain: Record<string, unknown>;
  types: Record<string, unknown>;
  primaryType: string;
  message: Record<string, unknown>;
};

// Consumer-friendly "paste a token → get an answer" checks for the mini-app.
// Labels are curated here; PRICES are not. They used to be, and two of them had
// drifted from the catalog — which matters more than a wrong label, because the
// gas-mode payment transfers exactly this amount on-chain: one was overcharging
// the user and the other was paying too little to redeem the report.
export const TRENDING_TOKENS = [
  { symbol: "DEGEN", address: "0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed", desc: "Top Base Meme" },
  { symbol: "HIGHER", address: "0x0578d8A44db98B23BF096A382e016e29a5CE0ffe", desc: "Farcaster Meme" },
  { symbol: "BRETT", address: "0x532f27101965dd16442e59d40670faf5ebb142e4", desc: "Base Mascot" },
  { symbol: "TOSHI", address: "0xAC1Bd2486aAf3B5C0fc3Fd868558b082a531B2B4", desc: "Cat Coin" },
  { symbol: "CLANKER", address: "0x1bc0c42215582d5A085795f4baDbaC3ff36d1Bcb", desc: "Autonomous Agent" },
] as const;

const CHECKS = [
  { id: "token-verdict", label: "Token Verdict · SAFE / CAUTION / AVOID" },
  { id: "sol-token-verdict", label: "Solana Token Verdict · SAFE / CAUTION / AVOID" },
  { id: "sol-pre-trade-gate", label: "Solana Pre-Trade Gate · GO/HOLD/STOP" },
  { id: "sol-holder-concentration", label: "Solana Holder Concentration · insider/bundle %" },
  { id: "sol-liquidity", label: "Solana Liquidity & Volume" },
  { id: "pre-trade-bundle", label: "Pre-Trade Bundle · 5 checks, one verdict" },
  { id: "pre-trade-gate", label: "Pre-Trade Gate · GO/HOLD/STOP" },
  { id: "ai-token-report", label: "AI Token Safety" },
  { id: "b20-safety", label: "B20 Safety · freeze/seize" },
  { id: "b20-gate", label: "B20 Pre-Trade Gate" },
  { id: "b20-policy-watch", label: "B20: when did it turn seizable?" },
  { id: "sellability", label: "Can I sell? (honeypot)" },
  { id: "deep-dd", label: "Deep Due-Diligence" },
  { id: "position-health", label: "Position Health (I'm in it)" },
  { id: "whale-flow", label: "Whale Flow · selling now?" },
  { id: "deployer-rep", label: "Deployer Reputation" },
  { id: "holder-forensics", label: "Holder Forensics" },
  { id: "volume-check", label: "Volume Authenticity (wash?)" },
  { id: "exit-liquidity", label: "Exit Liquidity" },
  { id: "lp-lock", label: "LP Lock Details" },
  { id: "token-unlock", label: "LP Unlock Calendar" },
  { id: "proxy-check", label: "Proxy / Upgrade Risk" },
  { id: "contract-danger", label: "Contract Danger" },
  { id: "token-momentum", label: "Momentum (price/volume)" },
  { id: "token-risk", label: "Token Risk" },
] as const;

type EthProvider = { request: (a: { method: string; params?: unknown[] }) => Promise<unknown> };

// Build the minimal ClientEvmSigner x402 needs from the mini-app wallet provider.
function makeSigner(
  provider: { request: (a: { method: string; params?: unknown[] }) => Promise<unknown> },
  address: `0x${string}`,
  onSigning?: () => void,
) {
  const domainType = (d: Record<string, unknown>) => {
    const f: Array<{ name: string; type: string }> = [];
    if (d.name !== undefined) f.push({ name: "name", type: "string" });
    if (d.version !== undefined) f.push({ name: "version", type: "string" });
    if (d.chainId !== undefined) f.push({ name: "chainId", type: "uint256" });
    if (d.verifyingContract !== undefined) f.push({ name: "verifyingContract", type: "address" });
    if (d.salt !== undefined) f.push({ name: "salt", type: "bytes32" });
    return f;
  };
  return {
    address,
    async signTypedData(msg: TypedData): Promise<`0x${string}`> {
      const typedData = {
        types: { EIP712Domain: domainType(msg.domain), ...msg.types },
        domain: msg.domain,
        primaryType: msg.primaryType,
        message: msg.message,
      };
      const json = JSON.stringify(typedData, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
      onSigning?.();
      return (await provider.request({
        method: "eth_signTypedData_v4",
        params: [address, json],
      })) as `0x${string}`;
    },
  };
}

// A compact, readable summary of any check's result data.
function formatResult(id: string, d: Record<string, unknown>): string {
  const s = (v: unknown) => (v === null || v === undefined ? "" : String(v));
  const factors = Array.isArray(d.factors)
    ? (d.factors as Array<{ name?: string; status?: string }>).map((f) => `• ${f.name}: ${f.status}`).join("\n")
    : "";
  const reasons = Array.isArray(d.reasons) ? (d.reasons as string[]).map((r) => `• ${r}`).join("\n") : "";
  switch (id) {
    case "token-verdict":
    case "sol-token-verdict": {
      const sz = typeof d.recommendedMaxSizeUsd === "number"
        ? `\nMax safe size: $${(d.recommendedMaxSizeUsd as number).toLocaleString("en-US")}`
        : "";
      return `VERDICT: ${s(d.verdict).toUpperCase()} · ${s(d.confidence)} confidence\n${s(d.headline)}${reasons ? "\n\n" + reasons : ""}${sz}`;
    }
    case "sol-pre-trade-gate": {
      const sz = typeof d.recommendedMaxSizeUsd === "number"
        ? `\nMax safe size: $${(d.recommendedMaxSizeUsd as number).toLocaleString("en-US")}`
        : "";
      return `${s(d.gate).toUpperCase()} · ${s(d.confidence)} confidence\n${s(d.headline)}${reasons ? "\n\n" + reasons : ""}${sz}`;
    }
    case "sol-holder-concentration": {
      if (d.top10Pct === null || d.top10Pct === undefined) return s(d.note) || "Holder data unavailable — not charged.";
      return `TOP-10 CONCENTRATION: ${s(d.concentration).toUpperCase()}\n${s(d.headline)}\n\nNote: ${s(d.note)}`;
    }
    case "sol-liquidity": {
      if (d.liquidityUsd === null || d.liquidityUsd === undefined) return s(d.note) || "No DEX liquidity found — not charged.";
      return `LIQUIDITY: ${s(d.depth).toUpperCase()}\n${s(d.headline)}${d.fdvUsd ? `\nFDV: $${Math.round(Number(d.fdvUsd)).toLocaleString("en-US")}` : ""}`;
    }
    case "pre-trade-bundle": {
      const label: Record<string, string> = { preTradeGate: "Gate", b20Gate: "B20", ownerPowers: "Owner powers", dumpRisk: "Dump risk", clankerTokenAudit: "Clanker" };
      const checks = (d.checks ?? {}) as Record<string, { status?: string; decision?: string | null }>;
      const rows = Object.entries(checks).map(([k, c]) => `• ${label[k] ?? k}: ${s(c.status).replace(/_/g, " ")}${c.decision ? ` (${c.decision})` : ""}`).join("\n");
      const unv = Array.isArray(d.unverified) ? (d.unverified as Array<{ check?: string }>) : [];
      const sz = (d.sizing ?? {}) as { recommendedMaxSizeUsd?: number | null };
      const pos = Array.isArray(d.positives) ? (d.positives as string[]).map((p) => `yes ${p}`).join("\n") : "";
      return `${s(d.decision)}${d.degraded ? " · not every check could run (not charged)" : ""}\n${rows}${unv.length ? `\nUnverified: ${unv.map((u) => u.check).join(", ")}` : ""}${typeof sz.recommendedMaxSizeUsd === "number" ? `\nMax size (≤2% impact): $${sz.recommendedMaxSizeUsd.toLocaleString("en-US")}` : ""}${pos ? `\n${pos}` : ""}\n\nNext: ${s(d.recommendation)}`;
    }
    case "pre-trade-gate": {
      const rc = (d.receipt ?? {}) as { observedRisks?: string[] };
      const risks = Array.isArray(rc.observedRisks) && rc.observedRisks.length ? rc.observedRisks.map((r) => `• ${r}`).join("\n") : "";
      return `${s(d.decision)}${d.degraded ? " · degraded (a check couldn't run)" : ""}\n${risks || "No blocking flags across risk, sellability, routing & deployer."}\n\nNext: ${s(d.recommendation)}`;
    }
    case "whale-flow":
      return `${s(d.verdict).toUpperCase().replace(/_/g, " ")} · sell pressure ${s(d.sellPressurePct)}%\nPools: ${s(d.poolsTracked)} · large transfers (${s(d.windowHours)}h): ${s(d.largeTransfers)}\n\nNext: ${s(d.recommendation)}`;
    case "volume-check":
      return `${s(d.verdict).toUpperCase().replace(/_/g, " ")} · suspicion ${s(d.suspicionScore)}/100\nVol 24h: $${s(d.volume24h)} · Liq: $${s(d.liquidityUsd)} · vol/liq ${s(d.volumeToLiquidity)}×\nBuys/Sells: ${s((d.txns24h as { buys?: number })?.buys)}/${s((d.txns24h as { sells?: number })?.sells)}\n\nNext: ${s(d.recommendation)}`;
    case "lp-lock":
      return `Rug risk: ${s(d.rugRisk).toUpperCase()}\nLP secured: ${s(d.lpSecuredPercent)}% (locked ${s(d.lpLockedPercent)}% + burned ${s(d.lpBurnedPercent)}%) · pullable ${s(d.lpUnlockedPercent)}%\n\nNext: ${s(d.recommendation)}`;
    case "proxy-check":
      return `Upgrade risk: ${s(d.upgradeRisk).toUpperCase()}\n${d.isProxy ? `Upgradeable (${s(d.proxyStandard)}) · admin: ${s(d.adminType)}` : "Not an upgradeable proxy"}${(Array.isArray(d.flags) && d.flags.length) ? "\n" + (d.flags as string[]).map((f) => `• ${f}`).join("\n") : ""}\n\n${s(d.note)}`;
    case "token-momentum": {
      const pc = (d.priceChange ?? {}) as { h1?: number | null; h6?: number | null; h24?: number | null };
      return `${s(d.trend).toUpperCase().replace(/_/g, " ")} · ${s(d.symbol)}\nPrice: $${s(d.priceUsd)}\nΔ 1h: ${s(pc.h1)}% · 6h: ${s(pc.h6)}% · 24h: ${s(pc.h24)}%\nLiquidity: $${s(d.liquidityUsd)}`;
    }
    case "ai-token-report":
      return `${s(d.verdict).toUpperCase()} · safety ${s(d.safetyScore)}/100\n\n${s(d.summary)}${factors ? "\n\n" + factors : ""}`;
    case "deep-dd": {
      const tr = d.tradeability as { canBuy?: boolean; canSell?: boolean } | undefined;
      return `${s(d.verdict).toUpperCase()} · safety ${s(d.safetyScore)}/100\nBuy: ${tr?.canBuy} · Sell: ${tr?.canSell}\n\n${s(d.summary)}\n\nNext: ${s(d.recommendation)}`;
    }
    case "sellability":
      return `${typeof d.canSell !== "boolean" ? "UNKNOWN" : d.canSell ? "SELLABLE" : "CANNOT SELL"} (${s(d.verdict)})\nSell tax: ${s(d.sellTaxPct)}% · Buy tax: ${s(d.buyTaxPct)}%${reasons ? "\n\n" + reasons : ""}`;
    case "holder-forensics":
      return `Concentration risk: ${s(d.concentrationRisk).toUpperCase()}\nLargest wallet: ${s(d.largestWalletPercent)}% · Creator: ${s(d.creatorPercent)}%\nHolders: ${s(d.holderCount)}\nFlags: ${(Array.isArray(d.flags) ? d.flags : []).join(", ") || "none"}`;
    case "exit-liquidity":
      return `Exit risk: ${s(d.exitRisk).toUpperCase()} · Can exit: ${d.canExit}\nLiquidity: $${s(d.liquidityUsd)}\nSell impact: ${s(d.estSellImpactPct)}% · Max safe exit: $${s(d.maxSafeExitUsd)}`;
    case "position-health": {
      const exit = d.exit as { canExit?: boolean | null; estSellImpactPct?: number | null; maxSafeExitUsd?: number | null } | null;
      const rug = d.rug as { score?: number | null; level?: string | null } | null;
      return `${s(d.verdict).toUpperCase().replace("_", " ")}\nPrice: $${s(d.currentPriceUsd)} · Liquidity: $${s(d.liquidityUsd)}\nExit: ${exit?.canExit ? "yes" : "no"} (impact ${s(exit?.estSellImpactPct)}% · max safe $${s(exit?.maxSafeExitUsd)})\nRug score: ${s(rug?.score)}/100 (${s(rug?.level)})${reasons ? "\n\n" + reasons : ""}\n\nNext: ${s(d.recommendation)}`;
    }
    case "deployer-rep": {
      const sig = Array.isArray(d.signals) ? (d.signals as string[]).map((x) => `• ${x}`).join("\n") : "";
      return `Deployer: ${s(d.reputation).toUpperCase().replace("_", " ")} (${s(d.reputationScore)}/100)\nCreator holds: ${d.creatorHoldingPct ?? "?"}% · Renounced: ${d.ownershipRenounced === true ? "yes" : d.ownershipRenounced === false ? "no" : "?"}${sig ? "\n\n" + sig : ""}\n\nNext: ${s(d.recommendation)}`;
    }
    case "token-unlock": {
      const next = d.nextUnlock as { daysUntil?: number; percentOfLp?: number | null; lockerLabel?: string | null } | null;
      return `${d.hasImminentUnlock ? `Alert: ${s(d.imminentUnlockPct)}% of LP unlocks within 30 days` : "No imminent LP unlock"}\nLP secured: ${s(d.lpSecuredPercent)}% · Scheduled unlocks: ${s(d.unlockCount)}${next ? `\nUnlock in ${next.daysUntil}d (${next.percentOfLp ?? "?"}%${next.lockerLabel ? ` · ${next.lockerLabel}` : ""})` : ""}\n\nNext: ${s(d.recommendation)}`;
    }
    case "b20-safety": {
      if (d.isB20 === false) return `Not a B20 token.\n\n${s(d.note)}`;
      const p = (d.powers ?? {}) as { seizable?: boolean; freezable?: boolean; rebase?: boolean };
      return `${s(d.verdict).toUpperCase()} · risk ${s(d.riskScore)}/100 · ${s(d.variant)}\nSeize: ${p.seizable ? "yes" : "no"} · Freeze: ${p.freezable ? "yes" : "no"} · Rebase: ${p.rebase ? "yes" : "no"}\n\nNext: ${s(d.recommendation)}`;
    }
    case "b20-gate": {
      if (d.isB20 === false) return `Not a B20 token.\n\n${s(d.note)}`;
      const risks = Array.isArray(d.observedRisks) && d.observedRisks.length ? (d.observedRisks as string[]).map((r) => `• ${r}`).join("\n") : "";
      return `${s(d.decision)}${d.degraded ? " · degraded" : ""} · ${s(d.symbol)}\n${risks || "No high-control B20 powers detected."}\n\nNext: ${s(d.recommendation)}`;
    }
    case "b20-policy-watch": {
      if (d.isB20 === false) return `Not a B20 token.\n\n${s(d.note)}`;
      return `${s(d.verdict).toUpperCase()}${d.seizableNow ? ` · seizable since ${s(d.seizableSince) || "before launch history"}` : ""}\nPolicy/pause changes on record: ${s(d.changeCount)}\n\nNext: ${s(d.recommendation)}`;
    }
    case "contract-danger":
      return `Danger: ${s(d.dangerLevel).toUpperCase()}\n${(Array.isArray(d.dangerCategories) ? d.dangerCategories : []).join(", ") || "no dangerous owner functions"}\n\nNext: ${s(d.recommendation)}`;
    case "token-risk": {
      const rc = (d.receipt ?? {}) as { decision?: string; wouldChangeCall?: string };
      return `${rc.decision ? `${rc.decision} · ` : ""}Risk: ${s(d.riskLevel).toUpperCase()} (${s(d.riskScore)}/100)\n${(Array.isArray(d.flags) ? d.flags : []).join(", ") || "no flags"}${rc.wouldChangeCall ? `\n\n↻ ${rc.wouldChangeCall}` : ""}`;
    }
    default:
      return JSON.stringify(d, null, 2).slice(0, 800);
  }
}

export default function MiniApp() {
  const [addr, setAddr] = useState("");
  const [selected, setSelected] = useState<string>(CHECKS[0].id);
  const [busy, setBusy] = useState<"free" | "paid" | null>(null);
  const [out, setOut] = useState<string | null>(null);
  const [verdict, setVerdict] = useState<VerdictStatus | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [step, setStep] = useState<string | null>(null);
  // When a plain browser has several wallets installed, we can't guess which one
  // to use — show these as a picker and let the user choose.
  const [walletPicker, setWalletPicker] = useState<Connector[] | null>(null);
  // True after a free teaser is shown → offer a one-tap "unlock full report".
  const [previewShown, setPreviewShown] = useState(false);
  // "token" = token-safety checks; "wallet" = approval scan + revoke.
  const [mode, setMode] = useState<"token" | "wallet">("token");
  // Opt-in: pay with a real on-chain USDC transfer (broadcast from the user's
  // wallet) instead of the gasless x402 signature — so it counts as a Base App
  // transacting user. Off by default; the gasless path is unchanged.
  const [gasMode, setGasMode] = useState(false);
  // A confirmed on-chain payment whose report wasn't delivered yet (e.g. an RPC
  // race on redeem). Kept so the user can retry the SAME payment — never re-charged.
  const [lastPaid, setLastPaid] = useState<PendingPayment | null>(null);

  // Set true when a valid ?token= is deep-linked, so we can auto-run the free
  // score once the address state has taken → instant value on open from a cast.
  const [prefill, setPrefill] = useState(false);

  // Live prices, straight from the catalog that charges them. Until they load we
  // show no price and don't let a payment start, rather than quoting a number we
  // haven't confirmed — this screen's gas mode transfers exactly what it shows.
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [recents, setRecents] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    try {
      const raw = localStorage.getItem("bazaar_recent_tokens");
      if (raw) setRecents(JSON.parse(raw));
    } catch {}
  }, []);

  useEffect(() => {
    try {
      const pending = parsePendingPayment(localStorage.getItem(PENDING_PAYMENT_KEY));
      if (pending) {
        setLastPaid(pending);
        setAddr(pending.address);
        if (CHECKS.some((c) => c.id === pending.service)) setSelected(pending.service);
      }
    } catch {}
  }, []);

  function clearPendingPayment() {
    try {
      localStorage.removeItem(PENDING_PAYMENT_KEY);
    } catch {}
  }

  function saveRecent(tokenAddress: string) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(tokenAddress.trim())) return;
    try {
      const norm = tokenAddress.trim();
      const next = [norm, ...recents.filter((x) => x.toLowerCase() !== norm.toLowerCase())].slice(0, 5);
      setRecents(next);
      localStorage.setItem("bazaar_recent_tokens", JSON.stringify(next));
    } catch {}
  }

  function copyResult() {
    if (!out) return;
    navigator.clipboard.writeText(out).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  useEffect(() => {
    let cancelled = false;
    fetch("/api/catalog")
      .then((r) => r.json())
      .then((j: { services?: Array<{ id: string; price: string }> }) => {
        if (cancelled) return;
        const map: Record<string, string> = {};
        for (const s of j.services ?? []) map[s.id] = s.price;
        setPrices(map);
      })
      .catch(() => {
        /* leave prices empty — the UI degrades to "price unavailable" */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Deep links: /app?mode=wallet → Protect-wallet mode; /app?token=0x…&check=… →
  // preload a token (and optional check) so a shared cast opens on the answer.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get("mode") === "wallet") setMode("wallet");
    const c = (q.get("check") || "").trim();
    if (c && CHECKS.some((x) => x.id === c)) setSelected(c);
    const t = (q.get("token") || q.get("address") || "").trim();
    if (/^0x[0-9a-fA-F]{40}$/.test(t)) {
      setAddr(t);
      setPrefill(true);
    }
  }, []);

  const { address, isConnected, connector } = useAccount();
  const { connectAsync, connectors } = useConnect();
  // A wallet is available when the mini-app host exposes the connector.
  const hasWallet = connectors.length > 0;

  useEffect(() => {
    sdk.actions.ready().catch(() => {});
  }, []);

  const check = CHECKS.find((c) => c.id === selected) ?? CHECKS[0];
  // Solana checks take a base58 SPL mint; Base checks take a 0x address.
  const isSolanaCheck = check.id.startsWith("sol-");
  const valid = isSolanaCheck
    ? /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr.trim())
    : /^0x[0-9a-fA-F]{40}$/.test(addr.trim());
  const price = prices[check.id] ?? null;

  // A cast deep-linked a token → run the free rug-score automatically so the
  // opener lands on an answer, not an empty form (the top of the funnel).
  useEffect(() => {
    if (prefill && valid && mode === "token" && busy === null && out === null) {
      setPrefill(false);
      freeCheck();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill, valid, mode]);

  function showResult(id: string, data: Record<string, unknown>) {
    setOut(formatResult(id, data));
    setVerdict(verdictStatusFromData(data));
  }

  async function freeCheck() {
    if (!valid) return;
    saveRecent(addr.trim());
    setErr(null);
    setOut(null);
    setBusy("free");
    try {
      // Solana checks have no Base rug-score; run the selected sol- service free
      // (base58 `mint`) and render its verdict through the shared formatter.
      if (selected.startsWith("sol-")) {
        const rs = await fetch(`/api/x402/${selected}?mint=${addr.trim()}&free=1`);
        const js = await rs.json();
        if (!rs.ok) throw new Error(js.error || "Check failed");
        showResult(selected, (js.data ?? js) as Record<string, unknown>);
        setPreviewShown(false);
        return;
      }
      // free=1 is required now: a bare request answers with the payment
      // challenge so that discovery crawlers can read the declaration.
      const r = await fetch(`/api/x402/rug-score?address=${addr.trim()}&free=1`);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "Check failed");
      const d = j.data as { rugScore?: number; level?: string; signals?: string[]; signalsCount?: number };
      const structured = d as unknown as Record<string, unknown>;
      if (j.preview) {
        // Daily free check used → teaser: score + how many signals, details locked.
        setVerdict(verdictStatusFromData(structured));
        setOut(
          `Rug score: ${d.rugScore}/100 (${d.level})\nLocked: ${d.signalsCount ?? 0} risk signal${(d.signalsCount ?? 0) === 1 ? "" : "s"} found — details locked.`,
        );
        setPreviewShown(true);
      } else {
        setVerdict(verdictStatusFromData(structured));
        setOut(`Rug score: ${d.rugScore}/100 (${d.level})\n${(d.signals || []).join("\n")}`);
        setPreviewShown(false);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(null);
    }
  }

  async function paidReport(chosenConnector?: Connector) {
    if (!valid) return;
    saveRecent(addr.trim());
    setErr(null);
    setOut(null);
    setStep(null);
    setWalletPicker(null);
    setPreviewShown(false);
    setBusy("paid");
    const withTimeout = <T,>(p: Promise<T>, ms: number, label: string): Promise<T> =>
      Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`Timed out: ${label}`)), ms))]);
    try {
      setStep("Connecting wallet…");
      if (connectors.length === 0) throw new Error("No wallet connector available.");
      let inMiniApp = false;
      try {
        inMiniApp = await sdk.isInMiniApp();
      } catch {
        inMiniApp = false;
      }
      const isFc = (c: Connector) => /farcaster/i.test(c.id) || /farcaster/i.test(c.type);

      // Pick the connector for the context:
      //  - explicit choice from the wallet picker wins;
      //  - inside a mini-app → the Farcaster/Base App host wallet;
      //  - plain browser with SEVERAL wallets → show the picker (can't guess
      //    which window.ethereum wallet to use — that's the "wallet must have at
      //    least one account" crash);
      //  - plain browser with one wallet → use it directly.
      let preferred = chosenConnector;
      if (!preferred) {
        if (inMiniApp) {
          preferred = connectors.find(isFc) ?? connectors[0];
        } else {
          const webConnectors = connectors.filter((c) => !isFc(c));
          if (webConnectors.length > 1) {
            setWalletPicker(webConnectors);
            setStep(null);
            setBusy(null);
            return; // re-enters paidReport(connector) once the user picks one
          }
          preferred = webConnectors[0] ?? connectors[0];
        }
      }

      let acct = address as `0x${string}` | undefined;
      let conn = connector;
      if (!isConnected || !acct || conn?.id !== preferred.id) {
        const res = await withTimeout(connectAsync({ connector: preferred }), 60000, "wallet connect");
        acct = res.accounts?.[0];
        conn = preferred;
      }
      if (!acct || !conn) {
        throw new Error(
          inMiniApp
            ? "Wallet didn't respond — close this mini app and reopen it from the cast, then try again."
            : "Couldn't connect a wallet. Approve the connection in your wallet extension and try again.",
        );
      }
      // Self-pay guard: x402 rejects paying yourself (buyer == seller/payTo) with a
      // confusing empty-402 that looks like "out of USDC" — catch it with a clear message.
      if (acct.toLowerCase() === PAY_TO.toLowerCase()) {
        throw new Error("This is the seller (payTo) wallet — you can't pay yourself. Connect a different wallet with USDC on Base.");
      }
      // Get the connected EIP-1193 provider from the connector and reuse the
      // existing x402 signing flow unchanged.
      const provider = (await conn.getProvider()) as EthProvider;

      // Ensure the wallet is on Base (8453) before signing. x402 signs a payment
      // authorization for chainId 8453 and settles on Base; if the wallet (e.g.
      // MetaMask defaulting to Ethereum) is on another chain, the facilitator
      // can't settle and returns an empty 402 ("Payment failed — server 402").
      // Mini-app host wallets are already on Base, so this is a no-op there.
      if (!inMiniApp) {
        setStep("Switching to Base…");
        try {
          await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x2105" }] });
        } catch (switchErr) {
          if ((switchErr as { code?: number })?.code === 4902) {
            await provider.request({
              method: "wallet_addEthereumChain",
              params: [
                {
                  chainId: "0x2105",
                  chainName: "Base",
                  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
                  rpcUrls: ["https://mainnet.base.org"],
                  blockExplorerUrls: ["https://basescan.org"],
                },
              ],
            });
          }
          // Other errors: proceed anyway; the wallet may already be on Base.
        }
      }

      const client = new x402Client();
      client.register(
        "eip155:8453",
        new ExactEvmScheme(makeSigner(provider, acct, () => setStep("Approve the signature in your wallet…"))),
      );
      // Client (`s`) code — use the registered 402.com.tr Builder Code so
      // mini-app payments attribute to this app on the Base dashboard.
      client.registerExtension(new BuilderCodeClientExtension("bc_pa0gqlv1"));
      const pay = wrapFetchWithPayment(fetch, client);

      setStep(`Running ${check.label}…`);
      // Solana checks take a base58 `mint`; Base checks take a 0x `address`. The
      // route treats `address` as an EVM address, so a Solana mint must go as `mint`.
      const tokenParam = selected.startsWith("sol-") ? "mint" : "address";
      const r = await withTimeout(pay(`/api/x402/${selected}?${tokenParam}=${addr.trim()}&token=${addr.trim()}`), 90000, "payment/settlement");
      setStep("Reading report…");
      const text = await r.text();
      if (!r.ok) {
        // Surface the real reason (HTTP status + server body) so failures are diagnosable.
        let msg = text.slice(0, 220) || "no body";
        try {
          msg = (JSON.parse(text).error as string) || msg;
        } catch {
          /* keep raw text */
        }
        // 4xx = the CHECK failed (bad input / token has no data), not the payment.
        // x402 only settles on success, so the wallet was NOT charged.
        throw new Error(
          r.status >= 400 && r.status < 500 && r.status !== 402
            ? `Check failed (${r.status}): ${msg} — you were NOT charged.`
            : `Payment failed — server ${r.status}: ${msg}`,
        );
      }
      let parsed: { data?: Record<string, unknown> };
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error(`Unexpected response: ${text.slice(0, 160)}`);
      }
      const data = (parsed.data ?? parsed) as Record<string, unknown>;
      showResult(selected, data);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Failed";
      // If the failure looks balance-related, point the user at the Buy-USDC
      // button below (the biggest reason a ready buyer can't pay).
      const needsUsdc = /insufficient|balance|settle|402/i.test(msg);
      setErr(
        `${msg}${needsUsdc ? " — you may be out of USDC on Base. Add some with “Buy USDC on Base” below, then retry." : ""}${step ? ` (at: ${step})` : ""}`,
      );
    } finally {
      setBusy(null);
      setStep(null);
    }
  }

  // Opt-in on-chain payment: broadcast a real USDC transfer(payTo, price) from the
  // user's own wallet, wait for it to confirm, then redeem the report. Because the
  // wallet is the on-chain SENDER, this registers as a Base App transacting user —
  // unlike the gasless path where only the facilitator broadcasts. Fully parallel:
  // it does not touch paidReport / the x402 flow.
  async function payOnchain(chosenConnector?: Connector) {
    if (!valid) return;
    if (lastPaid) {
      setErr(`A payment is already pending for ${lastPaid.label}. Use the retry button below — do not pay again.`);
      return;
    }
    saveRecent(addr.trim());
    setErr(null);
    setOut(null);
    setStep(null);
    setWalletPicker(null);
    setPreviewShown(false);
    setBusy("paid");
    const withTimeout = <T,>(p: Promise<T>, ms: number, label: string): Promise<T> =>
      Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`Timed out: ${label}`)), ms))]);
    let broadcast: PendingPayment | null = null;
    try {
      setStep("Connecting wallet…");
      if (connectors.length === 0) throw new Error("No wallet connector available.");
      let inMiniApp = false;
      try {
        inMiniApp = await sdk.isInMiniApp();
      } catch {
        inMiniApp = false;
      }
      const isFc = (c: Connector) => /farcaster/i.test(c.id) || /farcaster/i.test(c.type);

      // Same connector selection as the gasless path (mini-app host vs web picker).
      let preferred = chosenConnector;
      if (!preferred) {
        if (inMiniApp) {
          preferred = connectors.find(isFc) ?? connectors[0];
        } else {
          const webConnectors = connectors.filter((c) => !isFc(c));
          if (webConnectors.length > 1) {
            setWalletPicker(webConnectors);
            setStep(null);
            setBusy(null);
            return; // re-enters payOnchain(connector) once the user picks one
          }
          preferred = webConnectors[0] ?? connectors[0];
        }
      }

      let acct = address as `0x${string}` | undefined;
      let conn = connector;
      if (!isConnected || !acct || conn?.id !== preferred.id) {
        const res = await withTimeout(connectAsync({ connector: preferred }), 60000, "wallet connect");
        acct = res.accounts?.[0];
        conn = preferred;
      }
      if (!acct || !conn) {
        throw new Error(
          inMiniApp
            ? "Wallet didn't respond — close this mini app and reopen it, then try again."
            : "Couldn't connect a wallet. Approve the connection and try again.",
        );
      }
      // Self-pay guard: an on-chain self-transfer to payTo is pointless and confusing.
      if (acct.toLowerCase() === PAY_TO.toLowerCase()) {
        throw new Error("This is the seller (payTo) wallet — you can't pay yourself. Connect a different wallet with USDC on Base.");
      }
      const provider = (await conn.getProvider()) as EthProvider;

      // Ensure a plain browser wallet is on Base (mini-app host already is).
      if (!inMiniApp) {
        setStep("Switching to Base…");
        try {
          await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x2105" }] });
        } catch (switchErr) {
          if ((switchErr as { code?: number })?.code === 4902) {
            await provider.request({
              method: "wallet_addEthereumChain",
              params: [
                {
                  chainId: "0x2105",
                  chainName: "Base",
                  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
                  rpcUrls: ["https://mainnet.base.org"],
                  blockExplorerUrls: ["https://basescan.org"],
                },
              ],
            });
          }
          // Any other error (e.g. 4901/4001 user-rejected the switch) is NOT 4902 —
          // fall through and let the chainId assertion below abort. Don't proceed.
        }
        // HARD GUARD: this path BROADCASTS a real tx to the Base USDC address. If the
        // wallet is still on another chain (switch rejected/failed), that same
        // address isn't Circle USDC there — the user would spend gas on the wrong
        // network and the payment would never reach the seller on Base. Abort.
        const cid = (await provider.request({ method: "eth_chainId" }).catch(() => null)) as string | null;
        if (cid?.toLowerCase() !== "0x2105") {
          throw new Error("Your wallet isn't on Base. Approve the switch to Base (chain 8453) and try again — the payment must be sent on Base.");
        }
      }

      // Broadcast the USDC transfer — THIS is the on-chain transaction that makes
      // the wallet a Base App transacting user. Amount = price in 6-dp USDC micro,
      // and it comes from the live catalog: paying a stale number sends the wrong
      // amount, which either overcharges the user or fails to redeem.
      if (!price) throw new Error("Price unavailable right now — reload before paying.");
      const amount = BigInt(priceToCents(price)) * 10_000n;
      const data = encodeFunctionData({ abi: ERC20_TRANSFER_ABI, functionName: "transfer", args: [PAY_TO, amount] });
      setStep("Confirm the on-chain payment in your wallet…");
      const txHash = (await withTimeout(
        provider.request({ method: "eth_sendTransaction", params: [{ from: acct, to: USDC, data }] }),
        120000,
        "send payment",
      )) as `0x${string}`;

      const pay: PendingPayment = { hash: txHash, service: selected, address: addr.trim(), label: check.label, price };
      broadcast = pay;
      setLastPaid(pay);
      try {
        localStorage.setItem(PENDING_PAYMENT_KEY, JSON.stringify(pay));
      } catch {}

      // Prove this wallet paid: the hash is public, so the server serves the
      // report only to a redemption signed by the paying wallet.
      pay.sig = await signRedemption(provider, acct, txHash);
      setLastPaid({ ...pay });
      try {
        localStorage.setItem(PENDING_PAYMENT_KEY, JSON.stringify(pay));
      } catch {}

      setStep("Waiting for confirmation…");
      const pub = createPublicClient({ chain: base, transport: http() });
      await withTimeout(pub.waitForTransactionReceipt({ hash: txHash }), 150000, "confirmation");

      await withTimeout(redeemReport(pay), 90000, "report");
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Failed";
      const pending = broadcast;
      if (pending) {
        setErr(`${msg} — this payment is already broadcast. Do not pay again; use “Retry pending payment” below. tx: ${pending.hash}`);
      } else {
        const needsGas = /insufficient funds|gas|exceeds balance|balance/i.test(msg);
        setErr(
          `${msg}${needsGas ? " — an on-chain payment needs a little ETH on Base for gas (plus USDC for the price). Add funds and retry, or turn off “Pay onchain” to pay gaslessly." : ""}${step ? ` (at: ${step})` : ""}`,
        );
      }
    } finally {
      setBusy(null);
      setStep(null);
    }
  }

  // Redeem a confirmed on-chain payment for its report. Reused by payOnchain and
  // by the "retry" button — same txHash is safe (server serves it once, and only
  // clears the used-key when it genuinely can't deliver).
  async function signRedemption(provider: EthProvider, acct: string, txHash: string): Promise<string> {
    setStep("Sign to prove this wallet paid (no gas, no new charge)…");
    const msg = onchainRedeemMessage(txHash);
    const hex = `0x${Array.from(new TextEncoder().encode(msg), (b) => b.toString(16).padStart(2, "0")).join("")}`;
    const sig = (await Promise.race([
      provider.request({ method: "personal_sign", params: [hex, acct] }),
      new Promise((_, rej) => setTimeout(() => rej(new Error("Wallet did not sign in time — use the retry button (no new charge)")), 120000)),
    ])) as string;
    if (typeof sig !== "string" || !/^0x[0-9a-fA-F]+$/.test(sig)) throw new Error("The wallet did not return a signature");
    return sig;
  }

  async function redeemReport(pay: PendingPayment) {
    if (!pay.sig) {
      // A payment saved before signing (or the signature was rejected): sign now
      // with the connected wallet — it must be the wallet that paid.
      if (!connector || !address) throw new Error("Connect the wallet that paid, then retry — it must sign the redemption");
      const provider = (await connector.getProvider()) as EthProvider;
      pay = { ...pay, sig: await signRedemption(provider, address, pay.hash) };
      setLastPaid(pay);
      try {
        localStorage.setItem(PENDING_PAYMENT_KEY, JSON.stringify(pay));
      } catch {}
    }
    setStep(`Running ${pay.label}…`);
    const tokenParam = pay.service.startsWith("sol-") ? "mint" : "address";
    const r = await fetch(`/api/onchain/${pay.service}?${tokenParam}=${pay.address}&txHash=${pay.hash}`, { method: "POST", headers: { "x-payer-signature": pay.sig ?? "" } });
    const text = await r.text();
    if (!r.ok) {
      let msg = text.slice(0, 220) || "no body";
      try {
        msg = (JSON.parse(text).error as string) || msg;
      } catch {
        /* keep raw text */
      }
      throw new Error(`Payment confirmed but report not delivered (${r.status}): ${msg}`);
    }
    let parsed: { data?: Record<string, unknown> };
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`Unexpected response: ${text.slice(0, 160)}`);
    }
    showResult(pay.service, (parsed.data ?? parsed) as Record<string, unknown>);
    clearPendingPayment();
    setLastPaid(null);
  }

  // Retry delivery of an already-confirmed payment (no new charge).
  async function retryRedeem() {
    if (!lastPaid) return;
    setErr(null);
    setOut(null);
    setBusy("paid");
    try {
      await redeemReport(lastPaid);
    } catch (e) {
      setErr(`${e instanceof Error ? e.message : "Failed"} · your txHash: ${lastPaid.hash}`);
    } finally {
      setBusy(null);
      setStep(null);
    }
  }

  return (
    <main className="mx-auto flex max-w-md flex-col gap-4 px-4 py-6">
      <header className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2">
          <span className="pill w-fit border-sky-500/30 bg-sky-500/10 text-sky-300">
            x402 Bazaar
          </span>
          <span className="pill w-fit border-emerald-500/30 bg-emerald-500/10 text-emerald-300 font-mono text-[10px]">
            Base Mainnet
          </span>
        </div>
        <h1 className="text-xl font-bold tracking-tight">Base Token Safety Suite</h1>
        <p className="text-xs text-gray-400">
          Paste any Base token for instant rug check, Clanker audit &amp; DEX spread — pay per-call over x402.
        </p>
      </header>

      <div className="flex gap-2">
        <button
          onClick={() => setMode("token")}
          className={`btn-ghost flex-1 !py-2 text-xs ${mode === "token" ? "border-base-blue/50 bg-base-blue/15 text-sky-200" : ""}`}
        >
          Token safety
        </button>
        <button
          onClick={() => setMode("wallet")}
          className={`btn-ghost flex-1 !py-2 text-xs ${mode === "wallet" ? "border-base-blue/50 bg-base-blue/15 text-sky-200" : ""}`}
        >
          Protect wallet
        </button>
      </div>

      {mode === "wallet" ? (
        <WalletProtect />
      ) : (
        <>
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-semibold uppercase tracking-wider text-gray-400">
                Target Base Token
              </label>
              {valid && (
                <span className="font-mono text-[10px] text-emerald-400 bg-emerald-500/10 px-1.5 py-0.5 rounded border border-emerald-500/20">
                  Valid 0x address
                </span>
              )}
            </div>

            <div className="relative flex items-center">
              <input
                value={addr}
                onChange={(e) => setAddr(e.target.value)}
                placeholder={isSolanaCheck ? "Solana SPL mint address (base58)" : "0x… Base token contract"}
                className="w-full rounded-xl border border-base-line bg-black/40 pl-3.5 pr-24 py-2.5 font-mono text-xs text-white placeholder-gray-500 outline-none focus:border-base-blue transition"
              />
              <div className="absolute right-2 flex items-center gap-1">
                {addr && (
                  <button
                    type="button"
                    onClick={() => { setAddr(""); setOut(null); setErr(null); }}
                    className="text-gray-400 hover:text-white text-xs px-1.5 py-0.5 rounded cursor-pointer"
                    title="Clear address"
                  >
                    x
                  </button>
                )}
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const text = await navigator.clipboard.readText();
                      if (text) {
                        setAddr(text.trim());
                        setErr(null);
                        setOut(null);
                      }
                    } catch {}
                  }}
                  className="text-[11px] font-medium text-sky-400 hover:text-sky-300 bg-white/5 hover:bg-white/10 px-2 py-1 rounded transition cursor-pointer"
                  title="Paste from clipboard"
                >
                  Paste
                </button>
              </div>
            </div>

            {/* Quick-Pick Popular Base Tokens */}
            <div className="flex flex-col gap-1.5 pt-1">
              <div className="flex items-center justify-between text-[11px] text-gray-400">
                <span>Trending on Base (1-tap):</span>
                {recents.length > 0 && (
                  <button
                    type="button"
                    onClick={() => { setRecents([]); localStorage.removeItem("bazaar_recent_tokens"); }}
                    className="text-[10px] text-gray-500 hover:text-gray-300 cursor-pointer"
                  >
                    clear history
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {TRENDING_TOKENS.map((t) => (
                  <button
                    key={t.symbol}
                    type="button"
                    onClick={() => {
                      setAddr(t.address);
                      setErr(null);
                      setOut(null);
                    }}
                    className={`rounded-lg px-2.5 py-1 text-xs font-medium border transition cursor-pointer ${
                      addr.toLowerCase() === t.address.toLowerCase()
                        ? "border-sky-500 bg-sky-500/20 text-sky-200"
                        : "border-white/10 bg-white/5 text-gray-300 hover:bg-white/10 hover:text-white"
                    }`}
                  >
                    ${t.symbol}
                  </button>
                ))}
              </div>

              {/* Recent Scans */}
              {recents.length > 0 && (
                <div className="flex items-center gap-1.5 text-[11px] text-gray-400 overflow-x-auto pt-1">
                  <span className="shrink-0 text-gray-500 text-[10px]">Recent:</span>
                  {recents.map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => { setAddr(r); setErr(null); setOut(null); }}
                      className="shrink-0 rounded px-2 py-0.5 font-mono text-[10px] bg-white/5 hover:bg-white/10 text-gray-400 hover:text-white border border-white/5 cursor-pointer"
                    >
                      {r.slice(0, 6)}…{r.slice(-4)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-[11px] font-semibold uppercase tracking-wider text-gray-400">
              Select Security Check ({CHECKS.length} available)
            </label>
            <select
              value={selected}
              onChange={(e) => setSelected(e.target.value)}
              className="w-full rounded-xl border border-base-line bg-black/40 px-3.5 py-2.5 text-xs text-white outline-none focus:border-base-blue cursor-pointer"
            >
              {CHECKS.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                  {prices[c.id] ? ` · ${prices[c.id]}` : ""}
                </option>
              ))}
            </select>
          </div>

          <div className="flex gap-2">
            <button
              onClick={freeCheck}
              disabled={!valid || busy !== null}
              className="btn-ghost flex-1 !py-2.5 text-xs font-semibold disabled:opacity-40 cursor-pointer"
            >
              {busy === "free" ? "Checking…" : "Free Rug-Score"}
            </button>
            <button
              onClick={() => (gasMode ? payOnchain() : paidReport())}
              disabled={!valid || busy !== null || !price || (gasMode && lastPaid !== null)}
              className="btn-primary flex-1 !py-2.5 text-xs font-semibold disabled:opacity-40 shadow-lg shadow-base-blue/20 cursor-pointer"
            >
              {busy === "paid"
                ? "Paying…"
                : gasMode && lastPaid !== null
                  ? "Pending payment"
                  : `${gasMode ? "Pay onchain" : "Run Check"}${price ? ` · ${price}` : " · …"}`}
            </button>
          </div>

          <label className="flex items-start gap-2 text-[11px] leading-snug text-gray-400">
            <input
              type="checkbox"
              checked={gasMode}
              onChange={(e) => setGasMode(e.target.checked)}
              className="mt-0.5 accent-base-blue cursor-pointer"
            />
            <span>
              Pay onchain from my wallet <span className="text-gray-500">(counts on the Base App leaderboard · costs a little ETH for gas)</span>. Off = gasless one-tap, no gas.
            </span>
          </label>

          {!hasWallet && (
            <p className="text-center text-[11px] text-gray-500">Open in the Base App, or use a browser wallet, to pay.</p>
          )}
          {walletPicker && (
            <div className="card space-y-2 border-base-blue/30 bg-base-blue/10 p-3">
              <p className="text-xs text-sky-200">Choose a wallet to pay with:</p>
              <div className="flex flex-wrap gap-2">
                {walletPicker.map((c) => (
                  <button
                    key={c.uid}
                    onClick={() => (gasMode ? payOnchain(c) : paidReport(c))}
                    className="btn-ghost !px-3 !py-1.5 text-xs"
                  >
                    {c.name}
                  </button>
                ))}
                <button onClick={() => setWalletPicker(null)} className="btn-ghost !px-3 !py-1.5 text-xs opacity-60">
                  Cancel
                </button>
              </div>
            </div>
          )}
          {busy === "paid" && step && (
            <div className="card border-base-blue/30 bg-base-blue/10 p-3 text-xs text-sky-200">{step}</div>
          )}
          {err && <div className="card border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300">{err}</div>}
          {lastPaid && busy === null && (
<button onClick={retryRedeem} className="btn-primary !py-2 text-sm cursor-pointer">
                Pending payment — retry report for {lastPaid.price} (no new charge)
              </button>
          )}

          {out && (() => {
            const badge = verdict ?? UNKNOWN_VERDICT_STATUS;
            return (
              <div className="card flex flex-col gap-3 p-4 border border-white/15 bg-[#0b0e15] shadow-2xl backdrop-blur">
                <div className="flex items-center justify-between border-b border-white/10 pb-2.5">
                  <div className="flex items-center gap-2">
                    <span className="text-base">{badge.icon}</span>
                    <span className="text-xs font-bold text-white tracking-wide">
                      {check.label.split("·")[0].trim()} Verdict
                    </span>
                  </div>
                  <span className={`pill !px-2.5 !py-0.5 text-[11px] font-bold ${badge.style}`}>
                    {badge.label}
                  </span>
                </div>

                <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-gray-200">
                  {out}
                </pre>

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/10 text-xs">
                  <button
                    type="button"
                    onClick={copyResult}
                    className="btn-ghost !py-1.5 !px-3 text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    {copied ? "Copied" : "Copy"}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      sdk.actions
                        .composeCast({
                          text: `${check.label.replace(/^[^A-Za-z0-9]+\s*/, "")} for ${addr.trim().slice(0, 6)}…${addr.trim().slice(-4)}\n\n${out.slice(0, 200)}\n\nCheck any Base token`,
                          embeds: [`https://402.com.tr/app?token=${addr.trim()}&check=${selected}`],
                        })
                        .catch(() => {})
                    }
                    className="btn-primary !py-1.5 !px-3 text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    Cast on Farcaster
                  </button>
                </div>
              </div>
            );
          })()}

          {previewShown && busy === null && (
            <button onClick={() => (gasMode ? payOnchain() : paidReport())} className="btn-primary !py-2 text-sm cursor-pointer">
              Unlock full report · {check.label}
              {price ? ` · ${price}` : ""}
            </button>
          )}

      {/* Fund the connected wallet with USDC on Base when it's short. */}
      <div className="flex justify-center">
        <OnrampButton />
      </div>

      <div className="mt-1 flex gap-2">
        <button
          onClick={() => sdk.actions.addMiniApp().catch(() => {})}
          className="btn-ghost flex-1 !py-2 text-xs"
        >
          Add to Base App
        </button>
        <button
          onClick={() =>
            sdk.actions
              .composeCast({
                // Share the actual result when there is one → far more viral than a
                // generic pitch. The embed carries the token so a tap opens the mini
                // app already on this token's check — every cast is a funnel entry.
                text: out
                  ? `${check.label.replace(/^[^A-Za-z0-9]+\s*/, "")} · ${addr.trim().slice(0, 6)}…${addr.trim().slice(-4)}\n${out.split("\n").slice(0, 2).join(" · ").slice(0, 180)}\n\nCheck any Base token`
                  : "Check any Base token before you ape rug-score, honeypot, sellability, holders & liquidity — free score, full check pays per-call over x402",
                embeds: [
                  valid
                    ? `https://402.com.tr/app?token=${addr.trim()}${selected ? `&check=${selected}` : ""}`
                    : "https://402.com.tr/app",
                ],
              })
              .catch(() => {})
          }
          className="btn-ghost flex-1 !py-2 text-xs"
        >
          {out ? "↗ Cast result" : "↗ Share"}
        </button>
      </div>

      <a href="/" className="text-center text-xs text-sky-400 hover:underline">
        Browse all services →
      </a>
        </>
      )}
    </main>
  );
}
