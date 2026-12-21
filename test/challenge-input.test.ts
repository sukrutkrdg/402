import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { challengeInputFor, paymentPayloadHint, EIP3009_PAYLOAD_FORMAT } from "@/lib/challenge-input";

/**
 * Reported by Maryan (PaidByBots / Sipiteno) after a paid sample on 2026-12-21:
 * the input names were only in the catalog, llms.txt and the bazaar extension,
 * not in the 402 body a buyer reads, and a hand-built EIP-3009 payload with
 * numeric fields failed CDP verify with an error that did not name the fix.
 * See src/lib/challenge-input.ts.
 */

const SITE = "https://402.com.tr";
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o), "utf8").toString("base64");
const NONCE = "0x" + "ab".repeat(32);
const payload = (auth: Record<string, unknown>) =>
  b64({ x402Version: 2, payload: { signature: "0x00", authorization: { from: "0x1", to: "0x2", ...auth } } });

describe("challengeInputFor", () => {
  const tokenRisk = { id: "token-risk", params: [{ name: "address", label: "Token contract address", required: true }] };
  const batchRisk = {
    id: "batch-risk",
    params: [{ name: "addresses", label: "Token addresses (comma-separated, up to 10)", required: true }],
  };

  it("names each parameter exactly, with required and description", () => {
    const input = challengeInputFor(tokenRisk, SITE, { address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" });
    expect(input.method).toBe("GET");
    expect(input.params).toEqual([
      {
        name: "address",
        required: true,
        description: "Token contract address",
        example: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      },
    ]);
    expect(input.note).toContain("?address=");
  });

  it("builds an example URL that runs as-is", () => {
    const input = challengeInputFor(batchRisk, SITE + "/", { addresses: "0xA,0xB" });
    expect(input.exampleUrl).toBe(`${SITE}/api/x402/batch-risk?addresses=0xA%2C0xB`);
    expect(new URL(input.exampleUrl!).searchParams.get("addresses")).toBe("0xA,0xB");
  });

  it("gives no example URL when a required parameter has no example", () => {
    const input = challengeInputFor(tokenRisk, SITE, undefined);
    expect(input.exampleUrl).toBeUndefined();
    expect(input.params[0]).not.toHaveProperty("example");
  });

  it("optional parameters without examples do not block the example URL", () => {
    const svc = {
      id: "new-tokens",
      params: [
        { name: "since", label: "Cursor", required: false },
        { name: "limit", label: "Limit", required: false },
      ],
    };
    const input = challengeInputFor(svc, SITE, { limit: "5" });
    expect(input.exampleUrl).toBe(`${SITE}/api/x402/new-tokens?limit=5`);
    expect(input.params.map((p) => p.required)).toEqual([false, false]);
    expect(input.note).toMatch(/optional/);
  });

  it("says so when there are no parameters", () => {
    const input = challengeInputFor({ id: "chain-status", params: [] }, SITE);
    expect(input.params).toEqual([]);
    expect(input.exampleUrl).toBe(`${SITE}/api/x402/chain-status`);
    expect(input.note).toMatch(/no parameters/);
  });
});

describe("paymentPayloadHint", () => {
  it("is null for a well-formed payload (string fields, 32-byte hex nonce)", () => {
    expect(
      paymentPayloadHint(payload({ value: "80000", validAfter: "0", validBefore: "1767225600", nonce: NONCE })),
    ).toBeNull();
  });

  it("names numeric validAfter / validBefore / value", () => {
    const hint = paymentPayloadHint(payload({ value: 80000, validAfter: 0, validBefore: 1767225600, nonce: NONCE }));
    expect(hint).not.toBeNull();
    expect(hint).toContain('value is a number, send it as a string ("80000")');
    expect(hint).toContain('validAfter is a number, send it as a string ("0")');
    expect(hint).toContain("validBefore is a number");
    expect(hint).toContain("Nothing was charged");
  });

  it("flags only the field that is wrong", () => {
    const hint = paymentPayloadHint(payload({ value: "80000", validAfter: 0, validBefore: "1767225600", nonce: NONCE }))!;
    expect(hint).toContain("validAfter");
    expect(hint).not.toContain("value is");
    expect(hint).not.toContain("validBefore is");
  });

  it("flags a nonce that is not 32 bytes of hex", () => {
    expect(paymentPayloadHint(payload({ value: "1", validAfter: "0", validBefore: "2", nonce: "0x1234" }))).toContain("nonce");
    expect(paymentPayloadHint(payload({ value: "1", validAfter: "0", validBefore: "2", nonce: 7 }))).toContain("nonce");
  });

  it("does not claim upper-case hex is the cause (unverified)", () => {
    expect(
      paymentPayloadHint(payload({ value: "1", validAfter: "0", validBefore: "2", nonce: "0x" + "AB".repeat(32) })),
    ).toBeNull();
  });

  it("flags non-integer strings", () => {
    expect(paymentPayloadHint(payload({ value: "0.08", validAfter: "0", validBefore: "2", nonce: NONCE }))).toContain(
      "value must be a decimal integer string",
    );
  });

  it("stays out of the way when it cannot tell", () => {
    expect(paymentPayloadHint(null)).toBeNull();
    expect(paymentPayloadHint("")).toBeNull();
    expect(paymentPayloadHint("%%%not-base64-json")).toBeNull();
    expect(paymentPayloadHint(b64({ x402Version: 2, payload: { transaction: "solana-tx" } }))).toBeNull();
    expect(paymentPayloadHint(b64(["array"]))).toBeNull();
  });

  it("documents the format once, for llms.txt and the hint", () => {
    expect(EIP3009_PAYLOAD_FORMAT).toMatch(/STRINGS/);
    expect(EIP3009_PAYLOAD_FORMAT).toMatch(/nonce/);
  });
});

describe("wiring", () => {
  const route = readFileSync("src/app/api/x402/[service]/route.ts", "utf8");
  const llms = readFileSync("src/app/api/llms/route.ts", "utf8");

  it("the unpaid 402 body carries the input block", () => {
    expect(route).toMatch(/body\.input = challengeInputFor\(service, getSiteUrl\(\), exampleInput\)/);
  });

  it("the verify-failure path adds the hint only when the payload has the wrong shape", () => {
    expect(route).toMatch(/const hint = paymentPayloadHint\(rawPayHeader\);\s*if \(!hint\) return res;/);
  });

  it("the input block stays out of the payment requirements (facilitator-verified)", () => {
    const routeConfig = route.slice(route.indexOf("const routeConfig: RouteConfig"), route.indexOf("const server = await getResourceServer()"));
    expect(routeConfig).not.toContain("challengeInputFor");
  });

  it("llms.txt documents inputs and the payload format", () => {
    expect(llms).toContain("EIP3009_PAYLOAD_FORMAT");
    expect(llms).toContain("`input` block");
    expect(llms).toMatch(/\(required\)/);
  });
});
