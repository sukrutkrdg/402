import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Crawlers and indexers send about one bare request a second across 250
 * services. Each one only ever gets the 402 challenge (no handler, no upstream),
 * but metering it with the KV limiter (INCR, sometimes + EXPIRE) spent the
 * whole free Upstash quota — 500K commands — in days (found 2026-12-23), and a
 * spent quota fails the PAID paths closed. A bare request now uses the
 * per-instance limiter; anything that can run a handler keeps the KV one.
 */
const src = readFileSync("src/app/api/x402/[service]/route.ts", "utf8");
const block = src.slice(src.indexOf("const bareChallenge"), src.indexOf("if (!rl.ok)"));

describe("x402 route: bare challenges cost no KV", () => {
  it("a bare request is metered in memory, not in KV", () => {
    expect(block).toMatch(/bareChallenge\s*\?\s*rateLimit\(/);
  });

  it("anything that can run a handler is still not bare", () => {
    for (const needle of ["!presented", '"x-payment"', '"payment-signature"', '"x-warden-internal"', '"free"', '"x-402-free"']) {
      expect(block).toContain(needle);
    }
  });

  it("credit-token and other callers keep the global KV limiter", () => {
    expect(block).toMatch(/rateLimitKv\(`x402:ck:/);
    expect(block).toMatch(/rateLimitKv\(`x402:\$\{clientIp\(req\)\}`/);
  });
});
