/**
 * Public machine-readable Verdict Track Record & Caught Base Rugs feed.
 * Cached per instance so agents, dashboards and researchers can verify our
 * longitudinal accuracy without burning KV quota.
 */
import { NextResponse } from "next/server";
import { readSummary } from "@/lib/verdict-ledger";
import { snapshot } from "@/lib/snapshot";

export const dynamic = "force-dynamic";

export async function GET() {
  const s = await snapshot("api:accuracy", 300_000, readSummary)
    .then((r) => r.value)
    .catch(() => null);
  return NextResponse.json(
    {
      methodology: {
        collapsedDefinition: "Price down >= 80%, liquidity down >= 90% (when reported at both times), or no trading pair left vs deepest DexScreener pair at verdict time (t0).",
        deduplication: "One entry per token (chain + address): its FIRST recorded verdict counts forever.",
        sources: ["paid x402 / credit verdicts", "autonomous Base Token Scout t0 launch captures"],
      },
      summary: s,
    },
    { headers: { "cache-control": "public, s-maxage=300, stale-while-revalidate=600", "access-control-allow-origin": "*" } },
  );
}
