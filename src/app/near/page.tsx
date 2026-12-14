/**
 * The NEAR side of the marketplace: what NEAR agents can buy here, how they
 * pay from NEAR, and a live snapshot of the NEAR market as NEAR Intents sees it.
 *
 * The snapshot is read from NEAR Intents' public token list (prices and routed
 * assets) — the same source the NEAR services price with, so the page and the
 * API agree. If the list cannot be read, the page still renders without it.
 */

import Link from "next/link";
import { Network, WalletCards } from "lucide-react";
import { SERVICES } from "@/lib/services";
import { getSiteUrl } from "@/lib/config";
import { intentsTokens } from "@/lib/near-rpc";
import { nearCreditsOn } from "@/lib/near-funding";
import { PageHero } from "@/components/ui/PageHero";
import { ServiceIcon } from "@/components/ServiceIcon";

export const metadata = {
  title: "NEAR — x402 Bazaar",
  description:
    "Safety and market checks for agents on NEAR: token control, transfer preflight, NEAR Intents swap quotes, pre-trade gate, account and portfolio. Pay from NEAR with USDC, USDT or NEAR.",
};

// Prices move; the list of routed assets does not. Five minutes is plenty.
export const revalidate = 300;

/** Bind-first order: the gate, then what it is built from, then account reads. */
const NEAR_ORDER = [
  "near-pre-trade-gate",
  "near-token-safety",
  "near-transfer-preflight",
  "near-swap-quote",
  "near-account",
  "near-portfolio",
  "near-wallet-activity",
  "near-token-holders",
  "near-swap",
  "near-swap-status",
  "near-staking-yields",
  "near-lending-health",
];

const EXAMPLES: Record<string, string> = {
  "near-pre-trade-gate": "token=wrap.near",
  "near-token-safety": "token=usdt.tether-token.near",
  "near-transfer-preflight": "token=usdt.tether-token.near&to=tether.multisafe.near",
  "near-swap-quote": "from=USDC&to=NEAR&amount=100",
  "near-account": "account=tether.multisafe.near",
  "near-portfolio": "account=tether.multisafe.near",
  "near-wallet-activity": "account=tether.multisafe.near",
  "near-token-holders": "token=usdt.tether-token.near",
  "near-swap": "from=USDC&to=NEAR&amount=100&recipient=alice.near&refundTo=alice.near",
  "near-swap-status": "depositAddress=<from near-swap>",
  "near-staking-yields": "days=7",
  "near-lending-health": "account=alice.near",
};

