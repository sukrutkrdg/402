import { NextResponse } from "next/server";
import { getSiteUrl } from "@/lib/config";
import { chainsDirectory } from "@/lib/chains-directory";

/** Free, unauthenticated: the chains safe-swap and token-verdict serve, with the symbols each accepts. */
export async function GET() {
  return NextResponse.json(chainsDirectory(getSiteUrl()), {
    headers: {
      "cache-control": "public, max-age=300",
      "access-control-allow-origin": "*",
    },
  });
}
