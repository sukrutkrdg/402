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
import { isRevokedKey } from "@/lib/response-signature";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { snapshot } from "@/lib/snapshot";
import { signedCardUrl } from "@/lib/verdict-card";
import { EARLY_RUG_LABEL, HORIZONS, collapsed, firstPerToken, listVerdictsChecked, parseOutcome, __test, type Outcome } from "@/lib/verdict-ledger";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const rl = rateLimit(`accuracy-proof:${clientIp(req)}`, 30, 60_000);
  if (!rl.ok) {
    return NextResponse.json({ error: "Too many requests." }, { status: 429, headers: { "retry-after": String(Math.ceil(rl.retryAfterMs / 1000)) } });
  }
  const url = new URL(req.url);
  const id = (url.searchParams.get("id") || "").trim();
  const address = (url.searchParams.get("address") || "").trim();
  if (!id && !address) {
    return NextResponse.json({ error: "Pass ?id=<verdictId> or ?address=0x… to retrieve a t0 verdict proof." }, { status: 400 });
  }

  // Checked before the store is read, so junk costs nothing.
  if (id ? !/^[a-z0-9]{6,24}$/i.test(id) : !/^(0x[0-9a-f]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/i.test(address)) {
    return NextResponse.json({ error: "That is not a verdict id or a token address." }, { status: 400 });
  }

  // The list is read once per instance every 5 minutes, not once per request.
  let entries;
  try {
    entries = await snapshot("api:accuracy-proof", 300_000, async () => {
      const all = await listVerdictsChecked();
      if (!all) throw new Error("ledger unreadable");
      return firstPerToken(all);
    }).then((r) => r.value);
  } catch {
    entries = null;
  }
  if (!entries) return NextResponse.json({ error: "The record cannot be read right now. Try again shortly." }, { status: 503 });
  // Solana addresses are case-sensitive; EVM ones are not.
  const evm = address.startsWith("0x");
  const entry = entries.find((e) => (id ? e.id === id : evm ? e.address.toLowerCase() === address.toLowerCase() : e.address === address));
  if (!entry) {
    return NextResponse.json({ error: "No recorded t0 verdict found for that id or address." }, { status: 404 });
  }

  const windows: Array<number | string> = [EARLY_RUG_LABEL, ...HORIZONS];
  const keys = windows.map((w) => __test.outcomeKey(entry.id, w));
  const rawOutcomes = await kv.kvGetMany(keys);
  const outcomes: Record<string, { measuredAt: string; snapshot: Outcome["snap"]; collapsed: boolean | null }> = {};
  windows.forEach((w, idx) => {
    const parsed = parseOutcome(rawOutcomes[idx]);
    if (!parsed) return;
    outcomes[typeof w === "number" ? `${w}d` : w] = {
      measuredAt: parsed.at,
      snapshot: parsed.snap,
      collapsed: entry.t0 ? collapsed(entry.t0, parsed.snap) : null,
    };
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
            // Signed with a key that later proved public: the record stands, the signature proves nothing.
            ...(isRevokedKey(entry.proof.pubkey) ? { revoked: true } : {}),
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
