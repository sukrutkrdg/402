/** What both OpenAPI documents say about a paid service: its price and its parameters. */

import type { ServiceDef } from "./services";

/** Services whose price depends on the request; the bounds follow effectivePriceFor. */
const PRICE_RANGE: Record<string, [string, string]> = {
  "buy-credits": ["0.25", "250"],
  "url-to-json": ["0.01", "0.06"],
  "exa-contents": ["0.002", "0.008"],
  "exa-search": ["0.01", "0.03"],
  "ai-translate": ["0.03", "0.08"],
  "ai-token-report": ["0.05", "0.12"],
};

export function paymentPrice(s: { id: string; price: string }) {
  const range = PRICE_RANGE[s.id];
  return range
    ? { mode: "dynamic", currency: "USD", min: range[0], max: range[1] }
    : { mode: "fixed", currency: "USD", amount: s.price.replace("$", "") };
}

export function queryParameters(s: Pick<ServiceDef, "params">) {
  return s.params.map((p) => ({
    name: p.name,
    in: "query",
    ...(p.required ? { required: true } : {}),
    description: p.label,
    schema: { type: "string" },
  }));
}
