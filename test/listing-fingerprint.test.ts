import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { listingFingerprint, listingFpKey, LISTING_FP_SECONDS } from "../src/lib/listing-fingerprint";

const base = { id: "token-risk", name: "Token Safety Check", description: "Token safety check.", price: "$0.03", category: "Onchain" };

describe("listing fingerprint", () => {
  it("is stable for the same listing", () => {
    expect(listingFingerprint(base)).toBe(listingFingerprint({ ...base }));
    expect(listingFingerprint(base)).toMatch(/^[0-9a-f]{16}$/);
  });

  it("changes when anything the index shows changes", () => {
    const fp = listingFingerprint(base);
    expect(listingFingerprint({ ...base, name: "Token Risk Check" })).not.toBe(fp);
    // token-risk has a short text for the challenge, so test this on a service without one.
    const plain = { ...base, id: "token-age" };
    expect(listingFingerprint({ ...plain, description: "Other." })).not.toBe(listingFingerprint(plain));
    expect(listingFingerprint({ ...base, price: "$0.02" })).not.toBe(fp);
    // Tags come from the id, so another id is another tag list.
    expect(listingFingerprint({ ...base, id: "token-price" })).not.toBe(fp);
  });

  it("keys and TTL outlive the 30-day index window", () => {
    expect(listingFpKey("x")).toBe("idx:fp:x");
    expect(LISTING_FP_SECONDS).toBeGreaterThan(30 * 24 * 3600);
  });
});

describe("index-all uses the fingerprint", () => {
  const cron = readFileSync(new URL("../src/app/api/cron/index-all/route.ts", import.meta.url), "utf8");
  const paid = readFileSync(new URL("../src/app/api/x402/[service]/route.ts", import.meta.url), "utf8");

  it("a changed listing overrides freshness and goes first", () => {
    expect(cron).toMatch(/notDue && !changed/);
    expect(cron).toMatch(/changed \? -1/);
  });

  it("a missing record is a baseline, not a change (no catalogue-wide re-buy)", () => {
    expect(cron).toMatch(/Boolean\(seenFp\) && seenFp !== fp/);
  });

  it("both settlement paths record what the index now shows", () => {
    expect(cron).toMatch(/kvSet\(listingFpKey\(s\.id\), listingFingerprint\(s\)/);
    expect(paid).toMatch(/kvSet\(listingFpKey\(service\.id\), listingFingerprint\(service\)/);
  });
});
