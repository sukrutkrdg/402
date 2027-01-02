/**
 * SELLER — the paid marketplace endpoints.
 *
 * A single dynamic route serves every service in the catalog. For each request
 * we look up the service, build its x402 RouteConfig (price + Builder Code app
 * code `a`), and wrap the real handler with `withX402`. `withX402` only settles
 * the payment *after* the handler returns a < 400 response, so buyers never pay
 * for an error.
 */

import { mppOn, soldOverMpp } from "@/lib/mpp-info";
import { timed, errorStatus } from "@/lib/health";
import { timingSafeEqual, createHash } from "node:crypto";
import { NextRequest, NextResponse, after } from "next/server";
import { chainForService, isVerdictService, recordVerdict, verdictFromBody } from "@/lib/verdict-ledger";
import { withX402, type RouteConfig } from "@x402/next";
import { decodePaymentResponseHeader } from "@x402/core/http";
import { recordSettlement } from "@/lib/settlement-log";
import { signResponse } from "@/lib/response-signature";
import { BUILDER_CODE, declareBuilderCodeExtension } from "@x402/extensions/builder-code";
import { declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { getResourceServer, facilitatorSupportsSolana } from "@/lib/x402-server";
import { getService } from "@/lib/services";
import { NETWORK, ALL_NETWORKS, getConfig, getSiteUrl, SOLANA_NETWORK, getSolanaPayTo } from "@/lib/config";
import { eurcAmount, eurcEnabled, eurUsdRate } from "@/lib/eurc-payment";
import { isPolicySwapService, POLICY_REFUSED_SWAPS, POLICY_SAFE_SWAP_PATHS } from "@/lib/swap-services";
import { consumeFree } from "@/lib/free-tier";
import { refusalView, toTeaser } from "@/lib/preview";
import { clientIp, rateLimit, rateLimitKv } from "@/lib/rate-limit";
import { logUsage, srcHash } from "@/lib/usage";
import { kvGet, kvSet, kvDel, kvIncrBy, kvSetNx, kvSetNxResult, kvEval, kvConfigured } from "@/lib/kv";
import { tierPrice, linkCreditOwner, isCreditTokenShape, creditHandle, bookCreditSale, voidCredits, parseTier, InvalidTierError, CREDIT_TIERS } from "@/lib/credits";
import { recordCreditPurchaseMeta } from "@/lib/credit-refund";
import { chargeCreditToken, childRefusalMessage, childSwapPolicy, applySwapPolicy, type SwapPolicy, type FleetSpend } from "@/lib/fleet";

/**
 * Calls a minute a single prepaid token may make. Ten a second — comfortably
 * above the 200/minute the credits rail advertises, and still a ceiling, so a
 * runaway client burns its own balance rather than our upstream quotas.
 */
const PREPAID_PER_MINUTE = 600;
import { sinceLastCheck } from "@/lib/since-last";
import { riskSignal, isRefundable, withBaseReceipt } from "@/lib/envelope";
import { withRelated } from "@/lib/related";
import { saveSample, loadSample } from "@/lib/sample-cache";
import { exampleInputFor, staticOutputExample } from "@/lib/discovery-examples";
import { discoveryOutputFor } from "@/lib/morpho-health-output-contract";
import { priceMills } from "@/lib/price";
import { runCreditHandler, CREDIT_HANDLER_DEADLINE_MS, X402_HANDLER_DEADLINE_MS } from "@/lib/credit-deadline";
import { claimCoupon, paramsFrom, effectivePriceFor, COUPON_PRICE } from "@/lib/effective-price";
import { recordExternalRevenue, isOwnPayer } from "@/lib/keepalive-economics";
import { withPaymentTerms } from "@/lib/challenge-terms";
import { challengeInputFor, paymentPayloadHint } from "@/lib/challenge-input";
import { payerFromHeaders, networkFromHeaders, paymentReplayId, rawPaymentHeader } from "@/lib/payer";
import { keepPaidAnswer, replayPaidAnswer, requestFingerprint, REPLAY_SECONDS } from "@/lib/paid-replay";
import { claimLocally, goOnWithoutKv, lockReachedKv, refuseAfterOutage, releaseLocally } from "@/lib/local-payment-lock";
import { closePurchase, holdUnconfirmed, purchaseFromHeaders } from "@/lib/unconfirmed-purchase";
import { getBuyerAddress } from "@/lib/x402-client";
import { indexFreshKey, INDEX_FRESH_SECONDS, indexSeededKey, INDEX_SEEDED_SECONDS } from "@/lib/index-freshness";
import { listingFingerprint, listingFpKey, LISTING_FP_SECONDS } from "@/lib/listing-fingerprint";
import { challengeDescription } from "@/lib/challenge-descriptions";
import { tagsFor } from "@/lib/tags";
import { returningCallerNote } from "@/lib/repeat-caller";
import { loadPreview, savePreview } from "@/lib/preview-cache";
import { spendCapHint } from "@/lib/spend-cap";

/**
 * What a fleet child is told about its own limits on every response. The hourly
 * fields appear only when its owner set an hourly cap. `refundedMills` is taken
 * back off both counters when the call was refunded.
 */
function fleetView(f: FleetSpend, refundedMills: number) {
  const usd3 = (m: number) => +(m / 1000).toFixed(3);
  return {
    spentTodayUsd: usd3(f.spentTodayMills - refundedMills),
    dailyCapUsd: usd3(f.capMills),
    ...(f.hourlyCapMills > 0 ? { spentThisHourUsd: usd3(f.spentThisHourMills - refundedMills), hourlyCapUsd: usd3(f.hourlyCapMills) } : {}),
  };
}

/** Static input→output pairs served inside the 402 challenge for the
 * text-transform AI services (the biggest probe magnets). Never computed —
 * an unpaid handler run would be a cost-drain vector. */
const CHALLENGE_EXAMPLES: Record<string, Record<string, unknown>> = {
  "ai-extract": {
    request: "?text=Invoice %2318 from Acme Corp, due 2026-08-01, total $420.50, contact billing@acme.io&fields=invoice_no,company,due_date,total,email",
    response: { invoice_no: "18", company: "Acme Corp", due_date: "2026-08-01", total: "$420.50", email: "billing@acme.io" },
    tip: "Add list=true to extract EVERY repeated record (rows, line items, listings) as an array. Batch 10 documents in one call: ai-extract-batch.",
  },
  "ai-translate": {
    request: "?text=Der Vertrag endet am 1. August und verlängert sich automatisch.&to=English",
    response: { to: "English", translation: "The contract ends on August 1 and renews automatically." },
    tip: "Any source language, any target (to=Spanish, to=Japanese…). Up to 6K characters; the response is the bare translation — safe to pipe into the next step.",
  },
  "ai-summarize": {
    request: "?text=<a 16K-char article, transcript or email thread>",
    response: { bullets: ["Q2 revenue grew 18% to $4.2M, driven by the enterprise tier", "Two security incidents were disclosed; both patched within 24h", "Guidance for Q3 raised to $4.6-4.8M"] },
    tip: "3-5 fact-dense bullets from up to 16K characters — the digest step for agents that read more than their context carries.",
  },
};

export const dynamic = "force-dynamic";
// AI services aggregate several upstreams + an LLM call, and x402 settlement adds a few
// seconds — well over the serverless default. Give the handler room so paid AI
// reports (e.g. the mini-app) don't time out AFTER the buyer has paid.
export const maxDuration = 60;

// paramsFrom and effectivePriceFor live in src/lib/effective-price.ts so the
// workflow quote reads the very same price rules this route charges by.


/**
 * Post-payment funnel bookkeeping, shared by the x402 and credit pay paths so
 * both kinds of payer get the same product: paying the entry check mints a 1h
 * coupon for the AI report on the same token; a paid re-check attaches the
 * since-last diff; redeeming the AI report consumes the coupon. Best-effort —
 * never blocks or breaks a paid response.
 */
async function attachRetention(serviceId: string, data: unknown, src: string): Promise<void> {
  try {
    const d = data as Record<string, unknown> | null;
    const addr = String(d?.address ?? "").toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(addr)) return;
    if (serviceId === "token-risk" || serviceId === "rug-score") {
      await kvSet(`coupon:${src}:${addr}`, "1", 3600);
      // One place knows the score/level field aliases across services.
      const sig = riskSignal(d);
      if (sig.score !== null && d) {
        // Keyed per service: token-risk and rug-score scores are different
        // methodologies — diffing one against the other fabricates movement.
        const sl = await sinceLastCheck(src, `${serviceId}:${addr}`, sig.score, sig.level ?? "");
        if (sl) d.sinceLastCheck = sl;
      }
    } else if (serviceId === "ai-token-report") {
      await kvDel(`coupon:${src}:${addr}`);
    }
  } catch {
    /* retention bookkeeping is best-effort */
  }
}

