import { describe, it, expect } from "vitest";
import { SERVICES } from "@/lib/services";

/**
 * The CDP x402 payment API limits paymentPayload.resource.description to 500
 * Unicode code points. A longer PUBLISHED description fails OpenAPI validation
 * BEFORE payment verification, and the resource silently stops re-indexing in
 * the Bazaar discovery index (coinbase/cdp-sdk#759 — sol-safe-launches 571,
 * x402-market-intel 755, sign-guard 582, buy-credits 525 all dropped out).
 * This guard fails the build before such a description ships.
 */
const LIMIT = 500;

describe("catalog descriptions fit the CDP payment-payload limit", () => {
  it(`every service description is at most ${LIMIT} Unicode code points`, () => {
    const over = SERVICES.map((s) => ({ id: s.id, len: [...(s.description ?? "")].length })).filter((s) => s.len > LIMIT);
    expect(over, `description(s) over ${LIMIT} code points: ${JSON.stringify(over)}`).toEqual([]);
  });
});
