/**
 * MPP rail: our services, paid in USDC.e on Tempo.
 *
 * MPP clients cannot pay an x402 challenge, so these addresses exist next to
 * /api/x402/* instead of changing it. Same handlers, same prices, same rule that
 * an error or a refusal is never charged. See src/lib/mpp-pay.ts.
 */

import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { challengeInputFor } from "@/lib/challenge-input";
import { getConfig } from "@/lib/config";
import { runCreditHandler } from "@/lib/credit-deadline";
import { exampleInputFor } from "@/lib/discovery-examples";
import { effectivePriceFor, paramsFrom } from "@/lib/effective-price";
import { isRefundable, withBaseReceipt } from "@/lib/envelope";
import { errorStatus, timed } from "@/lib/health";
import { isOwnPayer, recordExternalRevenue } from "@/lib/keepalive-economics";
import { kvDel, kvGet, kvGetResult, kvSet, kvSetNxResult } from "@/lib/kv";
import { MAX_REPLAY_BYTES, replayWindow, requestFingerprint } from "@/lib/paid-replay";
import {
  checkMppPayment,
  hasMppPayment,
  mppChallenge,
  mppNetwork,
  mppRealm,
  paymentProblem,
  settleMppPayment,
  unknownOutcome,
  type CheckedPayment,
} from "@/lib/mpp-pay";
import { mppSecret, soldOverMpp } from "@/lib/mpp-info";
import { refusalView } from "@/lib/preview";
import { priceMills } from "@/lib/price";
import { clientIp, rateLimit, rateLimitKv } from "@/lib/rate-limit";
import { signResponse } from "@/lib/response-signature";
import { getService } from "@/lib/services";
import { recordSettlement } from "@/lib/settlement-log";
import { logUsage, srcHash } from "@/lib/usage";
import { withWhenToUse } from "@/lib/when-to-use";

export const dynamic = "force-dynamic";
/** Check, run the service, then send the transfer and wait for the chain (30 s at most). */
export const maxDuration = 120;
const HANDLER_DEADLINE_MS = 45_000;
/** Kept free at the end of a payment's life, to send it after the service has answered. */
const SETTLE_MARGIN_MS = 4_000;
/** With less time than this a service cannot be expected to answer: ask for a fresh payment. */
const MIN_RUN_MS = 3_000;
/** Longer than any payment stays valid (its challenge lives 5 minutes). */
const LOCK_SECONDS = 900;

type Ctx = { params: Promise<{ service: string }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  return signResponse(req, await handle(req, ctx));
}

/** The same call with the parameters in a JSON body. A parameter in the query string wins. */
export async function POST(req: NextRequest, ctx: Ctx) {
  const { service: id } = await ctx.params;
  const service = getService(id);
  const url = new URL(req.url);
  const text = await req.text().catch(() => "");
  let body: unknown = {};
  let readable = true;
  try {
    if (text.trim()) body = JSON.parse(text);
  } catch {
    readable = false;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) readable = false;
  // Without a payment the answer is the price, whatever the body looks like.
  if (!readable && hasMppPayment(req)) {
    return NextResponse.json({ error: "Body must be a JSON object of parameters (or send them in the query string)", charged: false }, { status: 400 });
  }
  if (readable) {
    for (const p of service?.params ?? []) {
      const v = (body as Record<string, unknown>)[p.name];
      if (!url.searchParams.has(p.name) && (typeof v === "string" || typeof v === "number" || typeof v === "boolean")) {
        url.searchParams.set(p.name, String(v));
      }
    }
  }
  const headers = new Headers(req.headers);
  headers.delete("content-type");
  headers.delete("content-length");
  return GET(new NextRequest(url, { method: "GET", headers }), ctx);
}

