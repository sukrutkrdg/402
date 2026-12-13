/** Public, non-sensitive vanity stats for the landing strip (no revenue, no per-service breakdown). */

import { NextResponse } from "next/server";
import { SERVICES } from "@/lib/services";
import { getCallsServed, getPaidServed } from "@/lib/usage";
import { snapshot } from "@/lib/snapshot";

export const dynamic = "force-dynamic";

export async function GET() {
  const { value } = await snapshot("api:public-stats", 60_000, async () => {
    const [callsServed, paidServed] = await Promise.all([getCallsServed(), getPaidServed()]);
    return {
      services: SERVICES.filter((s) => !s.hidden).length,
      callsServed,
      paidServed,
    };
  });
  return NextResponse.json(value, {
    headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120" },
  });
}
