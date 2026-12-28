"use client";

import { useEffect, useRef, useState } from "react";
import { sdk } from "@farcaster/miniapp-sdk";
import { stringToHex } from "viem";
import { mainnet } from "viem/chains";
import { useAccount, useConnect, useDisconnect, useSignMessage, useSwitchChain } from "wagmi";
import type { Connector } from "wagmi";
import type { EthProvider } from "@/lib/x402-wallet";

interface Tier {
  tier: string;
  usd: number;
  credits: number;
}

interface Minted {
  creditToken: string;
  balanceUsd: number;
  paidUsd: number;
  creditedUsd: number;
  bonusUsd: number;
  expiresInDays: number;
  txHash?: string;
  payer?: string;
}

const STASH = "x402-eth-credit-token";
const TX_RE = /^0x[0-9a-f]{64}$/;

/** Must stay identical to ethCreditClaimMessage() in src/lib/eth-credits.ts. */
function claimMessage(txHash: string): string {
  return `x402 Bazaar: claim Ethereum credits for ${txHash.trim().toLowerCase()}`;
}

function CopyRow({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs uppercase tracking-wide text-gray-500">{label}</span>
      <div className="flex flex-wrap items-center gap-2">
        <code className="min-w-0 flex-1 break-all rounded-xl border border-base-line bg-black/60 p-3 text-[13px] text-sky-200">
          {value}
        </code>
        <button
          type="button"
          onClick={() => {
            navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
          className="rounded-xl border border-base-line px-4 py-2 text-sm hover:border-emerald-400"
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}

export default function EthCreditsClient({
  payTo,
  usdcAddress,
  usdtAddress,
  minUsd,
  minConfirmations,
  tiers,
}: {
  payTo: string;
  usdcAddress: string;
  usdtAddress: string;
  minUsd: number;
  minConfirmations: number;
  tiers: Tier[];
}) {
  const { address, chainId, connector, isConnected } = useAccount();
  const { connectors, connectAsync } = useConnect();
  const { disconnectAsync } = useDisconnect();
  const { switchChainAsync } = useSwitchChain();
  const { signMessageAsync } = useSignMessage();
  const [txHash, setTxHash] = useState("");
  const [manualSig, setManualSig] = useState("");
  const [picker, setPicker] = useState<readonly Connector[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [minted, setMinted] = useState<Minted | null>(null);
  const [copied, setCopied] = useState(false);
  const mintedRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    try {
      const stashed = sessionStorage.getItem(STASH);
      if (stashed) setMinted(JSON.parse(stashed) as Minted);
    } catch {
      /* storage unavailable */
    }
  }, []);

  // If the visitor previously connected to 402.com.tr on Base, wallets like OKX
  // remember Base as the site's dApp network and show a mismatch warning. Sync
  // the dApp binding to Ethereum Mainnet (0x1) as soon as this page mounts.
  useEffect(() => {
    if (!isConnected || !connector || chainId === mainnet.id) return;
    let cancelled = false;
    (async () => {
      try {
        if (await sdk.isInMiniApp().catch(() => false)) return;
        if (cancelled) return;
        const provider = (await connector.getProvider().catch(() => null)) as EthProvider | null;
        if (provider) {
          await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x1" }] });
        } else {
          await switchChainAsync({ chainId: mainnet.id });
        }
      } catch {
        /* user can still switch manually or sign directly */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isConnected, connector, chainId, switchChainAsync]);

  function keep(m: Minted, scroll = false) {
    setMinted(m);
    try {
      sessionStorage.setItem(STASH, JSON.stringify(m));
    } catch {
      /* private mode */
    }
    if (scroll && typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: "smooth" });
      requestAnimationFrame(() => {
        mintedRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
  }

  function clearSaved() {
    setMinted(null);
    try {
      sessionStorage.removeItem(STASH);
    } catch {
      /* ignore */
    }
  }

  async function submitClaim(normalizedHash: string, signature: string) {
    const r = await fetch("/api/credits/ethereum", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ txHash: normalizedHash, signature }),
    });
    const j = (await r.json()) as Partial<Minted> & { error?: string };
    if (!r.ok) throw new Error(j.error ?? "Claim failed");
    keep(j as Minted, true);
  }

  const isFc = (c: Connector) => /farcaster/i.test(c.id) || /farcaster/i.test(c.type);

  async function connectAndClaim(chosen?: Connector) {
    const h = txHash.trim().toLowerCase();
    if (!TX_RE.test(h)) {
      setError("Paste the 0x… transaction hash (66 characters) of your Ethereum USDC transfer.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      let inMiniApp = false;
      try {
        inMiniApp = await sdk.isInMiniApp();
      } catch {
        inMiniApp = false;
      }

      let acct = address as `0x${string}` | undefined;
      let conn = connector;

      if (!isConnected || !acct || !conn || (chosen && conn.id !== chosen.id)) {
        let preferred = chosen;
        if (!preferred) {
          if (inMiniApp) {
            preferred = connectors.find(isFc) ?? connectors[0];
          } else {
            const web = connectors.filter((c) => !isFc(c));
            if (web.length > 1) {
              setPicker(web);
              setBusy(false);
              return;
            }
            preferred = web[0] ?? connectors[0];
          }
        }
        if (!preferred) {
          throw new Error("No browser wallet found. You can also sign externally and paste the signature below.");
        }
        // wagmiConfig lists Base first for x402; pass mainnet (chainId 1) explicitly
        // so wallets like OKX connect on Ethereum Mainnet instead of Base.
        const res = await connectAsync({ connector: preferred, chainId: mainnet.id });
        acct = res.accounts?.[0];
        conn = preferred;
        setPicker(null);
      }
      if (!acct || !conn) {
        throw new Error("Could not connect wallet. Approve the connection in your wallet and retry.");
      }

      const msg = claimMessage(h);
      let signature: string;
      const provider = ((await conn.getProvider().catch(() => null)) as EthProvider | null);
      if (provider) {
        if (!inMiniApp && chainId !== mainnet.id) {
          await provider
            .request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x1" }] })
            .catch(() => {
              /* personal_sign is chain-agnostic; proceed even if wallet keeps its active chain */
            });
        }
        signature = (await provider.request({
          method: "personal_sign",
          params: [stringToHex(msg), acct],
        })) as string;
      } else {
        signature = await signMessageAsync({ account: acct, message: msg });
      }

      await submitClaim(h, signature);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not sign or claim credits.");
    } finally {
      setBusy(false);
    }
  }

  async function claimWithSignature() {
    const h = txHash.trim().toLowerCase();
    const sig = manualSig.trim();
    if (!TX_RE.test(h)) {
      setError("Paste the 0x… transaction hash (66 characters) of your Ethereum USDC transfer.");
      return;
    }
    if (!/^0x[0-9a-fA-F]{130,}$/.test(sig)) {
      setError("Paste the 0x… personal_sign signature produced by the wallet that sent the USDC.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await submitClaim(h, sig);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Claim failed.");
    } finally {
      setBusy(false);
    }
  }

  const normalized = txHash.trim().toLowerCase();
  const hasValidHash = TX_RE.test(normalized);

  return (
    <div className="flex flex-col gap-6">
      {minted && (
        <section ref={mintedRef} className="page-panel flex flex-col gap-3 border-emerald-500/40 bg-emerald-500/5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-emerald-300">Credit token minted — save it now</h2>
            <span className="text-xs text-gray-400">
              Balance: ${minted.balanceUsd.toFixed(2)} (paid ${minted.paidUsd.toFixed(2)}, bonus $
              {minted.bonusUsd.toFixed(2)})
            </span>
          </div>
          <p className="text-sm text-gray-300">
            This token is shown once. Send it as the <code className="codechip">x-credit-token</code> header on any
            paid endpoint.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-xl border border-emerald-500/30 bg-black/70 p-3 text-sm text-emerald-200">
              {minted.creditToken}
            </code>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard.writeText(minted.creditToken);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
              className="rounded-xl border border-emerald-500/40 px-4 py-2 text-sm text-emerald-200 hover:bg-emerald-500/10"
            >
              {copied ? "Copied" : "Copy token"}
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-400">
            <span>
              Valid for {minted.expiresInDays} days. Lost it? Recover by signing from the paying wallet on{" "}
              <a className="page-link" href="/credits">
                /credits
              </a>
              .
            </span>
            <button type="button" onClick={clearSaved} className="underline hover:text-gray-200">
              I saved it — hide
            </button>
          </div>
        </section>
      )}

      <section className="page-panel flex flex-col gap-4">
        <h2 className="text-lg font-semibold">1. Send USDC or USDT on Ethereum mainnet</h2>
        <p className="text-sm text-gray-400">
          From your own wallet (not an exchange withdrawal — you must sign with the sending address), send at least{" "}
          <strong className="text-gray-200">{minUsd} USDC or USDT</strong> with a plain ERC-20 transfer. Wait{" "}
          {minConfirmations} blocks (~30 seconds) and claim within 24 hours.
        </p>
        <CopyRow label="Seller receiving address (payTo)" value={payTo} />
        <CopyRow label="USDC contract on Ethereum (eip155:1)" value={usdcAddress} />
        <CopyRow label="USDT contract on Ethereum (eip155:1)" value={usdtAddress} />
        <div className="flex flex-wrap gap-2 pt-1 text-xs text-gray-400">
          {tiers.map((t) => {
            const bonusPct = Math.round(((t.credits - t.usd * 100) / (t.usd * 100)) * 100);
            return (
              <span key={t.tier} className="rounded-lg border border-base-line bg-black/40 px-2.5 py-1">
                ${t.usd}+ → {bonusPct > 0 ? `+${bonusPct}% bonus` : "1:1 credits"}
              </span>
            );
          })}
        </div>
      </section>

      <section className="page-panel flex flex-col gap-4">
        <h2 className="text-lg font-semibold">2. Claim your credit token</h2>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs uppercase tracking-wide text-gray-500">Transaction hash</span>
          <input
            type="text"
            value={txHash}
            onChange={(e) => setTxHash(e.target.value)}
            placeholder="0x…"
            className="rounded-xl border border-base-line bg-black/60 p-3 font-mono text-sm text-gray-100 outline-none focus:border-sky-400"
          />
        </label>

        {hasValidHash && <CopyRow label="Message to sign (personal_sign)" value={claimMessage(normalized)} />}

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={busy}
            onClick={() => connectAndClaim()}
            className="rounded-xl bg-sky-500 px-5 py-2.5 text-sm font-medium text-black transition hover:bg-sky-400 disabled:opacity-40"
          >
            {busy ? "Verifying…" : isConnected ? "Sign & claim with connected wallet" : "Connect wallet & claim"}
          </button>
          {isConnected && address && (
            <span className="flex flex-wrap items-center gap-2 text-xs text-gray-400">
              <span>
                Connected: {address.slice(0, 6)}…{address.slice(-4)}
                {chainId === mainnet.id ? " (Ethereum)" : ""}
              </span>
              {chainId !== mainnet.id && (
                <button
                  type="button"
                  onClick={() => {
                    switchChainAsync({ chainId: mainnet.id }).catch(() => {});
                  }}
                  className="text-amber-300 underline hover:text-amber-200"
                >
                  Switch dApp to Ethereum
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  disconnectAsync().catch(() => {});
                  setPicker(null);
                }}
                className="underline hover:text-gray-200"
              >
                Change wallet
              </button>
            </span>
          )}
        </div>

        {picker && (
          <div className="flex flex-col gap-2 rounded-xl border border-base-blue/30 bg-base-blue/10 p-3">
            <span className="text-xs text-sky-200">Choose a wallet:</span>
            <div className="flex flex-wrap gap-2">
              {picker.map((c) => (
                <button
                  key={c.uid}
                  type="button"
                  onClick={() => connectAndClaim(c)}
                  className="btn-ghost !px-3 !py-1.5 text-xs"
                >
                  {c.name}
                </button>
              ))}
              <button type="button" onClick={() => setPicker(null)} className="btn-ghost !px-3 !py-1.5 text-xs opacity-60">
                Cancel
              </button>
            </div>
          </div>
        )}

        <details className="rounded-xl border border-base-line bg-black/30 p-3 text-sm text-gray-400">
          <summary className="cursor-pointer select-none text-gray-300">
            Signed externally (agent wallet / CLI)? Paste signature
          </summary>
          <div className="mt-3 flex flex-col gap-3">
            <textarea
              rows={2}
              value={manualSig}
              onChange={(e) => setManualSig(e.target.value)}
              placeholder="0x…"
              className="rounded-xl border border-base-line bg-black/60 p-3 font-mono text-xs text-gray-100 outline-none focus:border-sky-400"
            />
            <button
              type="button"
              disabled={busy}
              onClick={claimWithSignature}
              className="self-start rounded-xl border border-base-line px-4 py-2 text-sm text-gray-200 hover:border-sky-400 disabled:opacity-40"
            >
              Claim with signature
            </button>
          </div>
        </details>

        {error && <p className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-200">{error}</p>}
      </section>

      <section className="page-panel flex flex-col gap-2 text-xs text-gray-500">
        <p>
          Scripted / agent flow: <code className="text-sky-300">GET /api/credits/ethereum</code> for exact rules and{" "}
          <code className="text-sky-300">POST /api/credits/ethereum</code> with{" "}
          <code className="text-sky-300">{`{"txHash":"0x…","signature":"0x…"}`}</code>.
        </p>
        <p>
          Restricted AI wallet cannot call <code className="text-sky-300">personal_sign</code>? Pre-register a
          signature-free order at <code className="text-sky-300">POST /api/credits/ethereum/order</code>{" "}
          (<code className="text-sky-300">{`{"sender":"0x…","usd":5}`}</code>), send the exact 6-decimal transfer, and
          claim with <code className="text-sky-300">{`{"txHash":"0x…","orderId":"…","orderSecret":"eos_…"}`}</code>.
          Paused an agent? Unused paid principal refunds back to the paying wallet via{" "}
          <code className="text-sky-300">GET/POST /api/credits/refund</code>.
        </p>
        <p>
          Need per-agent daily caps? Split your token at{" "}
          <a className="page-link" href="/fleet">
            /fleet
          </a>
          . Paying on Base or NEAR instead? See{" "}
          <a className="page-link" href="/credits">
            /credits
          </a>
          .
        </p>
      </section>
    </div>
  );
}
