/**
 * OKX.AI rail: a few of our services, paid in USD₮0 on X Layer.
 *
 * OKX.AI only lists endpoints that charge on X Layer, so these addresses exist
 * next to /api/x402/* instead of changing it. Same handlers, same prices, same
 * rule that an error or a refusal is never charged. See src/lib/okx-pay.ts.
 */

import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { withX402, type RouteConfig } from "@x402/next";
import { decodePaymentResponseHeader } from "@x402/core/http";
import { withPaymentTerms } from "@/lib/challenge-terms";
import { challengeInputFor } from "@/lib/challenge-input";
import { getConfig, getSiteUrl } from "@/lib/config";
import { runCreditHandler } from "@/lib/credit-deadline";
import { exampleInputFor } from "@/lib/discovery-examples";
import { paramsFrom } from "@/lib/effective-price";
import { isRefundable, withBaseReceipt } from "@/lib/envelope";
import { errorStatus, timed } from "@/lib/health";
import { isOwnPayer, recordExternalRevenue } from "@/lib/keepalive-economics";
import { kvDel, kvSetNxResult } from "@/lib/kv";
import { getOkxServer, OKX_SERVICES, okxKeys, XLAYER, xlayerPrice } from "@/lib/okx-pay";
import { paymentReplayId, rawPaymentHeader } from "@/lib/payer";
import { refusalView } from "@/lib/preview";
import { priceMills } from "@/lib/price";
import { clientIp, rateLimit, rateLimitKv } from "@/lib/rate-limit";
import { signResponse } from "@/lib/response-signature";
import { getService } from "@/lib/services";
import { recordSettlement } from "@/lib/settlement-log";
import { logUsage, srcHash } from "@/lib/usage";

export const dynamic = "force-dynamic";
/** Verify, run (HANDLER_DEADLINE_MS), then settle and wait for the chain: OKX allows 180 s. */
export const maxDuration = 120;
const HANDLER_DEADLINE_MS = 45_000;

type Ctx = { params: Promise<{ service: string }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  return signResponse(req, await handle(req, ctx));
}