/**
 * Strip the generated `routeTemplate` from the payment-required header.
 *
 * `withX402` hardcodes a `"*"` route pattern, and the bazaar extension turns a
 * wildcard segment into `:var1`. Every one of our services therefore declared
 * `routeTemplate: ":var1"`, which cannot match a concrete resource URL — so the
 * Bazaar's `matches_resource` check fails and the resource is not indexed. It is
 * a known upstream bug (x402-foundation/x402#3019), and we are the largest
 * single contributor to it in the public index: 103 of the 248 malformed records
 * are ours.
 *
 * Removing the field is the right repair rather than substituting a real
 * template. With no `routeTemplate` the indexer falls back to the request's own
 * pathname, which is exactly the per-service URL we want indexed. Declaring
 * `/api/x402/:service` instead would be worse than the bug: it is a single
 * template, so every catalogue service would collapse into one canonical resource.
 *
 * Only the header carries it — the 402 body does not — and nothing is signed
 * over it, so rewriting is safe for verification and settlement.
 */
function fixRouteTemplate(headers: Headers): void {
  for (const name of ["payment-required", "x-payment-required"]) {
    const raw = headers.get(name);
    if (!raw) continue;
    try {
      const decl = JSON.parse(Buffer.from(raw, "base64").toString("utf8")) as {
        extensions?: Record<string, { routeTemplate?: unknown }>;
      };
      const bazaar = decl.extensions?.bazaar;
      if (!bazaar || typeof bazaar.routeTemplate !== "string") continue;
      if (!/^:var\d+$|(^|\/):var\d+(\/|$)/.test(bazaar.routeTemplate)) continue; // a real template — leave it
      delete bazaar.routeTemplate;
      headers.set(name, Buffer.from(JSON.stringify(decl), "utf8").toString("base64"));
    } catch {
      /* an unreadable header is the library's to own — never break the challenge */
    }
  }
}

/** Constant-time secret compare (avoids leaking length/match via timing). */
function secretMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Map a handler error to an honest HTTP response: 400 for bad/missing input or
 * no data for this input, 502 for upstream unavailability, 500 otherwise.
 * Used on every serve path — a data error must never surface as a blanket 503.
 */
function handlerErrorResponse(err: unknown, serviceId = "?"): NextResponse {
  const message = err instanceof Error ? err.message : "Service error";
  const status = errorStatus(message);
  // Say it out loud, at the level it deserves.
  //
  // The response is the only record a failing service leaves and it does not
  // survive the trip: Cloudflare replaces the body of any 5xx with its own error
  // page, so the operator sees "502 Bad gateway" and the reason we assembled
  // reaches nobody. Two endpoints sat broken behind exactly that on 2026-09-04
  // and the runtime log held the request and nothing about why it failed.
  //
  // But logging all of it as `error` was its own mistake, made the same day: a
  // 400 is the CALLER's input, not our fault, and `lp-lock` answering "no LP data
  // for this token" to a probing bot twenty times a minute painted the Vercel
  // dashboard red with correct behaviour. The level now follows the status, so
  // `--level error` means something is wrong with US and stays worth reading.
  const line = `[x402 handler-fail] ${serviceId}: ${message}`;
  const stack = err instanceof Error ? err.stack?.slice(0, 800) : "";
  if (status >= 500) console.error(line, stack);
  else console.warn(line);
  // Upstream errors can quote a provider URL with its API key in the path
  // (viem only strips basic-auth). Keep that in the log, not in the response.
  const safe = message.replace(/https?:\/\/\S+/g, "<upstream>");
  return NextResponse.json({ error: safe }, { status });
}

// Public entry point: run the route, then seller-origin-sign the response (adds
// provenance headers over the exact body bytes; a no-op unless RESPONSE_SIGNING_KEY
// is set, and never throws — see src/lib/response-signature.ts). POST folds into
// this GET, so both paths are signed from one place.
export async function GET(req: NextRequest, ctx: { params: Promise<{ service: string }> }) {
  return signResponse(req, await handleGet(req, ctx));
}

