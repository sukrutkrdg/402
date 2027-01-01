import { afterAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  const env = {
    GEOAPIFY_API_KEY: "k-test",
    ENABLE_NEAR_CREDITS: "true",
    PAY_TO_ADDRESS: "0x973a31858f4d2125f48c880542da11a2796f12d6",
    S3_ENDPOINT: "https://storage.example.com",
    S3_BUCKET: "test",
    S3_ACCESS_KEY_ID: "test",
    S3_SECRET_ACCESS_KEY: "test",
  };
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
});

import { GET } from "@/app/api/openapi/route";
import { SERVICES } from "@/lib/services";

afterAll(() => vi.unstubAllEnvs());

describe("OpenAPI document size", () => {
  it("stays below the 256 KB point where some directories stop reading", async () => {
    const body = await GET().text();
    const bytes = Buffer.byteLength(body);
    if (process.env.OPENAPI_OUT) (await import("node:fs")).writeFileSync(process.env.OPENAPI_OUT, body);
    expect(bytes, `OpenAPI document is ${bytes} bytes`).toBeLessThan(245_000);
  }, 60_000);

  it("keeps every public service with its inputs and price inline", async () => {
    const body = await GET().text();
    expect(body).not.toContain('"$ref"');
    const doc = JSON.parse(body);
    expect(doc["x-x402"].network).toBe("eip155:8453");
    for (const path of ["/api/x402/geocode", "/api/x402/file-publish", "/api/credits/near/quote"]) {
      expect(doc.paths[path], path).toBeDefined();
    }
    for (const s of SERVICES.filter((x) => !x.hidden)) {
      const op = doc.paths[`/api/x402/${s.id}`].get;
      expect(
        op.parameters.map((p: { name: string; required?: boolean }) => [p.name, p.required ?? false]),
        s.id,
      ).toEqual(s.params.map((p) => [p.name, Boolean(p.required)]));
      expect(op["x-payment-info"].protocols, s.id).toEqual(["x402"]);
      expect(op["x-x402"].price, s.id).toBe(s.price);
    }
  });
});
