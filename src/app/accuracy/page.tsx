import type { Metadata } from "next";
import { Target } from "lucide-react";
import { PageHero } from "@/components/ui/PageHero";
import { pageMetadata } from "@/lib/page-metadata";
import { readSummary, HORIZONS } from "@/lib/verdict-ledger";
import { snapshot } from "@/lib/snapshot";
import { SAMPLE_MIN_LIQUIDITY_USD, SAMPLE_PER_FEED } from "@/lib/verdict-sample";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  ...pageMetadata({
    path: "/accuracy",
    title: "Verdict track record — x402 Bazaar",
    description:
      "Did our token verdicts turn out right? SAFE / CAUTION / AVOID verdicts are measured again 1, 7 and 30 days later, in public.",
  }),
};

function H({ children }: { children: React.ReactNode }) {
  return <h2 className="legal-heading">{children}</h2>;
}

/** Below this many tokens the page says that its percentages prove little. */
const SMALL_SAMPLE = 100;

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "—");

export default async function AccuracyPage() {
  // One KV read per instance per 10 minutes: crawlers must not spend the free KV quota.
  const s = await snapshot("page:accuracy", 600_000, readSummary)
    .then((r) => r.value)
    .catch(() => null);
  return (
    <article className="legal-page">
      <PageHero
        icon={Target}
        eyebrow="Track record"
        title="Did our verdicts turn out right?"
        description="Our token verdicts, measured again 1, 7 and 30 days later."
      />
      <div className="legal-body">
        <p>
          Two kinds of verdict are recorded, each with the token&apos;s price and liquidity at that moment: the ones
          agents paid for, and a small daily sample of our own. A daily job measures the same token 1, 7 and 30 days later. A token counts as{" "}
          <strong>collapsed</strong> when its price fell at least 80%, its liquidity fell at least 90%, or no trading
          pair is left.
        </p>

        {!s || s.tokens === 0 ? (
          <p className="mt-6 rounded-lg border border-base-line/60 p-4 text-sm text-gray-400">
            Recording started on 25 December 2026. The first measurements appear one day after the first recorded
            verdicts; the 30-day column fills in from late January 2027.
          </p>
        ) : (
          <>
            <p className="mt-4 text-sm text-gray-400">
              {s.tokens} unique tokens ({s.entries} total snapshots
              {typeof s.scoutTokens === "number" && s.scoutTokens > 0 ? `, including ${s.scoutTokens} live Base launch captures` : ""}) since{" "}
              {s.since ? new Date(s.since).toUTCString().slice(5, 16) : "—"}. Updated {new Date(s.updatedAt).toUTCString()}.
              {" "}{s.paidTokens ?? s.tokens} from paid calls, {s.sampleTokens ?? 0} from our daily sample.
              {" "}Machine-readable JSON: <a className="page-link" href="/api/accuracy">/api/accuracy</a>.
            </p>
            {s.tokens < SMALL_SAMPLE && (
              <p className="mt-4 rounded-lg border border-base-line/60 p-4 text-sm text-gray-400">
                <strong>Too few tokens to judge accuracy yet.</strong> With fewer than {SMALL_SAMPLE} tokens, these
                percentages say very little about how good the verdicts are.
              </p>
            )}
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-gray-400">
                    <th className="px-3 py-2">Verdict</th>
                    <th className="px-3 py-2">Tokens</th>
                    {HORIZONS.map((h) => (
                      <th key={h} className="px-3 py-2">
                        Collapsed after {h}d
                      </th>
                    ))}
                    <th className="px-3 py-2">Median price change, 7d</th>
                  </tr>
                </thead>
                <tbody>
                  {s.classes.map((c) => (
                    <tr key={c.verdict} className="border-t border-base-line/40">
                      <td className="px-3 py-2 font-semibold">{c.verdict}</td>
                      <td className="px-3 py-2">{c.tokens}</td>
                      {HORIZONS.map((h) => {
                        const x = c.horizons[`${h}d`];
                        return (
                          <td key={h} className="px-3 py-2">
                            {x && x.measured ? `${pct(x.collapsed, x.measured)} (${x.collapsed}/${x.measured})` : "not yet"}
                          </td>
                        );
                      })}
                      <td className="px-3 py-2">
                        {c.horizons["7d"]?.medianPriceChangePct != null
                          ? `${c.horizons["7d"].medianPriceChangePct!.toFixed(1)}%`
                          : "not yet"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {Array.isArray(s.caughtRugs) && s.caughtRugs.length > 0 && (
              <>
                <H>Base Rugs &amp; Traps Caught Before Collapse — Ed25519 Proof</H>
                <p className="text-sm text-gray-400">
                  Tokens flagged <strong>AVOID</strong> at <code className="codechip">t0</code> (with an Ed25519-signed
                  timestamp verifiable against{" "}
                  <a className="page-link" href="/.well-known/402-signing-key.json">
                    /.well-known/402-signing-key.json
                  </a>
                  ) that subsequently lost at least 80% of price, 90% of liquidity, or their entire pool within 12h–30d.
                </p>
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-gray-400">
                        <th className="px-3 py-2">Token</th>
                        <th className="px-3 py-2">Chain</th>
                        <th className="px-3 py-2">Flagged at (t0)</th>
                        <th className="px-3 py-2">t0 Liquidity</th>
                        <th className="px-3 py-2">Outcome</th>
                        <th className="px-3 py-2">Cryptographic Proof</th>
                      </tr>
                    </thead>
                    <tbody>
                      {s.caughtRugs.map((r) => (
                        <tr key={`${r.chain}:${r.address}`} className="border-t border-base-line/40">
                          <td className="px-3 py-2 font-mono text-xs">
                            {r.symbol ? <strong className="mr-1.5 text-gray-200">${r.symbol}</strong> : null}
                            {r.address.slice(0, 6)}…{r.address.slice(-4)}
                          </td>
                          <td className="px-3 py-2 capitalize">{r.chain}</td>
                          <td className="px-3 py-2 text-xs text-gray-400">{new Date(r.verdictAt).toUTCString().slice(5, 22)}</td>
                          <td className="px-3 py-2">{r.t0LiquidityUsd ? `$${r.t0LiquidityUsd.toLocaleString()}` : "not reported"}</td>
                          <td className="px-3 py-2 text-red-400">
                            {r.priceChangePct.toFixed(1)}% ({r.horizon})
                          </td>
                          <td className="px-3 py-2 text-xs">
                            <a className="page-link" href={r.proofUrl} target="_blank" rel="noreferrer">
                              {r.ed25519Signed ? "Ed25519 Proof" : "t0 Record"}
                            </a>
                            {" · "}
                            <a className="page-link" href={r.cardUrl} target="_blank" rel="noreferrer">
                              PNG Card
                            </a>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </>
        )}

        <H>How it is counted</H>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>Each token counts once, with the first verdict we recorded for it (never retroactively edited).</li>
          <li>
            Our daily sample follows a fixed rule: up to {SAMPLE_PER_FEED} new and {SAMPLE_PER_FEED} trending Base tokens, in
            the order GeckoTerminal lists them, with at least ${SAMPLE_MIN_LIQUIDITY_USD.toLocaleString("en-US")} of
            liquidity and not recorded before. They get the same check customers buy, and every answer except UNKNOWN is
            recorded, right or wrong.
          </li>
          <li>Price and liquidity come from the token&apos;s deepest trading pair on DexScreener.</li>
          <li>Tokens with no trading pair at verdict time cannot be measured and are left out of the percentages.</li>
          {s?.scoutTokens ? (
            <li>Includes new Base launches captured by our own token scout, next to verdicts agents paid for (<a className="page-link" href="/radar">/radar</a>).</li>
          ) : null}
          <li>A collapse after an AVOID is the guard working; a collapse after a SAFE is a miss we publish openly.</li>
        </ul>
        <p className="mt-4 text-xs text-gray-500">Not financial advice. Past verdicts do not guarantee future results.</p>
      </div>
    </article>
  );
}
