/** A2A agent card, served at /.well-known/agent-card.json (and the older agent.json). */
import { NextResponse } from "next/server";
import { getSiteUrl } from "@/lib/config";
import { agentCard } from "@/lib/a2a";

export const dynamic = "force-dynamic";

export function GET() {
  return NextResponse.json(agentCard(getSiteUrl()), {
    headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "public, s-maxage=300" },
  });
}
