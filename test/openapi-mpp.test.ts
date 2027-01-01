import { describe, expect, it } from "vitest";
import { GET } from "@/app/api/openapi/mpp/route";
import { MPP_HOST } from "@/lib/mpp-pay";
import { SERVICES } from "@/lib/services";
import nextConfig from "../next.config.mjs";

/** The file MPP registries read: every public service, with the price and the way to pay. */
describe("OpenAPI document of the MPP host", () => {
  it("lists every public service except credit packs, and stays under 245,000 bytes", async () => {
    const body = await GET().text();
    expect(Buffer.byteLength(body)).toBeLessThan(245_000);
    const doc = JSON.parse(body);
    expect(doc.servers).toEqual([{ url: `https://${MPP_HOST}` }]);
    const sold = SERVICES.filter((s) => !s.hidden && s.id !== "buy-credits");
    expect(Object.keys(doc.paths)).toEqual(sold.map((s) => `/api/mpp/${s.id}`));
    for (const s of sold) {
      const op = doc.paths[`/api/mpp/${s.id}`].get;
      expect(op.parameters.map((p: { name: string }) => p.name), s.id).toEqual(s.params.map((p) => p.name));
      expect(op.responses["402"], s.id).toBeDefined();
      const info = op["x-payment-info"];
      expect(info.protocols, s.id).toEqual([{ mpp: { method: "tempo", intent: "charge", currency: "0x20C000000000000000000000b9537d11c60E8b50" } }]);
      if (info.price.mode === "fixed") expect(`$${info.price.amount}`, s.id).toBe(s.price);
    }
  });

  it("is served on that host only", async () => {
    const rewrites = (await nextConfig.rewrites!()) as Array<{ source: string; destination: string; has?: Array<{ value?: string }> }>;
    const openapi = rewrites.filter((r) => r.source === "/openapi.json");
    expect(openapi.map((r) => [r.has?.[0].value, r.destination])).toEqual([
      [MPP_HOST, "/api/openapi/mpp"],
      [undefined, "/api/openapi"],
    ]);
    for (const r of await nextConfig.redirects!()) expect(r.has).toEqual([{ type: "host", value: MPP_HOST }]);
  });
});
