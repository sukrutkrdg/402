import type { Metadata } from "next";
import { Target } from "lucide-react";
import { PageHero } from "@/components/ui/PageHero";
import { pageMetadata } from "@/lib/page-metadata";
import { readSummary, HORIZONS } from "@/lib/verdict-ledger";
import { snapshot } from "@/lib/snapshot";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  ...pageMetadata({
    path: "/accuracy",
    title: "Verdict track record — x402 Bazaar",
    description:
      "Did our token verdicts turn out right? Every paid SAFE / CAUTION / AVOID verdict is measured again 1, 7 and 30 days later, in public.",
  }),
};

function H({ children }: { children: React.ReactNode }) {
  return <h2 className="legal-heading">{children}</h2>;
}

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
        description="Every paid token verdict, measured again 1, 7 and 30 days later."
      />
      <div className="legal-body">
        <p>
          When an agent pays for a token verdict, we record what we said (SAFE, CAUTION or AVOID) together with the
          token&apos;s price and liquidity at that moment. A daily job looks at the same token 1, 7 and 30 days later.
          A token counts as <strong>collapsed</strong> when its price fell at least 80%, its liquidity fell at least
          90%, or no trading pair is left.
        </p>

        {!s || s.tokens === 0 ? (
          <p className="mt-6 rounded-lg border border-base-line/60 p-4 text-sm text-gray-400">
            Recording started on 25 December 2026. The first measurements appear one day after the first paid
            verdicts; the 30-day column fills in from late January 2027.
          </p>
        ) : (
          <>
            <p className="mt-4 text-sm text-gray-400">
              {s.tokens} tokens ({s.entries} paid verdicts) since {s.since ? new Date(s.since).toUTCString().slice(5, 16) : "—"}.
              Updated {new Date(s.updatedAt).toUTCString()}.
            </p>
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
          </>
        )}

        <H>How it is counted</H>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>Each token counts once, with the first verdict we sold for it.</li>
          <li>Price and liquidity come from the token&apos;s deepest trading pair on DexScreener.</li>
          <li>Tokens with no trading pair at verdict time cannot be measured and are left out of the percentages.</li>
          <li>Only verdicts paid over x402 are recorded; that includes our own test calls, which are mostly well-known tokens.</li>
          <li>A collapse after an AVOID is the verdict working; a collapse after a SAFE is a miss we publish.</li>
        </ul>
        <p className="mt-4 text-xs text-gray-500">Not financial advice. Past verdicts do not guarantee future results.</p>
      </div>
    </article>
  );
}
