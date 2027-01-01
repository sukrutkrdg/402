import { describe, expect, it } from "vitest";
import { CHALLENGE_DESCRIPTIONS, CHALLENGE_DESCRIPTION_MAX, challengeDescription } from "@/lib/challenge-descriptions";
import { listingFingerprint } from "@/lib/listing-fingerprint";
import { SERVICES } from "@/lib/services";

// The 38 services we list on vAPI, which drops the input fields above 200 characters.
const ON_VAPI =
  "token-risk,sellability,pre-trade-gate,honeypot-check,address-trust,sanctions,sign-guard,url-risk,sol-token-verdict,prompt-injection-check,email-verify,sanctions-name,domain-check,company-lei,counterparty-check,weather,url-extract,vat-check,iban-check,fx-convert,safe-swap,swap-route,tokenized-stock-price,stock-quote-check,token-price,defi-tvl,gas-oracle,trending-tokens,business-days,address-check,phone-check,bic-check,tax-id-check,sepa-creditor,receipt-parse,hs-code,tracking-detect".split(",");

describe("challenge descriptions", () => {
  it.each(ON_VAPI)("%s fits the 200-character limit", (id) => {
    const s = SERVICES.find((x) => x.id === id);
    expect(s, id).toBeDefined();
    expect(challengeDescription(s!).length).toBeLessThanOrEqual(CHALLENGE_DESCRIPTION_MAX);
  });

  it("keeps every short text inside the limit", () => {
    const long = Object.entries(CHALLENGE_DESCRIPTIONS).filter(([, t]) => t.length > CHALLENGE_DESCRIPTION_MAX).map(([id]) => id);
    expect(long).toEqual([]);
  });

  it("only names services that exist", () => {
    const ids = new Set(SERVICES.map((s) => s.id));
    expect(Object.keys(CHALLENGE_DESCRIPTIONS).filter((id) => !ids.has(id))).toEqual([]);
  });

  it("keeps the full text for a service without a short one", () => {
    expect(challengeDescription({ id: "no-such", description: "Full." })).toBe("Full.");
    expect(challengeDescription({ id: "constructor", description: "Full." })).toBe("Full.");
  });

  it("the listing fingerprint follows the text the index sees", () => {
    const s = SERVICES.find((x) => x.id === "token-risk")!;
    expect(listingFingerprint({ ...s, description: "changed on the site only" })).toBe(listingFingerprint(s));
  });
});
