/** ERC-8004 registration file, served at /.well-known/agent-registration.json. See src/lib/erc8004.ts. */
import { NextResponse } from "next/server";
import { agentRegistration } from "@/lib/erc8004";

export const dynamic = "force-dynamic";

const ORIGIN = "https://402.com.tr"; // the agentURI and every endpoint share one origin

export function GET() {
  return NextResponse.json(agentRegistration(ORIGIN), {
    headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "public, s-maxage=300" },
  });
}
