/**
 * ERC-8257 tool manifest, served at /.well-known/ai-tool/<slug>.json (rewrite).
 * The manifest bytes must not change between registration and reading, or the
 * onchain manifestHash stops matching — so it is built from the catalog with no
 * per-request data, and the hash is exposed in a header for the registrant.
 */
import { NextResponse } from "next/server";
import { getConfig } from "@/lib/config";
import { manifestHash, toolManifest } from "@/lib/erc8257";

export const dynamic = "force-dynamic";

const ORIGIN = "https://402.com.tr"; // the manifest and endpoint must share one origin

export async function GET(_req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  const creator = getConfig().payTo || "";
  const m = toolManifest(slug.replace(/\.json$/, ""), ORIGIN, creator);
  if (!m) return NextResponse.json({ error: "Unknown tool" }, { status: 404 });
  return NextResponse.json(m, {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "public, s-maxage=300",
      "x-erc8257-manifest-hash": manifestHash(m),
    },
  });
}