async function handle(req: NextRequest, ctx: Ctx): Promise<Response> {
  const { service: id } = await ctx.params;
  const service = soldOverMpp(id) ? getService(id) : undefined;
  if (!service) return NextResponse.json({ error: `Unknown service: ${id}` }, { status: 404 });

  const paid = hasMppPayment(req);
  const rl = paid
    ? await rateLimitKv(`mpp:${clientIp(req)}`, 60, 60)
    : rateLimit(`mpp:bare:${clientIp(req)}`, 600, 60_000);
  if (!rl.ok) {
    const seconds = Math.ceil(rl.retryAfterMs / 1000);
    return NextResponse.json({ error: `Rate limit — retry in ${seconds}s` }, { status: 429, headers: { "retry-after": String(seconds) } });
  }

  const secretKey = mppSecret();
  if (!secretKey || !getConfig().payTo) {
    return NextResponse.json({ error: "Payments over MPP are not enabled" }, { status: 503 });
  }

  // The AI report's coupon price belongs to the x402 rail, which also spends the coupon.
  const price = id === "ai-token-report" ? service.price : await effectivePriceFor(service, req);
  const sale = { secretKey, realm: mppRealm(req), serviceId: id, price, title: service.name };
  const usage = (ok: boolean, challenge = false, payer = "") =>
    logUsage(id, ok, srcHash(clientIp(req)), req.headers.get("user-agent") || "", req.headers.get("referer") || "", false, false, challenge, payer);

  /** The price and how to call, with a fresh challenge in the headers. */
  const askForPayment = async (problem: object = {}): Promise<Response> => {
    const res = await mppChallenge(req, sale);
    const input = challengeInputFor(service, `https://${sale.realm}`, exampleInputFor(service));
    const body = {
      ...((await res.json().catch(() => ({}))) as object),
      ...problem,
      service: id,
      price,
      about: withWhenToUse(service.id, service.description),
      input: JSON.parse(JSON.stringify(input).replaceAll("/api/x402/", "/api/mpp/")),
    };
    const headers = new Headers(res.headers);
    headers.delete("content-length");
    return new Response(JSON.stringify(body), { status: 402, headers });
  };

  let lock: string | null = null;
  const unlock = async () => {
    if (lock) await kvDel(lock).catch(() => {});
    lock = null;
  };
  try {
    if (!paid) {
      const res = await askForPayment();
      await usage(false, true);
      return res;
    }

    let payment: CheckedPayment;
    try {
      payment = await checkMppPayment(req, sale);
    } catch (err) {
      const problem = paymentProblem(err);
      console.warn(`[mpp check-fail] ${id}: ${err instanceof Error ? err.message.slice(0, 300) : err}`);
      if (problem) return await askForPayment(problem);
      return NextResponse.json({ error: "Your payment could not be checked right now, so nothing was sent. Retry shortly with the same payment." }, { status: 503 });
    }

    const mark = createHash("sha256").update(payment.challengeId).digest("hex").slice(0, 32);
    const sentKey = `mpp:sent:${mark}`;
    // A Tempo transfer is signed for about 25 seconds: the service must answer in time to send it.
    let runMs = Math.min(HANDLER_DEADLINE_MS, payment.validUntil - Date.now() - SETTLE_MARGIN_MS);
    if (runMs < MIN_RUN_MS) {
      // Unless it was already sent and only its confirmation was missed.
      if (!(await kvGet(sentKey))) {
        return await askForPayment({ detail: "This payment expires before the service can answer. Nothing was charged. Sign a new one." });
      }
      runMs = HANDLER_DEADLINE_MS;
    }

    // One payment, one run: the service works before the transfer is sent.
    const key = `mpp:auth:${mark}`;
    const claim = await kvSetNxResult(key, LOCK_SECONDS);
    if (claim === "held") {
      return NextResponse.json({ error: "This payment is already being processed or was already used." }, { status: 409 });
    }
    if (claim === "error") {
      return NextResponse.json({ error: "Payments over MPP are temporarily unavailable — not charged. Retry shortly.", charged: false }, { status: 503 });
    }
    lock = key;

    const params = paramsFrom(req, service);
    const fingerprint = requestFingerprint(id, req.url, req.headers.get("authorization") ?? "");
    const previous = await kvGetResult(sentKey);
    if (!previous.ok) throw new Error("KV did not answer");
    const retrying = Boolean(previous.value);
    let kept: { f: string; at: number; data: unknown } | null = null;
    if (previous.value && previous.value !== "1") {
      const parsed = JSON.parse(previous.value) as { f?: string; at?: number; data?: unknown };
      if (typeof parsed.f === "string" && typeof parsed.at === "number") {
        if (parsed.f !== fingerprint) {
          await unlock();
          return NextResponse.json(
            { error: "Retry with the same payment and the same parameters as the earlier call, whose payment outcome is not yet known." },
            { status: 409 },
          );
        }
        const window = replayWindow(id);
        if (window && Date.now() - parsed.at <= window * 1000) kept = { f: parsed.f, at: parsed.at, data: parsed.data };
      }
    }
    const earlierUnknown = () =>
      new Response(JSON.stringify(unknownOutcome(new Error("earlier payment outcome unknown"), payment)), {
        status: 402,
        headers: { "content-type": "application/problem+json", "cache-control": "no-store" },
      });

    const run = kept
      ? ({ ok: true, data: kept.data } as const)
      : await runCreditHandler(
          async () => withBaseReceipt(await timed(id, () => service.handler(params)), id, params),
          async () => {},
          runMs,
        );
    if ((!run.ok || isRefundable(run.data)) && retrying) {
      // An earlier attempt may already have taken the money. Do not tell the buyer it did not.
      await unlock();
      return earlierUnknown();
    }
    if (!run.ok) {
      await unlock();
      if (run.timedOut) {
        return NextResponse.json({ error: `${id} did not finish in time — not charged. Retry shortly.`, charged: false }, { status: 504 });
      }
      const message = run.error instanceof Error ? run.error.message : "Service error";
      const status = errorStatus(message);
      console[status >= 500 ? "error" : "warn"](`[mpp handler-fail] ${id}: ${message}`);
      return NextResponse.json({ error: message.replace(/https?:\/\/\S+/g, "<upstream>"), charged: false }, { status });
    }
    if (isRefundable(run.data)) {
      await unlock();
      return NextResponse.json(
        { service: id, data: refusalView(run.data), charged: false, reason: "A core data feed is unavailable. Your payment was not taken; retry shortly." },
        { status: 502 },
      );
    }

    let settled: { tx: string; header: string };
    try {
      settled = await settleMppPayment(payment, sale);
    } catch (err) {
      console.error(`[mpp settle-fail] ${id}: ${err instanceof Error ? err.message.slice(0, 300) : err}`);
      const unknown = unknownOutcome(err, payment);
      if (unknown) {
        let saved = previous.value || "1";
        if (!kept) {
          try {
            if (replayWindow(id)) {
              const text = JSON.stringify({ f: fingerprint, at: Date.now(), data: run.data });
              if (Buffer.byteLength(text, "utf8") <= MAX_REPLAY_BYTES) saved = text;
            }
          } catch {
            /* keep the marker alone */
          }
        }
        await kvSet(sentKey, saved, LOCK_SECONDS).catch(() => {});
      }
      await unlock();
      if (unknown) {
        return new Response(JSON.stringify(unknown), {
          status: 402,
          headers: { "content-type": "application/problem+json", "cache-control": "no-store" },
        });
      }
      return await askForPayment(paymentProblem(err) ?? {});
    }

    // Paid: the lock stays, and nothing below may cost the buyer the answer.
    lock = null;
    await book(id, service.name, price, payment.payer, settled.tx, usage);
    return NextResponse.json(
      { service: id, data: run.data },
      { headers: { "payment-receipt": settled.header, "cache-control": "private, no-store" } },
    );
  } catch (err) {
    await unlock();
    console.error(`[mpp rail-fail] ${id}: ${err instanceof Error ? err.message : err}`);
    return NextResponse.json({ error: "Payments over MPP are temporarily unavailable" }, { status: 503 });
  }
}

/** Write the settled sale down. Never throws: the customer has paid. */
async function book(
  id: string,
  name: string,
  price: string,
  payer: string,
  tx: string,
  usage: (ok: boolean, challenge?: boolean, payer?: string) => Promise<unknown>,
): Promise<void> {
  try {
    await recordSettlement({ at: new Date().toISOString(), service: id, serviceName: name, price, payer, tx, network: mppNetwork(), rail: "mpp" });
    await usage(true, false, payer ? srcHash(payer) : "");
    if (payer && !isOwnPayer(payer)) await recordExternalRevenue(priceMills(price), id, payer, "tempo");
  } catch {
    /* books only */
  }
}
