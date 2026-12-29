import { describe, it, expect, vi, afterEach } from "vitest";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";

// Made fresh on every run. Never paste a real key here: this repository is public.
const pair = crypto.generateKeyPairSync("ed25519");
const SEED = pair.privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32).toString("hex");
const PUB = pair.publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");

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

  it("never signs with a revoked key, and publishes the revocation", async () => {
    vi.stubEnv("RESPONSE_SIGNING_KEY", SEED);
    const lib = await import("@/lib/response-signature");
    lib.REVOKED_KEYS.push({ keyId: "test", publicKey: PUB, exposedSince: "", reason: "" });
    expect((await lib.signResponse(req, jsonRes({ ok: true }))).headers.get("x-sig")).toBeNull();
    expect(lib.signingKeyInfo()).toMatchObject({ enabled: false, revokedKeys: [{ keyId: "402cmtr-ed25519-1" }, { keyId: "test" }] });
  });

  it("no private key is written into the repository", () => {
    // git grep exits 1 when nothing matches, which is the wanted result.
    const key = "(SEED|KEY|SECRET|PRIV)[A-Za-z_]*[\"']?[[:space:]]*[=:][[:space:]]*[\"'`]?(0x)?[0-9a-f]{64}";
    const r = spawnSync("git", ["grep", "-liE", key, "--", "src", "test", "scripts", "docs", ".env.example"], { encoding: "utf8" });
    expect([r.stdout, r.status]).toEqual(["", 1]);
  });
});
