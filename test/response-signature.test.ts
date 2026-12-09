import { describe, it, expect, vi, afterEach } from "vitest";
import crypto from "node:crypto";

// A throwaway Ed25519 seed + its known public key (derived once).
const SEED = "b85f2c28aa69ffc9aa652156a3bcc797ad26bb5a5d4a8b4d4249075ac01b18cb";
const PUB = "JdpVAKabNDuF7LIaj84FptP5yN2zSTovpPe0jPfK5fU=";

const req = new Request("https://402.com.tr/api/x402/token-verdict?address=0xabc");
const jsonRes = (obj: unknown, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("response-signature (seller-origin)", () => {
  it("signs a 200 JSON response; the signature verifies over the exact bytes and pins the body hash", async () => {
    vi.stubEnv("RESPONSE_SIGNING_KEY", SEED);
    const { signResponse } = await import("@/lib/response-signature");

    const signed = await signResponse(req, jsonRes({ verdict: "SAFE" }));
    const body = await signed.clone().text();

    expect(JSON.parse(body).verdict).toBe("SAFE"); // body unchanged
    expect(signed.headers.get("x-sig-pubkey")).toBe(PUB);

    const bodyHash = crypto.createHash("sha256").update(body).digest("hex");
    expect(signed.headers.get("x-sig-body-sha256")).toBe(bodyHash);

    const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(PUB, "base64")]);
    const key = crypto.createPublicKey({ key: spki, format: "der", type: "spki" });
    const msg = Buffer.from(signed.headers.get("x-sig-msg")!, "base64");
    expect(crypto.verify(null, msg, key, Buffer.from(signed.headers.get("x-sig")!, "base64"))).toBe(true);
    expect(msg.toString("utf8")).toContain(`sha256:${bodyHash}`); // signed msg binds the body
  });

  it("leaves the response unchanged when no signing key is set", async () => {
    vi.stubEnv("RESPONSE_SIGNING_KEY", "");
    const { signResponse } = await import("@/lib/response-signature");
    const signed = await signResponse(req, jsonRes({ ok: true }));
    expect(signed.headers.get("x-sig")).toBeNull();
  });

  it("does not sign non-200 responses (e.g. a 402 challenge)", async () => {
    vi.stubEnv("RESPONSE_SIGNING_KEY", SEED);
    const { signResponse } = await import("@/lib/response-signature");
    const signed = await signResponse(req, jsonRes({ error: "Payment required" }, 402));
    expect(signed.headers.get("x-sig")).toBeNull();
  });
});
