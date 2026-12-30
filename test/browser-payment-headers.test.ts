import { expect, it } from "vitest";
import config from "../next.config.mjs";

it("lets a browser client read the payment terms and send its signature", async () => {
  const rules = await (config as { headers: () => Promise<{ source: string; headers: { key: string; value: string }[] }[]> }).headers();
  const h = Object.fromEntries(rules.find((r) => r.source.startsWith("/api/x402/"))!.headers.map((x) => [x.key, x.value]));
  expect(h["Access-Control-Allow-Origin"]).toBe("*");
  expect(h["Access-Control-Expose-Headers"]).toContain("PAYMENT-REQUIRED");
  expect(h["Access-Control-Expose-Headers"]).toContain("PAYMENT-RESPONSE");
  for (const name of ["PAYMENT-SIGNATURE", "X-PAYMENT", "X-CREDIT-TOKEN"]) expect(h["Access-Control-Allow-Headers"]).toContain(name);
  expect(h["Access-Control-Allow-Headers"].toLowerCase()).not.toContain("warden");
});
