// A short, non-reversible fingerprint of the deployment's configuration.
//
// Every variable named in .env.example (name and value) is hashed together, so
// any change to them, such as a rotated Upstash token, changes the fingerprint.
// The build bakes it into /api/health, and scripts/vercel-ignore.sh compares the
// live one with the current env: a "Redeploy" made only to apply new env vars is
// never skipped again. Only a truncated SHA-256 of many secrets together is
// published, which reveals nothing about any one of them.
//
// Add new env vars to .env.example (the repo convention), or a change to them
// alone will not force a build.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function envFingerprint(env = process.env, examplePath = new URL("../.env.example", import.meta.url)) {
  const names = new Set();
  for (const line of readFileSync(examplePath, "utf8").split(/\r?\n/)) {
    const m = /^#?\s*([A-Z][A-Z0-9_]*)=/.exec(line);
    if (m) names.add(m[1]);
  }
  const body = [...names].sort().map((n) => `${n}=${env[n] ?? ""}`).join("\n");
  return createHash("sha256").update(body).digest("hex").slice(0, 16);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.stdout.write(envFingerprint());
}