async function handle(req: NextRequest, ctx: Ctx): Promise<Response> {
  const { service: id } = await ctx.params;
  const service = OKX_SERVICES.has(id) ? getService(id) : undefined;
  if (!service) return NextResponse.json({ error: `Unknown service: ${id}` }, { status: 404 });

  const rawPayment = rawPaymentHeader(req.headers);
  const rl = rawPayment
    ? await rateLimitKv(`okx:${clientIp(req)}`, 60, 60)
    : rateLimit(`okx:bare:${clientIp(req)}`, 600, 60_000);
  if (!rl.ok) {
    const seconds = Math.ceil(rl.retryAfterMs / 1000);
    return NextResponse.json({ error: `Rate limit — retry in ${seconds}s` }, { status: 429, headers: { "retry-after": String(seconds) } });
  }

  const keys = okxKeys();
  const payTo = getConfig().payTo;
  if (!keys || !payTo) {
    return NextResponse.json({ error: "Payments on X Layer are not enabled" }, { status: 503 });
  }

  const usage = (paid: boolean, challenge = false, payer = "") =>
    logUsage(id, paid, srcHash(clientIp(req)), req.headers.get("user-agent") || "", req.headers.get("referer") || "", false, false, challenge, payer);

  // Runs once OKX has verified the payment. It settles only for a status below 400.
  const handler = async (request: NextRequest): Promise<NextResponse> => {
    const params = paramsFrom(request, service);
    const run = await runCreditHandler(
      async () => withBaseReceipt(await timed(id, () => service.handler(params)), id, params),
      async () => {},
      HANDLER_DEADLINE_MS,
    );
    if (!run.ok) {
      if (run.timedOut) {
        return NextResponse.json({ error: `${id} did not finish in time — not charged. Retry shortly.`, charged: false }, { status: 504 });
      }
      const message = run.error instanceof Error ? run.error.message : "Service error";
      const status = errorStatus(message);
      console[status >= 500 ? "error" : "warn"](`[okx handler-fail] ${id}: ${message}`);
      return NextResponse.json({ error: message.replace(/https?:\/\/\S+/g, "<upstream>"), charged: false }, { status });
    }
    if (isRefundable(run.data)) {
      return NextResponse.json(
        { service: id, data: refusalView(run.data), charged: false, reason: "A core data feed is unavailable. Your payment was not settled; retry shortly." },
        { status: 502 },
      );
    }
    return NextResponse.json({ service: id, data: run.data });
  };

  let replayKey: string | null = null;
  try {
    const routeConfig: RouteConfig = {
      accepts: [{ scheme: "exact", price: xlayerPrice(service.price), network: XLAYER, payTo }],
      resource: `${getSiteUrl()}/api/okx/${id}`,
      description: service.description,
      mimeType: "application/json",
    };
    // `false`: getOkxServer already did the handshake (see x402-server.ts).
    const guarded = withX402(handler, routeConfig, await getOkxServer(keys), undefined, undefined, false);

    // One signed payment, one run: the handler works before settlement.
    if (rawPayment) {
      const what = paymentReplayId(req.headers) ?? `raw:${rawPayment}`;
      const key = `okx:auth:${createHash("sha256").update(what).digest("hex").slice(0, 32)}`;
      const lock = await kvSetNxResult(key, 900);
      if (lock === "held") {
        return NextResponse.json({ error: "This payment is already being processed or was already used." }, { status: 409 });
      }
      if (lock === "acquired") replayKey = key;
    }

    const res = await guarded(req);

    if (rawPayment && res.status < 400) {
      await book(res, id, service.name, service.price, usage);
      return res;
    }
    if (replayKey) await kvDel(replayKey).catch(() => {});
    if (res.status !== 402) return res;
    if (rawPayment) {
      // Paid but refused: the reason is OKX's, keep it as it is and leave a trace.
      console.error(`[okx verify-fail] ${id}: ${(res.headers.get("payment-response") || (await res.clone().text())).slice(0, 500)}`);
      return res;
    }
    await usage(false, true);
    // The helper describes our main address; this rail has its own, and takes GET only.
    const input = challengeInputFor(service, getSiteUrl(), exampleInputFor(service));
    return withTerms(res, JSON.parse(JSON.stringify(input).replaceAll("/api/x402/", "/api/okx/").replace(" POST with the same names in a JSON body also works.", "")));
  } catch (err) {
    if (replayKey) await kvDel(replayKey).catch(() => {});
    console.error(`[okx rail-fail] ${id}: ${err instanceof Error ? err.message : err}`);
    return NextResponse.json({ error: "X Layer payments are temporarily unavailable" }, { status: 503 });
  }
}

/** The payment terms in the body too, plus what to send. The header stays as it was. */
async function withTerms(res: Response, input: unknown): Promise<Response> {
  try {
    const body = withPaymentTerms((await res.clone().json()) as Record<string, unknown>, res.headers);
    if (body.input === undefined) body.input = input;
    const headers = new Headers(res.headers);
    headers.delete("content-length");
    return NextResponse.json(body, { status: 402, headers });
  } catch {
    return res;
  }
}

/** Write the settled sale down. The customer has paid: nothing here may cost them the answer. */
async function book(
  res: Response,
  id: string,
  name: string,
  price: string,
  usage: (paid: boolean, challenge?: boolean, payer?: string) => Promise<unknown>,
): Promise<void> {
  try {
    const header = res.headers.get("payment-response") || res.headers.get("x-payment-response");
    if (!header) return;
    const s = decodePaymentResponseHeader(header);
    if (!s.success) return;
    const payer = String(s.payer || "").toLowerCase();
    if (s.transaction) {
      await recordSettlement({
        at: new Date().toISOString(),
        service: id,
        serviceName: name,
        price,
        payer,
        tx: s.transaction,
        network: XLAYER,
        rail: "x402",
      });
    }
    await usage(true, false, payer ? srcHash(payer) : "");
    if (payer && !isOwnPayer(payer)) await recordExternalRevenue(priceMills(price), id, payer, "xlayer");
  } catch {
    /* books only */
  }
}
