/**
 * Cryptographic t0 verdict proof lookup (GET /api/accuracy/proof?id=... or ?address=0x...).
 *
 * Returns the exact recorded t0 verdict snapshot, its Ed25519 signature over the
 * canonical verdict-proof message, and the measured 12h / 1d / 7d / 30d outcomes —
 * verifiable independently against /.well-known/402-signing-key.json.
 */
import { NextRequest, NextResponse } from "next/server";
import { getSiteUrl } from "@/lib/config";
import * as kv from "@/lib/kv";
import { signedCardUrl } from "@/lib/verdict-card";
import { EARLY_RUG_LABEL, HORIZONS, collapsed, firstPerToken, listVerdicts, __test, type Outcome } from "@/lib/verdict-ledger";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const id = (url.searchParams.get("id") || "").trim();
  const address = (url.searchParams.get("address") || "").trim().toLowerCase();
  if (!id && !address) {
    return NextResponse.json({ error: "Pass ?id=<verdictId> or ?address=0x… to retrieve a t0 verdict proof." }, { status: 400 });
  }

  const entries = firstPerToken(await listVerdicts());
  const entry = entries.find((e) => (id ? e.id === id : e.address.toLowerCase() === address));
  if (!entry) {
    return NextResponse.json({ error: "No recorded t0 verdict found for that id or address." }, { status: 404 });
  }

  const windows: Array<number | string> = [EARLY_RUG_LABEL, ...HORIZONS];
  const keys = windows.map((w) => __test.outcomeKey(entry.id, w));
  const rawOutcomes = typeof kv.kvGetMany === "function" ? await kv.kvGetMany(keys) : await Promise.all(keys.map((k) => kv.kvGet(k)));
  const outcomes: Record<string, { measuredAt: string; snapshot: Outcome["snap"]; collapsed: boolean | null }> = {};
  windows.forEach((w, idx) => {
    const raw = rawOutcomes[idx];
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as Outcome;
      const label = typeof w === "number" ? `${w}d` : w;
      outcomes[label] = {
        measuredAt: parsed.at,
        snapshot: parsed.snap,
        collapsed: entry.t0 ? collapsed(entry.t0, parsed.snap) : null,
      };
    } catch {
      /* ignore malformed row */
    }
  });

  const site = getSiteUrl();
  return NextResponse.json(
    {
      id: entry.id,
      chain: entry.chain,
      address: entry.address,
      symbol: entry.symbol ?? null,
      source: entry.source ?? "paid",
      verdict: entry.verdict,
      confidence: entry.confidence ?? null,
      reason: entry.reason ?? null,
      recordedAt: entry.at,
      t0Snapshot: entry.t0,
      ed25519Proof: entry.proof
        ? {
            ...entry.proof,
            decodedMessage: Buffer.from(entry.proof.msgB64, "base64").toString("utf8"),
            verifyAgainst: `${site}/.well-known/402-signing-key.json`,
          }
        : null,
      outcomes,
      cardUrl: signedCardUrl({
        v: entry.verdict,
        addr: entry.address,
        conf: entry.confidence ?? "high",
        reason: entry.reason ?? `Recorded ${entry.verdict} at ${entry.at}`,
      }),
    },
    { headers: { "cache-control": "public, s-maxage=120", "access-control-allow-origin": "*" } },
  );
}
