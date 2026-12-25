/**
 * A2A JSON-RPC endpoint (free concierge). See src/lib/a2a.ts.
 * GET returns the agent card too, for clients that probe the endpoint itself.
 */
import { NextResponse } from "next/server";
import { getSiteUrl } from "@/lib/config";
import { agentCard, handleA2a } from "@/lib/a2a";

export const dynamic = "force-dynamic";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, a2a-version, a2a-extensions",
};
const MAX_BODY = 16_384;

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}

export function GET() {
  return NextResponse.json(agentCard(getSiteUrl()), { headers: { ...CORS, "Cache-Control": "public, s-maxage=300" } });
}

export async function POST(req: Request) {
  const raw = await req.text();
  if (raw.length > MAX_BODY) {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request too large" } }, { status: 413, headers: CORS });
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { headers: CORS });
  }
  return NextResponse.json(handleA2a(getSiteUrl(), body), { headers: CORS });
}
