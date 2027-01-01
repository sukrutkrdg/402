/**
 * OpenAPI 3.1 spec of the same services paid over MPP. Served as /openapi.json on
 * the MPP host only: registries such as MPPScan read one file per site, and the
 * main file has no room for every service twice.
 */

import { soldOverMpp } from "@/lib/mpp-info";
import { ERROR_CODES } from "@/lib/error-codes";
import { MPP_HOST, mppCurrency } from "@/lib/mpp-pay";
import { openApi200For } from "@/lib/morpho-health-output-contract";
import { paymentPrice, queryParameters } from "@/lib/openapi-operation";
import { SERVICES } from "@/lib/services";

export const dynamic = "force-dynamic";

export function GET() {
  const protocols = [{ mpp: { method: "tempo", intent: "charge", currency: mppCurrency() } }];
  const paths = Object.fromEntries(
    SERVICES.filter((s) => !s.hidden && soldOverMpp(s.id)).map((s) => [
      `/api/mpp/${s.id}`,
      {
        get: {
          tags: [s.category || "Utility"],
          operationId: s.id.replace(/-/g, "_"),
          summary: s.name,
          description: s.tagline || s.description,
          parameters: queryParameters(s),
          responses: { "200": openApi200For(s.id), "402": { description: "Payment Required" } },
          // The coupon price of the AI report belongs to the x402 routes.
          "x-payment-info": {
            price: s.id === "ai-token-report" ? { mode: "fixed", currency: "USD", amount: s.price.replace("$", "") } : paymentPrice(s),
            protocols,
          },
        },
      },
    ]),
  );
  return Response.json(
    {
      openapi: "3.1.0",
      info: {
        title: "402.com.tr",
        version: "1.0.0",
        description:
          "Pay-per-call APIs for agents: token safety checks, guarded swaps, wallet audits, tokenized stocks, web search, business and format checks. Paid over MPP in USDC.e on Tempo. Errors and refusals are not charged.",
        contact: { name: "402.com.tr", url: "https://402.com.tr", email: "contact@402.com.tr" },
        "x-errors": ERROR_CODES,
        "x-guidance":
          "Call any path with GET and its query parameters. The 402 answer carries the price and a worked example; pay it with an MPP client (method tempo, intent charge) and repeat the same request. A service has about 20 seconds to answer, and only a real answer is charged. Before buying a token start with token-verdict (Base) or sol-token-verdict (Solana).",
      },
      servers: [{ url: `https://${MPP_HOST}` }],
      paths,
    },
    { headers: { "cache-control": "public, max-age=300", "access-control-allow-origin": "*" } },
  );
}
