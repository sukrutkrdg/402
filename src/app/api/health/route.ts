/** Cheap liveness probe (no async/KV) for monitors & agent bootstrap. */

import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export function GET() {
  // envFp: see scripts/env-fingerprint.mjs; read by scripts/vercel-ignore.sh.
  return NextResponse.json({ ok: true, ts: new Date().toISOString(), envFp: process.env.BUILD_ENV_FP || null });
}