async function handleGet(req: NextRequest, ctx: { params: Promise<{ service: string }> }) {
  const { service: serviceId } = await ctx.params;
  const service = getService(serviceId);
  if (!service) {
    return NextResponse.json({ error: `Unknown service: ${serviceId}` }, { status: 404 });
  }

  if (service.id === "buy-credits" && !parseTier(paramsFrom(req, service).tier)) {
    return NextResponse.json({ error: new InvalidTierError().message, service: service.id }, { status: 400 });
  }

  /**
   * Meter a prepaid caller by their token, not by their address.
   *
   * The per-IP cap blunts DoS: an unpaid call can fan out to RPC/GoPlus/
   * DexScreener before payment is validated, so an anonymous caller has to be
   * bounded before it reaches any of that.
   *
   * A prepaid caller is not in that position. The debit below is atomic and
   * happens BEFORE the handler, so a token with no balance gets a 402 and
   * touches no upstream at all — the balance is already the limit, and it is a
   * limit we were paid for. A $20 pack buys at most 2,400 one-cent calls in its
   * entire 180-day life, whoever sends them and from wherever.
   *
   * Metering them by IP instead broke the one thing this rail was sold on. The
   * listing says it is built for agents firing many checks a minute, and the
   * module header sizes that at 200 a minute; the cap was 60, applied before
   * the credit path, so the customer who prepaid hit the same wall as an
   * anonymous scraper. Found on 2026-09-14 while spending a real $1 pack — the
   * test itself was rate-limited off the service it had paid for.
   *
   * Keyed by a hash of the token so one pack cannot be split across machines to
   * multiply the ceiling, and so nothing spendable lands in a rate-limit key. A
   * malformed token falls through to the IP path, which is where anything
   * unpaid belongs.
   */
  // A bare challenge costs nothing upstream, but a 429 on it costs us the
  // listing: CDP Bazaar health-probes and re-crawls every route, and needs 99%
  // availability (99.5% for priority). 60/min/IP let one crawler pass over the
  // 285 routes get 429 on most of them (measured 2026-12-25). 600 still bounds
  // a single IP hammering one instance.
  const BARE_CHALLENGES_PER_MINUTE = 600;
  const presented = req.headers.get("x-credit-token") || "";
  // buy-credits never takes the credit path, so a token header there must not
  // buy the prepaid ceiling (or dodge the unknown-token counter): it stays per IP.
  const prepaid = isCreditTokenShape(presented) && service.id !== "buy-credits";
  // Rotating made-up tokens would give each request its own prepaid ceiling.
  // An IP that keeps presenting unknown tokens is refused here, before any KV.
  const blockedUntil = badTokenBlock.get(clientIp(req)) ?? 0;
  if (prepaid && blockedUntil > Date.now()) {
    return NextResponse.json(
      { error: "Too many unknown credit tokens — retry later" },
      { status: 429, headers: { "retry-after": String(Math.ceil((blockedUntil - Date.now()) / 1000)) } },
    );
  }
  // A bare request — no payment, no credit token, no free/preview ask, not
  // first-party — only ever gets the 402 challenge: no handler, no upstream.
  // Crawlers and indexers send ~1 of these a second across 250 services, and
  // metering them in KV spent the whole free Upstash quota (500K commands) in
  // days, which then failed the PAID paths closed. They get the per-instance
  // limiter instead; everything that can run a handler keeps the global one.
  const bareChallenge =
    !presented &&
    !req.headers.get("x-payment") &&
    !req.headers.get("payment-signature") &&
    !req.headers.get("x-warden-internal") &&
    new URL(req.url).searchParams.get("free") !== "1" &&
    req.headers.get("x-402-free") !== "1";
  const rl = prepaid
    ? await rateLimitKv(`x402:ck:${creditHandle(presented)}`, PREPAID_PER_MINUTE, 60)
    : bareChallenge
      ? rateLimit(`x402:bare:${clientIp(req)}`, BARE_CHALLENGES_PER_MINUTE, 60_000)
      : await rateLimitKv(`x402:${clientIp(req)}`, 60, 60);
  if (!rl.ok) {
    return NextResponse.json(
      { error: `Rate limit — retry in ${Math.ceil(rl.retryAfterMs / 1000)}s` },
      { status: 429, headers: { "retry-after": String(Math.ceil(rl.retryAfterMs / 1000)) } },
    );
  }

  const cfg = getConfig();

  // Internal-auth bypass: trusted first-party services (Warden / warden402.xyz)
  // send `X-Warden-Internal: <secret>` to call paid endpoints WITHOUT settling
  // x402 — so our own products don't bill themselves. Only active when
  // WARDEN_INTERNAL_SECRET is configured; compared in constant time. Still
  // counts toward usage logs (as internal) and is rate-limited above.
  // buy-credits is excluded: the bypass exists so first-party products skip
  // BILLING, not so a leaked/first-party secret can MINT spendable credit
  // balances without any settlement.
  const internalHeader = req.headers.get("x-warden-internal");
  if (cfg.internalSecret && internalHeader && secretMatches(internalHeader, cfg.internalSecret) && service.id !== "buy-credits") {
    try {
      const data = await timed(service.id, () => service.handler(paramsFrom(req, service)));
      const ip = clientIp(req);
      await logUsage(service.id, false, srcHash(ip), req.headers.get("user-agent") || "warden-internal", req.headers.get("referer") || "", true);
      return NextResponse.json(
        { service: service.id, builderCode: cfg.appBuilderCode, data, internal: true },
        { headers: { "x-warden-internal": "ok" } },
      );
    } catch (err) {
      return handlerErrorResponse(err, service.id);
    }
  }

  // Prepaid-credit path (P3): a caller who bought a credit pack presents its
  // bearer token as `x-credit-token` and draws the service price down from their
  // balance — no per-call x402 settlement. Revenue was collected up front when the
  // pack was bought; this only debits it. buy-credits itself is excluded (you can't
  // mint credits from credits — that needs a real settlement).
  const creditToken = req.headers.get("x-credit-token") || "";
  if (creditToken && service.id !== "buy-credits") {
    // A fleet child with a bound swap policy trades only through safe-swap, with
    // its owner's rules merged in (stricter side wins). Checked before the debit,
    // so a refused call is never charged. Fails closed if the policy cannot be read.
    let boundPolicy: SwapPolicy | null = null;
    // Every safe-swap, the table-built EVM chains included (swap-services.ts): one missing
    // from the list would run without the owner's rules.
    const isSwapService = isPolicySwapService(service.id, service.id === "pre-trade-bundle" && Boolean(paramsFrom(req, service).taker));
    if (isSwapService) {
      try {
        boundPolicy = await childSwapPolicy(creditToken);
      } catch {
        return NextResponse.json(
          { error: "Fleet swap policy could not be verified — retry shortly (not charged).", reason: "swap_policy_unavailable", service: service.id, charged: false },
          { status: 503 },
        );
      }
      if (boundPolicy && POLICY_REFUSED_SWAPS.has(service.id)) {
        return NextResponse.json(
          {
            error: `This fleet token has a swap policy set by its owner: swap through one of ${POLICY_SAFE_SWAP_PATHS()}, which enforce it.`,
            reason: "swap_policy",
            service: service.id,
            charged: false,
            swapPolicy: boundPolicy,
          },
          { status: 403 },
        );
      }
    }
    // Credit payers get the same funnel prices as x402 payers: an unexpired
    // coupon (earned by paying the entry check on this token) discounts the AI
    // report here exactly as it discounts the x402 challenge.
    // Metered in mills (tenths of a cent) so a $0.002 call costs $0.002, not the 1¢ floor.
    let price = await effectivePriceFor(service, req);
    // The discount belongs to one call: claim it now, or pay full price.
    const coupon = service.id === "ai-token-report" && price === COUPON_PRICE ? await claimCoupon(req, service) : null;
    if (coupon && !coupon.claimed) price = service.price;
    const mills = priceMills(price);
    // Debit FIRST (one atomic script, fail-closed): this both charges and reserves
    // in one step, so two concurrent calls can't each pass a cheap pre-check and
    // get a free call on the race. A fleet child token is charged to its parent's
    // balance, with the child's status, allowlist, per-call max and daily cap
    // enforced inside the same script — see chargeCreditToken in lib/fleet.
    const debit = await chargeCreditToken(creditToken, service.id, mills);
    if (!debit.ok && debit.reason === "bad_token") {
      // Unknown token: counted per IP, so rotating tokens meets the same wall as no token.
      const ip = clientIp(req);
      const bad = await rateLimitKv(`x402:badck:${ip}`, BAD_TOKENS_PER_MINUTE, 60);
      if (!bad.ok) {
        badTokenBlock.set(ip, Date.now() + bad.retryAfterMs);
        if (badTokenBlock.size > 5000) badTokenBlock.clear();
      }
    }
    if (!debit.ok) {
      if (coupon?.claimed) await kvSet(coupon.key, "1", 3600).catch(() => {}); // nothing was bought
      // This is a price wall too — log it as a challenge so the funnel counts
      // credit-exhausted callers, not just x402 walk-aways.
      await logUsage(service.id, false, srcHash(clientIp(req)), req.headers.get("user-agent") || "", req.headers.get("referer") || "", false, false, true);
      if ("capMills" in debit) {
        // A fleet child refused by its owner's policy. Never charged, and never told
        // to "buy more": the limit is the point, and a 402 would invite an agent to
        // route around it by paying another way.
        const m = childRefusalMessage(debit.reason, debit.spentTodayMills, debit.capMills, debit);
        return NextResponse.json(
          {
            error: m.error,
            reason: debit.reason,
            service: service.id,
            priceUsd: +(mills / 1000).toFixed(3),
            charged: false,
            fleet: fleetView(debit, 0),
          },
          { status: m.status },
        );
      }
      return NextResponse.json(
        {
          error: debit.reason === "insufficient" ? "Insufficient credits" : "Invalid or unusable credit token",
          service: service.id,
          priceUsd: +(mills / 1000).toFixed(3),
          balanceUsd: +((debit.balanceMills ?? 0) / 1000).toFixed(3),
          topUp: "Buy more at /api/x402/buy-credits (tier=0.25|1|5|20|50|100|250; bigger packs +10%→+50% bonus), or omit x-credit-token to pay per-call via x402.",
        },
        { status: 402 },
      );
    }
    // Charged but never delivered → give it back (to the parent, for a child).
    // The deadline sits below maxDuration so a handler that hangs fails here,
    // with the refund, instead of being killed by the platform after the debit.
    const outcome = await runCreditHandler(
      async () => {
        const p = boundPolicy ? { ...applySwapPolicy(paramsFrom(req, service), boundPolicy), policyBoundBy: "fleet" } : paramsFrom(req, service);
        return withBaseReceipt(await timed(service.id, () => service.handler(p)), service.id, p);
      },
      () => debit.refund(),
    );
    if (!outcome.ok) {
      if (coupon?.claimed) await kvSet(coupon.key, "1", 3600).catch(() => {}); // and the discount with it
      if (outcome.timedOut) {
        console.error(`[x402 handler-timeout] ${service.id}: credit call exceeded ${CREDIT_HANDLER_DEADLINE_MS / 1000}s, refunded`);
        return NextResponse.json(
          {
            error: `${service.id} did not finish within ${CREDIT_HANDLER_DEADLINE_MS / 1000}s — not charged (credits refunded). Retry shortly.`,
            reason: "timeout",
            service: service.id,
            charged: false,
          },
          { status: 504 },
        );
      }
      return handlerErrorResponse(outcome.error, service.id);
    }
    const data: unknown = outcome.data;
    if (!isRefundable(data)) await saveSample(service.id, data);
    const ip = clientIp(req);
    await attachRetention(service.id, data, srcHash(ip));
    await logUsage(service.id, true, srcHash(ip), req.headers.get("user-agent") || "", req.headers.get("referer") || "", false, false, false, srcHash(`credit:${creditToken}`));
    // Refund rule (decision receipt): a refusal — a low-confidence non-decision
    // because our core data feed was unavailable — is delivered but NOT billed.
    // Give the debit back and tell the caller via `x-refunded`.
    const refunded = isRefundable(data);
    if (refunded) await debit.refund();
    else trackVerdict(service.id, { data }, req);
    if (refunded && coupon?.claimed) await kvSet(coupon.key, "1", 3600).catch(() => {});
    const remainingMills = refunded ? debit.remainingMills + mills : debit.remainingMills;
    return NextResponse.json(
      withRelated({
        service: service.id,
        builderCode: cfg.appBuilderCode,
        data: refunded ? refusalView(data) : data,
        paidVia: refunded ? "credits-refunded" : "credits",
        // What we actually took, not what the price string says. They differ for
        // sub-cent services, and the buyer should see that rather than discover it.
        chargedUsd: refunded ? 0 : +(mills / 1000).toFixed(3),
        creditBalanceUsd: +(remainingMills / 1000).toFixed(3),
        // A child sees what it may still spend (the lower of the parent's balance
        // and today's cap headroom), never the parent's whole balance.
        ...(debit.fleet
          ? { fleet: fleetView(debit.fleet, refunded ? mills : 0) }
          : {}),
        ...(refunded ? { refunded: true, refundReason: "Refusal (core data feed unavailable) — not billed per this check's refundRule." } : {}),
      }, service.id),
      { headers: { "x-credit-balance": String(Math.floor(remainingMills / 10)), "x-paid-via": "credits", ...(refunded ? { "x-refunded": "true" } : {}) } },
    );
  }

  // Free tier: one free trial call/day per IP, then a preview. This is the agent
  // trial funnel — but it now has to be ASKED for (`?free=1`, or the
  // `x-402-free: 1` header).
  //
  // Why opt-in, when it used to be automatic: an unpaid GET that answers 200
  // never shows the caller a payment challenge, and the discovery indexer reads
  // the challenge to learn what an endpoint sells. Every one of our free-eligible
  // endpoints was therefore invisible in the catalogue — 35 of them, some paid
  // dozens of times over months — while every paid-only endpoint was listed
  // within a second of its first settlement. Proven twice: flipping `gas-oracle`
  // and `ens-resolve` to paid-only put both in the index on the next payment,
  // after months of nothing. A trial nobody can discover is worth less than the
  // listing it was costing us, so the default answer to a bare request is now
  // the 402 — which is also what every x402 client already expects.
  const hasPayment = Boolean(req.headers.get("x-payment") || req.headers.get("payment-signature"));
  const forcePay = req.headers.get("x-x402-force") === "1";
  const freeAsked =
    new URL(req.url).searchParams.get("free") === "1" || req.headers.get("x-402-free") === "1";
  // AI services have real upstream cost (the LLM) — never give them away on the
  // free tier (the in-memory counter resets per serverless instance, so free
  // AI calls could run up the owner's bill). Cheap RPC services stay free-eligible.
  const freeEligible = service.category !== "AI" && !service.noFreeTier;
  if (!hasPayment && !forcePay && freeEligible && freeAsked) {
    const ip = clientIp(req);
    // Keyed per IP AND service: every published surface (MCP readme/registry,
    // server card, catalog) promises "one free call per day per service" — one
    // shared daily call across 60+ tools broke that promise 65 times over.
    const free = await consumeFree(`free:${ip}:${service.id}`);
    if (free.allowed) {
      try {
        const data = await timed(service.id, () => service.handler(paramsFrom(req, service)));
        await saveSample(service.id, data);
        await logUsage(service.id, false, srcHash(ip), req.headers.get("user-agent") || "", req.headers.get("referer") || "");
        return NextResponse.json(
          { service: service.id, builderCode: cfg.appBuilderCode, data, freeTier: true, freeRemaining: free.remaining },
          { headers: { "x-free-tier": "true", "x-free-remaining": String(free.remaining) } },
        );
      } catch (err) {
        return handlerErrorResponse(err, service.id);
      }
    } else if (free.degraded) {
      // We could not count the free call, which means nothing below can be
      // metered either: the preview cache lives in the same KV, and the preview
      // limiter degrades to a per-instance counter that a cold start resets. The
      // preview path runs the FULL handler, so serving it here would answer an
      // outage by giving the upstream cost away without limit. Fall through to
      // the paid path instead — the caller gets a normal 402 and can still buy.
    } else {
      // Daily free full report already used → return a PREVIEW (headline scalars +
      // "N signals found") instead of a hard 402 wall. The teaser creates the
      // pull; the full detail is what a paid call unlocks.
      const params = paramsFrom(req, service);
      // The highest-intent unpaid caller (used their free check, came back) sees
      // this — so carry the same upsell the paid response would. For a token
      // check, the natural next step is the AI report on this exact token.
      const previewAddr = String(params.address ?? "").toLowerCase();
      const previewUpgrade =
        (service.id === "token-risk" || service.id === "rug-score") && /^0x[0-9a-f]{40}$/.test(previewAddr)
          ? {
              service: "ai-token-report",
              price: "$0.12",
              why: "AI-written buy/avoid verdict on this token — pay this check first and the full report is $0.05 (not $0.12) on this token for the next hour.",
              url: `${getSiteUrl()}/api/x402/ai-token-report?address=${previewAddr}`,
            }
          : null;
      const previewBody = (data: Record<string, unknown>) =>
        NextResponse.json(
          {
            service: service.id,
            builderCode: cfg.appBuilderCode,
            data,
            preview: true,
            unlock: `Free daily check used — this is a preview. Pay ${service.price} for the full report (the verdict, all signals, details & recommendation).`,
            ...(previewUpgrade ? { upgrade: previewUpgrade } : {}),
          },
          { headers: { "x-preview": "true" } },
        );

      // Serve a cached teaser for this exact input WITHOUT running the handler —
      // the preview path runs the full handler (real upstream cost, zero
      // revenue), so a repeat preview must not re-hit upstreams.
      const cached = await loadPreview(service.id, params);
      if (cached) {
        await logUsage(service.id, false, srcHash(ip), req.headers.get("user-agent") || "", req.headers.get("referer") || "", false, true);
        return previewBody(toTeaser(cached, service.id));
      }

      // Cache miss → we must run the handler. Tight per-IP limit here (well below
      // the outer 60/min) so this cost path can't be scraped across many inputs.
      const pl = await rateLimitKv(`preview:${ip}`, 12, 60);
      if (!pl.ok) {
        return NextResponse.json(
          { service: service.id, error: "Free preview limit reached — pay for the full report or retry later.", price: service.price, retryAfterMs: pl.retryAfterMs },
          { status: 429, headers: { "retry-after": String(Math.ceil(pl.retryAfterMs / 1000)) } },
        );
      }
      try {
        const full = await timed(service.id, () => service.handler(params));
        await saveSample(service.id, full);
        const preview = toTeaser(full, service.id);
        await savePreview(service.id, params, preview);
        await logUsage(service.id, false, srcHash(ip), req.headers.get("user-agent") || "", req.headers.get("referer") || "", false, true);
        return previewBody(preview);
      } catch (err) {
        return handlerErrorResponse(err, service.id);
      }
    }
  }

  // The business logic that runs once payment is verified. Handler errors are
  // mapped to an honest 400/502/500 HERE (a >=400 response means withX402 does
  // NOT settle — the buyer is never charged for an error). Without this, any
  // data error (e.g. a token with no DEX pairs) escaped to the outer catch and
  // surfaced as a misleading blanket 503 "payment failed".
  // Set by the handler when buy-credits mints a balance; settled or voided after withX402 answers.
  // The coupon this call claimed, given back if the payment does not settle.
  const couponHeld: { key: string | null } = { key: null };
  const mint: {
    pending: {
      token: string;
      payer: string | null | undefined;
      tier: string;
      settledPayer?: string;
      network?: string;
      tx?: string;
    } | null;
  } = { pending: null };
  // The price this request's payment requirement was built with — the amount the
  // facilitator verified and will settle. Set once below, before withX402 runs
  // the handler, so the handler never re-derives it from KV.
  const charged: { price: string | null } = { price: null };
  const handler = async (request: NextRequest) => {
    // The price the payment was verified against, NOT a fresh KV read. Re-reading
    // let concurrent coupon-priced calls slip through: the first claimed the
    // coupon, the rest re-read "no coupon", took the full-price branch, ran the
    // report and settled at $0.05 while the books recorded full price.
    const settledPrice = charged.price ?? (await effectivePriceFor(service, request));
    // A payment signed at the coupon price is only good while the coupon is
    // unused: concurrent copies find it gone and are refused before settlement.
    if (service.id === "ai-token-report" && settledPrice === COUPON_PRICE) {
      const coupon = await claimCoupon(request, service);
      if (coupon.claimed) couponHeld.key = coupon.key;
      else {
        return NextResponse.json(
          { error: "This discount was already used by another call — not charged. Request again for the current price.", service: service.id },
          { status: 409 },
        );
      }
    }
    const p = paramsFrom(request, service);
    // Nothing to refund on this rail: an error status is never settled.
    const run = await runCreditHandler(
      async () => withBaseReceipt(await timed(service.id, () => service.handler(p)), service.id, p),
      async () => {},
      X402_HANDLER_DEADLINE_MS,
    );
    if (!run.ok) {
      if (run.timedOut) {
        console.error(`[x402 handler-timeout] ${service.id}: x402 call exceeded ${X402_HANDLER_DEADLINE_MS / 1000}s, not settled`);
        return NextResponse.json(
          {
            error: `${service.id} did not finish within ${X402_HANDLER_DEADLINE_MS / 1000}s — not charged (your payment was not settled). Retry shortly.`,
            reason: "timeout",
            service: service.id,
            charged: false,
          },
          { status: 504 },
        );
      }
      return handlerErrorResponse(run.error, service.id);
    }
    const data: unknown = run.data;
    // Refund rule, x402 side. The credit rail hands the debit back when the
    // answer is a refusal; this rail had no debit to hand back and billed for it
    // anyway, so the same outage cost an x402 buyer money and a credit buyer
    // nothing. Settlement has not happened yet at this point — `withX402` settles
    // on the response, and only for a status below 400 — so the way to not bill a
    // refusal here is to refuse the status as well. The buyer still receives the
    // body and its receipt, which is what says WHICH input could not be read.
    //
    // Nothing below this line may run for it: a refusal is not a sale. It must
    // not become the sample in the shop window, must not mark the discovery index
    // fresh (only a settlement does that, and there is none), and must not count
    // as a paid call in the funnel.
    if (isRefundable(data)) {
      await logUsage(service.id, false, srcHash(clientIp(request)), request.headers.get("user-agent") || "", request.headers.get("referer") || "");
      return NextResponse.json(
        withRelated(
          {
            service: service.id,
            builderCode: cfg.appBuilderCode,
            data: refusalView(data),
            paidVia: "not-settled",
            chargedUsd: 0,
            refunded: true,
            refundReason:
              "Refusal (core data feed unavailable) — not billed per this check's refundRule. Your payment was NOT settled, so there is nothing to refund; retry when the feed is back.",
          },
          service.id,
        ),
        { status: 502, headers: { "x-refunded": "true", "x-paid-via": "not-settled" } },
      );
    }
    await saveSample(service.id, data);
    // A settled call is what keeps this resource inside the discovery index's
    // rolling window, so a real customer payment does the job the index-refresh
    // cron would otherwise pay for. Marking it here is what makes that cron's
    // bill fall as demand rises instead of staying flat.
    await kvSet(indexFreshKey(service.id), "1", INDEX_FRESH_SECONDS);
    // Dated too, so when the cron has a backlog it can spend its budget on
    // whatever is closest to eviction. Without this a customer purchase would
    // clear the freshness flag but leave the service looking equally urgent to
    // one that has not settled in a month.
    await kvSet(indexSeededKey(service.id), String(Date.now()), INDEX_SEEDED_SECONDS);
    // And what the index now shows of it, so the keepalive knows this one is current.
    await kvSet(listingFpKey(service.id), listingFingerprint(service), LISTING_FP_SECONDS);
    // Lowercase before hashing: the payers dashboard hashes the lowercased
    // address from CDP SQL — a checksummed hash here would never match it.
    const payer = payerFromHeaders(request.headers);
    await logUsage(service.id, true, srcHash(clientIp(request)), request.headers.get("user-agent") || "", request.headers.get("referer") || "", false, false, false, payer ? srcHash(payer) : "");
    /**
     * Book this as outside demand, unless it was us.
     *
     * The ledger used to derive external revenue by subtracting our cumulative
     * keepalive from a ~11-hour block scan — two different periods, so the
     * answer was noise. On 2026-09-22 it read $0 external over 5.1 days, three
     * days after a wallet paid $0.70 in one afternoon.
     *
     * Counting it here fixes that: this path knows who signed, so "not us" is a
     * fact rather than a residue, and both sides of the ledger start at the
     * same moment. A payer we could not read is NOT counted — an unknown payer
     * might be our own buyer, and inventing demand is the one direction this
     * whole ledger exists to avoid.
     */
    // Wrapped, because this runs AFTER settlement. The customer has already
    // paid by the time we get here, so nothing in the bookkeeping is allowed to
    // cost them the response — and `getBuyerAddress` throws on a malformed key
    // rather than returning undefined, which would have turned a bad env var
    // into a paid-but-undelivered call.
    try {
      const ourBuyer = getBuyerAddress()?.toLowerCase();
      const mills = priceMills(settledPrice);
      const net = networkFromHeaders(request.headers);
      if (net === "solana") {
        // A Solana payer signs with a base58 key the EVM `payerFromHeaders`
        // cannot read, so `payer` is "" here and the EVM branch below would
        // drop the sale. But a Solana settlement is external by construction —
        // our own keepalive buyer only ever pays on Base — so book it directly.
        // Without this, Solana purchases are invisible to the dashboard + feed.
        // (The chain tag also drives the "◎ Solana" badge on the live feed.)
        await recordExternalRevenue(mills, service.id, undefined, "solana");
      } else if (payer && payer.toLowerCase() !== ourBuyer && !isOwnPayer(payer)) {
        await recordExternalRevenue(mills, service.id, payer, "base");
      }
    } catch {
      /* the answer is the point; the ledger is an optimisation */
    }
    // buy-credits: the balance was minted above, but the payment has NOT settled
    // yet — withX402 settles on this response. Booking the sale and linking the
    // token to the paying wallet therefore wait for the settlement outcome (see
    // settleCreditPurchase below the withX402 call); here we only remember what
    // was minted.
    if (service.id === "buy-credits") {
      const minted = (data as { creditToken?: unknown })?.creditToken;
      if (typeof minted === "string") mint.pending = { token: minted, payer, tier: paramsFrom(request, service).tier || "" };
      // Tell the buyer whether recovery is actually armed for them. Silence here
      // is what made a broken index look like a working feature: the promise
      // "you can recover this with your wallet" is only true if we managed to
      // read the payer, and only the buyer can act on it being false.
      if (data && typeof data === "object") {
        (data as Record<string, unknown>).recovery = payer
          ? {
              armed: true,
              wallet: payer,
              how: "Lost the token? POST /api/credits/recover with a signature from this wallet, or use the form at /credits.",
            }
          : {
              armed: false,
              reason:
                "The paying wallet could not be read from this request, so this balance is NOT recoverable. Save the token now — it cannot be reissued.",
            };
      }
    }
    // A wallet that keeps coming back is the closest thing we have to a
    // customer we can talk to, and the response body is the only channel that
    // reaches whoever runs it. Once, after several paid calls, and only with
    // things that cost them less per unit.
    if (payer && data && typeof data === "object") {
      const back = await returningCallerNote(service.id, srcHash(payer), getSiteUrl());
      if (back) (data as Record<string, unknown>).returningCaller = back;
    }
    await attachRetention(service.id, data, srcHash(clientIp(request)));
    return NextResponse.json(
      withRelated(
        {
          service: service.id,
          builderCode: cfg.appBuilderCode,
          data,
        },
        service.id,
      ),
    );
  };

  const inputSchema =
    service.params.length > 0
      ? {
          type: "object",
          properties: Object.fromEntries(
            service.params.map((p) => [p.name, { type: "string", description: p.label }]),
          ),
          required: service.params.filter((p) => p.required).map((p) => p.name),
        }
      : undefined;

  // Rich discovery metadata feeds CDP Bazaar's hybrid (text + semantic) ranking:
  // a concrete example input and a real example output ("metadata quality") lift
  // us in search results and help the facilitator index the endpoint at all.
  // - input: a call an agent can actually run (see discovery-examples)
  // - output.example: the last real response preview from KV, and when there is
  //   none — which is the case for every endpoint too quiet to have served one
  //   recently, i.e. exactly those needing a shop window — a real response
  //   captured into source instead of nothing at all.
  const exampleInput = exampleInputFor(service);
  const outputExample = (await loadSample(service.id)) ?? staticOutputExample(service.id);
  const discoveryOutput = discoveryOutputFor(service.id, outputExample);

  // Tier packs, mode pricing and coupon discounts all live in one place now, so
  // the challenge and the credit debit cannot disagree. See effectivePriceFor.
  const effectivePrice = await effectivePriceFor(service, req);
  charged.price = effectivePrice;

  // Advertise a Solana accepts entry ONLY when the live facilitator supported-map
  // confirms (exact, SOLANA_NETWORK). False unless the flag is on AND CDP lists it,
  // so a wrong string / unsupported facilitator can never throw Base's 402.
  const solanaOk = await facilitatorSupportsSolana();
  const eurcPrice = eurcEnabled() ? eurcAmount(effectivePrice as string | number, await eurUsdRate()) : null;

  const routeConfig: RouteConfig = {
    // One entry per network we accept. x402 v2 lets the payer choose, so an
    // agent funded on Polygon can buy without us moving off Base — Base stays
    // first because it is what every existing client already signs for.
    accepts: [
      ...ALL_NETWORKS.map((network) => ({
        scheme: "exact" as const,
        price: effectivePrice,
        network,
        payTo: cfg.payTo,
      })),
      // Solana (SVM) — additive; advertised ONLY when the live facilitator
      // supported-map confirms (exact, SOLANA_NETWORK). A Solana-native agent can
      // then pay USDC on Solana (base58 payTo) instead of bridging to Base. If not
      // confirmed, this is [] and the Base accepts above are byte-for-byte unchanged.
      ...(solanaOk
        ? [{ scheme: "exact" as const, price: effectivePrice, network: SOLANA_NETWORK, payTo: getSolanaPayTo() }]
        : []),
      // EURC on Base — prototype, OFF unless ACCEPT_EURC=1 (see eurc-payment.ts). Last, so a client
      // that takes the first entry still pays USDC.
      ...(eurcPrice ? [{ scheme: "exact" as const, price: eurcPrice, network: NETWORK, payTo: cfg.payTo }] : []),
    ],
    // Canonical resource URL: keeps discovery/Bazaar indexing on the real domain
    // even when the route is reached via the vercel.app host (Cloudflare bypass).
    resource: `${(process.env.NEXT_PUBLIC_SITE_URL || "https://402.com.tr").replace(/\/$/, "")}/api/x402/${service.id}`,
    description: challengeDescription(service),
    mimeType: "application/json",
    serviceName: service.name,
    tags: tagsFor(service),
    // PNG (the Bazaar catalogue ignores SVG): shown by Coinbase Wallet MCP, AgentCore and agentic.market.
    iconUrl: `${(process.env.NEXT_PUBLIC_SITE_URL || "https://402.com.tr").replace(/\/$/, "")}/icon`,
    extensions: {
      // Builder Code → lands in settlement calldata as `a`.
      [BUILDER_CODE]: declareBuilderCodeExtension(cfg.appBuilderCode),
      // Discovery → auto-indexed in the x402 Bazaar after settlement.
      ...declareDiscoveryExtension({
        ...(inputSchema ? { inputSchema } : {}),
        ...(exampleInput ? { input: exampleInput } : {}),
        ...(discoveryOutput ? { output: discoveryOutput } : {}),
      }),
    },
  };

  try {
    const server = await getResourceServer();
    // `false` = do not re-handshake the facilitator. getResourceServer() has
    // already done it once for this instance; letting the wrapper do it per
    // request clears the shared supported-kinds map mid-flight and 503s any
    // concurrent call. See src/lib/x402-server.ts.
    const guarded = withX402(handler, routeConfig, server, undefined, undefined, false);
    // One signed authorization, one execution. The handler runs BEFORE settlement,
    // so the same payment sent N times in parallel would otherwise run the handler
    // (and any upstream LLM/RPC spend or mint) N times while only one settles.
    // Held for the duration of the call and kept only if the payment settled, so
    // an honest retry after a failure still works.
    // buy-credits fails closed on KV error (cannot mint without durable storage);
    // other services never block a paying customer on a transient KV outage: they
    // fall back to a lock in this instance's memory (src/lib/local-payment-lock.ts).
    // Keyed on what the payment IS (payer + nonce, or the Solana transaction),
    // not on the header's bytes: a re-serialised copy or the other header name
    // is the same payment. An undecodable header keeps the raw-bytes key.
    const rawPayHeader = rawPaymentHeader(req.headers);
    const replayId = paymentReplayId(req.headers) ?? (rawPayHeader ? `raw:${rawPayHeader}` : "");
    const candidateReplayKey =
      hasPayment && replayId
        ? `x402:auth:${createHash("sha256").update(replayId).digest("hex").slice(0, 32)}`
        : null;
    const replayPrint = candidateReplayKey ? requestFingerprint(service.id, req.url, rawPayHeader) : "";
    let replayKey: string | null = null;
    // Claimed before KV is asked, so a copy that meets the outage finds this call.
    const localOwner = candidateReplayKey ? claimLocally(candidateReplayKey, REPLAY_SECONDS) : false;
    // A copy refused after KV came back left this call's lock there: it is ours to release or to fill.
    const adoptKvLock = () => {
      if (localOwner && candidateReplayKey && lockReachedKv(candidateReplayKey)) replayKey = candidateReplayKey;
    };
    const releaseLocal = () => {
      adoptKvLock();
      if (localOwner && candidateReplayKey) releaseLocally(candidateReplayKey);
    };
    if (candidateReplayKey) {
      const lock = await kvSetNxResult(candidateReplayKey, REPLAY_SECONDS);
      const refused =
        lock === "held" ||
        (lock === "acquired"
          ? !localOwner && refuseAfterOutage(candidateReplayKey)
          : service.id !== "buy-credits" && !(localOwner && goOnWithoutKv(candidateReplayKey)));
      if (lock === "acquired" && !refused) {
        replayKey = candidateReplayKey;
      } else if (refused) {
        releaseLocal(); // only if it is ours: another call has the say
        // Paid, settled, and the answer never arrived: give it again, uncharged.
        const again = await replayPaidAnswer(candidateReplayKey, service.id, replayPrint);
        if (again) return again;
        return NextResponse.json({ error: "This payment is already being processed or was already used." }, { status: 409 });
      } else if (service.id === "buy-credits") {
        releaseLocal();
        return NextResponse.json({ error: "Payment storage temporarily unavailable — retry shortly (not charged)." }, { status: 503 });
      }
    }
    let res: Response;
    try {
      res = await guarded(req);
    } catch (err) {
      const heldOnThrow = mint.pending ? await holdFailedPurchase(req, mint.pending) : null;
      if (mint.pending) await voidCredits(mint.pending.token).catch(() => {});
      if (couponHeld.key) await kvSet(couponHeld.key, "1", 3600).catch(() => {});
      if (!heldOnThrow) releaseLocal();
      if (replayKey && !heldOnThrow) await kvDel(replayKey).catch(() => {});
      throw err;
    }
    // "Settlement failed" can mean the facilitator's answer was lost after the USDC moved. Write the
    // purchase down before its balance is deleted; /api/cron/unconfirmed-credits asks the chain. The
    // replay lock then stays, so the same authorization cannot be delivered here and granted there.
    const heldPurchase = mint.pending && res.status >= 400 ? await holdFailedPurchase(req, mint.pending) : null;
    if (heldPurchase) res = await withUnconfirmedNote(res);
    if (mint.pending && res.status < 400) {
      const id = purchaseFromHeaders(req.headers, mint.pending.tier, mint.pending.payer || "")?.id;
      if (id) await closePurchase(id).catch(() => false);
    }
    if (res.status >= 400 && !heldPurchase) releaseLocal();
    if (replayKey && res.status >= 400 && !heldPurchase) await kvDel(replayKey).catch(() => {});
    // Who bought what: the settlement header names the tx and the payer; we add the service.
    if (hasPayment && res.status < 400) {
      const settleHeader = res.headers.get("payment-response") || res.headers.get("x-payment-response");
      if (settleHeader) {
        try {
          const s = decodePaymentResponseHeader(settleHeader);
          if (s.success && s.transaction) {
            adoptKvLock();
            // First, so nothing in the bookkeeping below can cost a buyer their retry.
            if (replayKey) await keepPaidAnswer(replayKey, service.id, replayPrint, res, settleHeader);
            await recordSettlement({
              at: new Date().toISOString(),
              service: service.id,
              serviceName: service.name,
              price: charged.price ?? service.price,
              payer: String(s.payer || ""),
              tx: s.transaction,
              network: String(s.network || ""),
              rail: "x402",
            });
            if (mint.pending) {
              mint.pending.settledPayer = String(s.payer || "") || mint.pending.payer || undefined;
              mint.pending.network = String(s.network || "") || undefined;
              mint.pending.tx = s.transaction;
            }
            // Track record: what did we say about this token, and what was it worth?
            // Our own test and keepalive calls are not a customer's verdict.
            if (res.status === 200 && isVerdictService(service.id) && !isOwnPayer(String(s.payer || ""))) {
              trackVerdict(service.id, await res.clone().json().catch(() => null), req);
            }
          }
        } catch {
          /* an undecodable header costs a stats row, never the response */
        }
      }
    }
    if (mint.pending) await settleCreditPurchase(mint.pending, res.status < 400);
    if (couponHeld.key && res.status >= 400) await kvSet(couponHeld.key, "1", 3600).catch(() => {});
    // Telemetry: a 402 means the caller was shown the price and (usually) walked
    // away — log it so we can measure challenge→paid conversion per service.
    if (res.status === 402) {
      await logUsage(service.id, false, srcHash(clientIp(req)), req.headers.get("user-agent") || "", req.headers.get("referer") || "", false, false, true);
      // A 402 on a request that DID carry a payment is a verify/settle FAILURE, not
      // a plain challenge — surface the facilitator's real error instead of masking
      // it with the credit-path upsell, which would mislead a caller who just paid.
      if (hasPayment) {
        const raw = await res.clone().text();
        console.error(`[x402 verify-fail] ${service.id}: ${raw.slice(0, 500)}`);
        // A hand-built payload with numeric authorization fields fails here with
        // a schema error that names a JSON path, not the fix. Say the fix — but
        // only when the payload really has that shape; any other failure keeps
        // the facilitator's own words untouched. See src/lib/challenge-input.ts.
        const hint = paymentPayloadHint(rawPayHeader);
        if (!hint) return res;
        try {
          const parsed: unknown = raw.trim() ? JSON.parse(raw) : {};
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return res;
          const failBody = parsed as Record<string, unknown>;
          if (failBody.hint === undefined) failBody.hint = hint;
          const failHeaders = new Headers(res.headers);
          failHeaders.delete("content-length");
          failHeaders.set("content-type", "application/json");
          return NextResponse.json(failBody, { status: res.status, headers: failHeaders });
        } catch {
          return res; // never trade the facilitator's answer for ours
        }
      }
      // Make the challenge sell, not just charge: show a preview of a real recent
      // response (cached at serve time — never computed here, an unpaid handler
      // run would be a cost-drain vector) plus the no-wallet payment path. Extra
      // top-level fields are spec-safe; x402 clients only read `accepts`.
      try {
        const body = (await res.clone().json()) as Record<string, unknown>;
        // The terms belong in the body too — see src/lib/challenge-terms.ts for
        // why, and for why it is not the demand fix it looks like.
        withPaymentTerms(body, res.headers);
        // What to send, in plain sight. The names were only inside the bazaar
        // extension, the catalog and llms.txt — see src/lib/challenge-input.ts.
        if (body.input === undefined) body.input = challengeInputFor(service, getSiteUrl(), exampleInput);
        const sample = (await loadSample(service.id)) ?? staticOutputExample(service.id);
        if (sample) {
          body.sample = {
            note: "Preview of a real response — a paid call returns the full report (all signals, details & recommendation).",
            data: sample,
          };
        }
        if (freeEligible) {
          body.freeCall =
            "This service gives 1 free call/day per IP — retry with `?free=1` (or the header `x-402-free: 1`) and no payment header. After that the same flag returns a preview.";
        }
        // The text-in AI services get 1000+ price-probes each — show the probing
        // agent a concrete input→output pair (static, zero AI cost) so it can
        // see the exact value before paying. The generic `sample` above only
        // shows an output; for text-transform tools the PAIR is what sells.
        const example = CHALLENGE_EXAMPLES[service.id];
        if (example) body.example = example;
        // A pack above $1 is refused by the buyer's own client, silently as far as we can see.
        const capHint = spendCapHint(Number(String(effectivePrice).replace("$", "")));
        if (capHint) body.spendLimit = capHint;
        body.prepaidCredits =
          "One x402 settlement on /api/x402/buy-credits?tier=0.25|1|5|20|50|100|250 (bigger packs carry a bigger bonus, +10%→+50%) mints a bearer credit token; send it as the x-credit-token header and later calls debit the balance — no wallet or signature per call after that first purchase.";
        // Machine-readable on-ramps (x402 clients read `accepts` and stop; this
        // gives an AGENT a structured, cheaper path it can act on programmatically
        // instead of the prose above). Starter credit is first: one $0.25
        // settlement converts a wallet-less caller into a retained customer with a
        // stored balance — the lowest-friction way in.
        const origin = getSiteUrl();
        // Offer the smallest credit pack that pays for this call at the price
        // this challenge quotes. A coupon pays for one call only, so a pack is
        // counted at the full price.
        const couponed = service.id === "ai-token-report" && effectivePrice === COUPON_PRICE;
        const callMills = priceMills(couponed ? service.price : effectivePrice);
        const tiers = Object.entries(CREDIT_TIERS).sort((a, b) => a[1].usd - b[1].usd);
        const [creditTier, creditPack] =
          (service.id !== "buy-credits" && callMills > 0
            ? tiers.find(([, pack]) => pack.credits * 10 >= callMills)
            : undefined) ?? ["0.25", CREDIT_TIERS["0.25"]];
        const creditCalls = callMills > 0 ? Math.floor((creditPack.credits * 10) / callMills) : 0;
        const creditGives =
          service.id === "buy-credits" || callMills <= 0
            ? "Prepaid credits for paid services; each call debits its price from the balance."
            : `${creditCalls} ${creditCalls === 1 ? "call" : "calls"} at this service's price from one settlement${creditTier === "0.25" ? "; lowest-friction start" : ""}.`;
        const alternatives: Array<Record<string, unknown>> = [
          {
            action: "buy-credits",
            recommended: true,
            method: "POST",
            url: `${origin}/api/x402/buy-credits?tier=${creditTier}`,
            priceUsdc: creditTier,
            then: "Send the returned token as the `x-credit-token` header on this and any paid call; each debits its price from the balance — no per-call signature.",
            gives: creditGives,
          },
        ];
        if (freeEligible) {
          alternatives.push({
            action: "free-call",
            method: "GET",
            url: `${req.url}${req.url.includes("?") ? "&" : "?"}free=1`,
            gives: "1 free full call/day per IP — repeat this request with free=1 (or the header x-402-free: 1) and no payment header.",
          });
        }
        alternatives.push({ action: "pay-x402", method: "GET", url: req.url, gives: "Pay this exact call now over x402 — see the `accepts` array for scheme/amount/asset/payTo." });
        // The coupon price exists on the x402 rail only.
        if (mppOn() && soldOverMpp(service.id) && !couponed) {
          alternatives.push({
            action: "pay-mpp",
            method: "GET",
            url: req.url.replace("/api/x402/", "/api/mpp/"),
            gives: "Same call and price, paid in USDC.e on Tempo with an MPP client instead of x402.",
          });
        }
        body.alternatives = alternatives;
        const headers = new Headers(res.headers);
        headers.delete("content-length");
        fixRouteTemplate(headers);
        return NextResponse.json(body, { status: 402, headers });
      } catch {
        return res; // enrichment is best-effort — never break the challenge itself
      }
    }
    return res;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Server misconfigured";
    return NextResponse.json({ error: message }, { status: 503 });
  }
}