function fmtPrice(p: number): string {
  if (p >= 1000) return `$${p.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  if (p >= 1) return `$${p.toFixed(2)}`;
  if (p >= 0.01) return `$${p.toFixed(4)}`;
  return `$${p.toPrecision(3)}`;
}

export default async function NearPage() {
  const site = getSiteUrl();
  const tokens = await intentsTokens();
  const services = NEAR_ORDER.map((id) => SERVICES.find((s) => s.id === id)).filter(
    (s): s is (typeof SERVICES)[number] => Boolean(s && !s.hidden),
  );

  const chains = tokens ? new Set(tokens.map((t) => t.blockchain)) : null;
  const near = tokens
    ? tokens
        .filter((t) => t.blockchain === "near" && t.contractAddress && typeof t.price === "number" && t.price > 0)
        .filter((t, i, all) => all.findIndex((x) => x.contractAddress === t.contractAddress) === i)
    : [];
  const wnear = near.find((t) => t.contractAddress === "wrap.near");
  const stables = near.filter((t) => /^(USDC|USDT|USDt|DAI|FRAX|USD1|nrUsdt)$/i.test(t.symbol));
  const others = near
    .filter((t) => !stables.includes(t) && t !== wnear)
    .sort((a, b) => (b.price ?? 0) - (a.price ?? 0));

  return (
    <div className="flex flex-col">
      <PageHero
        icon={Network}
        eyebrow="NEAR"
        title="Check a NEAR token before your agent takes it"
        description={
          <>
            On NEAR, whoever holds a <strong>full-access key</strong> on a token&apos;s account can
            replace its code — and an issuer that holds no key can still hold an <strong>owner role</strong> that pauses,
            blacklists or mints. These checks read that from the chain, test whether you can get back out through
            NEAR Intents, and answer GO / HOLD / STOP. Pay per call, or with a credit token bought from NEAR.
          </>
        }
      />

      <section className="page-panel flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="page-section-title">NEAR market, as NEAR Intents sees it</h2>
          <span className="badge badge-success">live · 5 min</span>
        </div>
        {tokens ? (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div><div className="label">wNEAR</div><div className="mt-1 font-mono text-2xl font-bold">{wnear?.price ? fmtPrice(wnear.price) : "—"}</div></div>
              <div><div className="label">Assets routed</div><div className="mt-1 font-mono text-2xl font-bold">{tokens.length}</div></div>
              <div><div className="label">Chains reached</div><div className="mt-1 font-mono text-2xl font-bold">{chains?.size ?? 0}</div></div>
              <div><div className="label">NEAR tokens priced</div><div className="mt-1 font-mono text-2xl font-bold">{near.length}</div></div>
            </div>
            <div className="overflow-x-auto">
              <table className="page-table">
                <thead>
                  <tr>
                    <th>Token</th><th>Contract</th><th className="text-right">Price</th><th className="text-right">Check</th>
                  </tr>
                </thead>
                <tbody>
                  {[...(wnear ? [wnear] : []), ...stables, ...others].map((t) => (
                    <tr key={t.contractAddress}>
                      <td className="font-semibold">{t.symbol}</td>
                      <td className="font-mono text-[11px] page-muted">
                        {t.contractAddress!.length > 28 ? `${t.contractAddress!.slice(0, 12)}…${t.contractAddress!.slice(-8)}` : t.contractAddress}
                      </td>
                      <td className="text-right font-mono">{fmtPrice(t.price!)}</td>
                      <td className="text-right">
                        <a className="page-link text-xs" href={`${site}/api/x402/near-pre-trade-gate?token=${encodeURIComponent(t.contractAddress!)}&free=1`}>
                          gate
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="page-small page-muted">
              Prices and routed assets from NEAR Intents&apos; public token list. &ldquo;gate&rdquo; runs the NEAR pre-trade
              gate on that token (one free call per day, then paid).
            </p>
          </>
        ) : (
          <p className="page-small page-muted">The NEAR Intents token list is not reachable right now — try again shortly.</p>
        )}
      </section>

      <section className="page-section flex flex-col gap-3">
        <h2 className="page-section-title"><Network size={17} aria-hidden="true" /> NEAR checks</h2>
        <div className="page-grid page-grid-2">
          {services.map((s) => (
            <div key={s.id} className="page-panel page-panel-muted flex flex-col gap-2">
              <div className="flex items-baseline justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2 font-semibold">
                  <ServiceIcon category={s.category} id={s.id} size={16} />
                  <span className="truncate">{s.name}</span>
                </span>
                <span className="font-mono text-sm text-[color:var(--success)]">{s.price}</span>
              </div>
              <p className="page-small page-muted">{s.tagline}</p>
              <code className="page-code text-[11px]">GET /api/x402/{s.id}?{EXAMPLES[s.id]}</code>
            </div>
          ))}
        </div>
      </section>

      <section className="page-panel flex flex-col gap-3">
        <h2 className="page-section-title"><WalletCards size={17} aria-hidden="true" /> Paying from NEAR</h2>
        <ul className="page-muted flex list-disc flex-col gap-2 pl-5 text-sm">
          {nearCreditsOn() && (
            <li>
              <strong className="text-[color:var(--text)]">Credit token, bought from NEAR.</strong> Pay a pack with USDC, USDT or NEAR
              on NEAR through NEAR Intents at <Link className="page-link" href="/credits">/credits</Link>{" "}
              (agents: <code className="codechip">POST /api/credits/near/quote</code>), then send it as the{" "}
              <code className="codechip">x-credit-token</code> header on any call.
            </li>
          )}
          <li><strong className="text-[color:var(--text)]">Chain Signatures.</strong> A NEAR account can control an EVM address and sign the standard x402 payment directly.</li>
          <li><strong className="text-[color:var(--text)]">Free first call.</strong> Add <code className="codechip">?free=1</code> for one call per service per day.</li>
        </ul>
        <p className="page-small page-muted">
          Machine-readable: <a className="page-link" href="/llms.txt">llms.txt</a> ·{" "}
          <a className="page-link" href="/.well-known/x402">catalog</a> ·{" "}
          <a className="page-link" href="/openapi.json">OpenAPI</a> · MCP at <code className="codechip">{site}/api/mcp</code>
        </p>
      </section>
    </div>
  );
}