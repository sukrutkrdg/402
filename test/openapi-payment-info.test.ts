import { describe, expect, it } from "vitest";
import { GET } from "@/app/api/openapi/route";
import { SERVICES } from "@/lib/services";

describe("openapi payment info", () => {
  it("states a price on every paid operation, and the listed price is inside a range", async () => {
    const doc = await GET().json();
    for (const s of SERVICES.filter((x) => !x.hidden)) {
      const op = doc.paths[`/api/x402/${s.id}`].get;
      const listed = Number(s.price.slice(1));
      const { protocols, price } = op["x-payment-info"];
      expect(protocols).toEqual(["x402"]);
      expect(op.responses["402"]).toBeTruthy();
      if (price.mode === "fixed") expect(Number(price.amount), s.id).toBe(listed);
      else {
        expect(Number(price.min), s.id).toBeLessThanOrEqual(listed);
        expect(Number(price.max), s.id).toBeGreaterThanOrEqual(listed);
      }
    }
  });

  it("tells an agent how to start, and names only services we have", async () => {
    const { info } = await GET().json();
    const text = info["x-guidance"] as string;
    expect(text.length).toBeLessThan(600);
    const ids = new Set(SERVICES.map((s) => s.id));
    for (const id of ["token-verdict", "sol-token-verdict", "safe-swap"]) {
      expect(text).toContain(id);
      expect(ids.has(id)).toBe(true);
    }
  });
});