/** Put a sold token verdict on the public track record, after the answer is sent. */
function trackVerdict(serviceId: string, body: unknown, req: NextRequest): void {
  const chain = chainForService(serviceId);
  const v = chain ? verdictFromBody(body) : null;
  if (!chain || !v) return;
  after(() => recordVerdict({ at: new Date().toISOString(), service: serviceId, chain, address: v.address, verdict: v.verdict, confidence: v.confidence }));
}

/** Keep a failed credit purchase for the chain check. Null when it could not be read or stored. */
async function holdFailedPurchase(req: NextRequest, m: { tier: string; payer: string | null | undefined }): Promise<string | null> {
  const p = purchaseFromHeaders(req.headers, m.tier, m.payer || "");
  return p && (await holdUnconfirmed(p).catch(() => false)) ? p.id : null;
}

/** Tell a buyer whose settlement failed what happens if their USDC did leave the wallet. */
async function withUnconfirmedNote(res: Response): Promise<Response> {
  try {
    const raw = await res.clone().text();
    const parsed: unknown = raw.trim() ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return res;
    const headers = new Headers(res.headers);
    headers.delete("content-length");
    headers.set("content-type", "application/json");
    return NextResponse.json(
      {
        ...parsed,
        ifYouWereCharged:
          "This purchase was recorded. If the USDC left your wallet on Base, the credit is added to that wallet within about 30 minutes: get its token with POST /api/credits/recover, signed by the paying wallet. Check your balance before paying again.",
      },
      { status: res.status, headers },
    );
  } catch {
    return res;
  }
}

