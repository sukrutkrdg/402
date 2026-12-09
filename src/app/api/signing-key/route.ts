/**
 * The published Ed25519 public key that verifies seller-origin signatures on
 * paid responses (see src/lib/response-signature.ts). A reader pins this to prove
 * 402.com.tr issued a particular response. Served at /.well-known/402-signing-key.json.
 */
import { NextResponse } from "next/server";
import { signingKeyInfo } from "@/lib/response-signature";

export const dynamic = "force-dynamic";

export function GET() {
  return NextResponse.json(signingKeyInfo(), {
    headers: { "cache-control": "public, max-age=300", "access-control-allow-origin": "*" },
  });
}