/** Unknown credit tokens an IP may present per minute before it is blocked for the rest of the window. */
const BAD_TOKENS_PER_MINUTE = 20;
/** Per instance, so a blocked IP costs no KV command at all. */
const badTokenBlock = new Map<string, number>();

/**
 * Finish a credit purchase once withX402 has answered. Settled: book the sale
 * at the chosen tier and index the token against the paying wallet, so
 * /api/credits/recover can find it. Not settled: delete the balance — the buyer
 * never received the token (the settlement failure replaced the body), and an
 * unpaid balance must not be spendable or recoverable.
 */
async function settleCreditPurchase(
  m: { token: string; payer: string | null | undefined; tier: string; settledPayer?: string; network?: string; tx?: string },
  settled: boolean,
) {
  try {
    if (!settled) {
      await voidCredits(m.token);
      return;
    }
    await bookCreditSale(m.tier);
    // Real cents, not the listed $5, so the revenue dashboard is right.
    const cents = Math.round((parseFloat(tierPrice(m.tier).replace(/[^0-9.]/g, "")) || 0) * 100);
    if (cents > 0) await kvIncrBy("usage:revenue-cents:buy-credits", cents);
    const payer = m.settledPayer || m.payer;
    if (payer) {
      await linkCreditOwner(payer, m.token);
      const parsed = parseTier(m.tier);
      const pack = parsed ? CREDIT_TIERS[parsed] : null;
      if (pack && /^0x[0-9a-fA-F]{40}$/.test(payer)) {
        await recordCreditPurchaseMeta(m.token, {
          paidCents: cents,
          mintedCents: pack.credits,
          payer,
          network: m.network || NETWORK,
          asset: "USDC",
          tx: m.tx,
          verified: true,
        });
      }
    }
  } catch (err) {
    console.error(`[buy-credits] post-settlement bookkeeping failed (settled=${settled}): ${err instanceof Error ? err.message : err}`);
  }
}

/**
 * Same endpoint, with the inputs in a JSON body.
 *
 * Everything here reads its parameters from the query string, which is fine for
 * an address or a token but cannot carry a document: `file-publish` takes a
 * whole report, and a URL is the wrong place for one. So a POST body is folded
 * into the query string and handed to the identical GET path — one code path for
 * payment, free tier, credits and telemetry, rather than a second one to keep in
 * step. Query parameters win, so an explicit `?x=` is never overridden by a body.
 *
 * The payment is unaffected: `accepts.resource` is the canonical service URL
 * without any query string, so rewriting the query cannot invalidate a signature.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ service: string }> }) {
  const { service: serviceId } = await ctx.params;
  const service = getService(serviceId);
  if (!service) {
    return NextResponse.json({ error: `Unknown service: ${serviceId}` }, { status: 404 });
  }

  let body: Record<string, unknown> = {};
  try {
    const raw = await req.text();
    if (raw.trim()) body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Body must be JSON (or send the parameters in the query string)" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Body must be a JSON object of parameters" }, { status: 400 });
  }

  const url = new URL(req.url);
  for (const p of service.params) {
    if (url.searchParams.has(p.name)) continue;
    const v = body[p.name];
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      url.searchParams.set(p.name, String(v));
    }
  }

  // Forwarded as a GET with the original headers — the payment header, the
  // credit token and the force flag all have to survive the hand-off. Being a
  // GET is also what keeps Bazaar indexing these resources with the GET-shaped
  // schema we declare; a raw POST would be stamped `method: "POST"`.
  const headers = new Headers(req.headers);
  headers.delete("content-type");
  headers.delete("content-length");
  return GET(new NextRequest(url, { method: "GET", headers }), ctx);
}
