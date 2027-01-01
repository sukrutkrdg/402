/**
 * Index refresh — keeps the catalog discoverable.
 *
 * A resource enters the CDP Bazaar index only after a settled payment, and it
 * LEAVES again when it stops seeing them: four of our listings dropped out
 * inside a single day in August 2026 while we watched. Discovery is a rolling
 * window, not a registration, so a listing nobody buys becomes a listing nobody
 * can find — which is the exact loop that keeps it unbought.
 *
 * This settles one payment against the endpoints that have not seen one lately,
 * so each stays inside the window. Two things keep it from being a money pit:
 *
 *   - A real paid call marks the service fresh too (the x402 route sets the same
 *     key). So every organic purchase removes an endpoint from this run, and the
 *     bill shrinks as demand grows. That is the right direction for it to move.
 *   - Hard caps per invocation on both count and spend, so a bug here cannot
 *     drain the buyer wallet — and ENABLE_BUYER=false still disables everything.
 *
 * Inputs come from each service's own published example, the same declaration an
 * agent would follow. The parameter map this used to carry handed USDC to every
 * address-shaped field, which meant every B20 endpoint answered "not a B20
 * token" — an error settles nothing, so those calls bought exactly nothing.
 *
 * Auth: Authorization: Bearer ${CRON_SECRET}. Needs BUYER_PRIVATE_KEY funded.
 */

import { NextRequest, NextResponse } from "next/server";
import { getPayingFetch } from "@/lib/x402-client";
import { safeEqual } from "@/lib/secure";
import { SERVICES } from "@/lib/services";
import { kvGet, kvGetMany, kvSet } from "@/lib/kv";
import { getConfig } from "@/lib/config";
import { exampleInputFor } from "@/lib/discovery-examples";
import { priceCents } from "@/lib/price";
import { indexFreshKey, INDEX_FRESH_SECONDS, indexSeededKey, INDEX_SEEDED_SECONDS, MISSING_KEY, OUTDATED_KEY, OUTDATED_RETRY_MS } from "@/lib/index-freshness";
import { listingFingerprint, listingFpKey, LISTING_FP_SECONDS } from "@/lib/listing-fingerprint";
import { startEarly } from "@/lib/refresh-pace";
import { probeAi } from "@/lib/ai-probe";
import { alertOwner, clearAlert } from "@/lib/alert-owner";
import { checkSurfaces, edgeClientCheck } from "@/lib/surface-check";
import { recordKeepaliveSpend } from "@/lib/keepalive-economics";
import { checkRepeatBuyers, repeatBuyerMessage } from "@/lib/repeat-buyers";
import { checkBuyerFunds } from "@/lib/buyer-funds";
import { checkIndexHealth, EVICTION_DAYS } from "@/lib/index-health";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const ORIGIN = (process.env.NEXT_PUBLIC_SITE_URL || "https://402.com.tr").replace(/\/$/, "");

/** Settlements per invocation. Each takes a few seconds; this leaves headroom
 *  under maxDuration and spreads the spend across days rather than one burst.
 *
 *  Was 12. 289 services on a 21-day cycle need about 14 a day, and 203 of them
 *  were last settled on one day (2026-12-25). A replay of these rules over the
 *  real rows lost 176 listings from 2027-01-25 on. The money ceiling below is
 *  unchanged and is what bounds a run. */
const MAX_PER_RUN = 20;
/** Hard ceiling per invocation, in cents. A cap that cannot be exceeded matters
 *  more than the exact number: this route is the only scheduled thing that spends. */
const MAX_SPEND_CENTS = 60;
/** Calls that fail buy nothing, so they do not use up a settlement. This bounds
 *  them: some services have nothing to sell on a given night (safe-earn with no
 *  vault open), and a handful of those must not push out the ones that can pay. */
const MAX_ATTEMPTS = 40;
/** Stop starting new calls here, so the run always ends and reports. */
const STOP_AFTER_MS = 230_000;

const DAY_MS = 86_400_000;
/** A listing this close to leaving goes before everything else. */
const URGENT_DAYS = 7;
/** Our own record of a payment counts for this long although the index does not
 *  show it yet. After that the index is right and the payment left no mark. */
const INDEX_LAG_MS = 3 * DAY_MS;
/** An extra round (cron/index-catchup) leaves this much for the nightly one, which is
 *  the one that keeps listings from leaving. */
const EXTRA_ROUND_MIN_USD = 1.2;

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET not set" }, { status: 401 });
  const provided = (req.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!safeEqual(provided, secret)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Master spend kill-switch: ENABLE_BUYER=false disables ALL buyer spending.
  if (!getConfig().enableBuyer) {
    return NextResponse.json({ skipped: "spending disabled (ENABLE_BUYER=false)", refreshed: 0 });
  }

  let pay: ReturnType<typeof getPayingFetch>;
  try {
    pay = getPayingFetch();
  } catch {
    return NextResponse.json({ skipped: "BUYER_PRIVATE_KEY not configured" });
  }

  const startedAt = Date.now();
  const url = new URL(req.url);
  const only = (url.searchParams.get("only") || "").split(",").map((s) => s.trim()).filter(Boolean);
  const dryRun = url.searchParams.get("dry") === "1";
  // An extra round of cron/index-catchup: out of date, missing or about to leave, nothing else.
  const extra = url.searchParams.get("extra") === "1";

  const pool = only.length ? SERVICES.filter((s) => only.includes(s.id)) : SERVICES.filter((s) => !s.hidden);

  // One token, before spending anything. An AI endpoint with no credits behind
  // it cannot settle, so every attempt against one is a call that costs us a
  // slot in this run's cap and buys nothing — and it is the run that would have
  // kept it in the index. This is also the only scheduled thing that runs daily,
  // which makes it the right place to notice the account has gone dry.
  const ai = await probeAi();
  let aiAlert: Awaited<ReturnType<typeof alertOwner>> | undefined;
  if (!ai.ok) {
    aiAlert = await alertOwner(
      "ai-credits",
      `${ai.reason}\n\nThe daily index refresh is skipping every AI endpoint this run, so they will fall out of the discovery index if this is not fixed before their keepalive is due.`,
    );
  } else {
    await clearAlert("ai-credits", "Anthropic is answering again — the AI endpoints are back and the index refresh will resume covering them.");
  }

  /**
   * The edge check runs EVERY day, not weekly with the rest.
   *
   * The others ask whether a registry still lists us — npm, Smithery, the
   * discovery index — and those drift over weeks. The edge is different: a
   * Cloudflare toggle can take every library client offline between one request
   * and the next, and it did. Once as a Browser Integrity Check refusing
   * Python-urllib and libwww-perl site-wide, and again on 2026-09-14 as a 523 on
   * a published hostname. Neither is visible from inside this repository, and
   * both were reported to us by strangers.
   *
   * A weekly check means up to seven days of an agent-facing outage nobody
   * sees, which for the one failure mode we cannot fix in code is the wrong
   * cadence. It costs five HEAD-ish requests.
   */
  /**
   * Can we still pay? Asked before spending, because a run that cannot settle
   * reports `refreshed: 0` and `ok` — indistinguishable from a morning where
   * everything was already fresh. The buyer wallet ran dry after the 03:00 run
   * on 2026-09-21 and the next two mornings settled nothing while looking
   * entirely healthy.
   *
   * This gates nothing for customers: they pay from their own wallets. It gates
   * the keepalive, and therefore discovery, which decays over thirty days —
   * a slow disappearance, which is exactly why it needs an alarm.
   */
  const funds = await checkBuyerFunds().catch(() => null);
  if (funds?.low) {
    await alertOwner("buyer-funds", funds.reason + `

Wallet: ${funds.address}`);
  } else if (funds && !funds.low) {
    await clearAlert("buyer-funds", `Keepalive buyer wallet is funded again ($${funds.usdc.toFixed(2)}).`);
  }

  if (extra && funds && funds.usdc < EXTRA_ROUND_MIN_USD) {
    return NextResponse.json({ skipped: `extra round: $${funds.usdc.toFixed(2)} is kept for the nightly one`, refreshed: 0 });
  }

  // The daily checks belong to the nightly round.
  let edge: Awaited<ReturnType<typeof edgeClientCheck>> | undefined;
  if (!dryRun && !extra) {
    edge = await edgeClientCheck();
    // Its own incident kind, so the daily check and the weekly surfaces sweep
    // cannot overwrite each other's verdict about different things.
    if (!edge.ok) {
      await alertOwner(
        "edge-clients",
        `Agents cannot reach us from outside:\n\n• ${edge.detail}\n\nThis is edge configuration, not code — a deploy will not fix it.`,
      );
    } else {
      await clearAlert("edge-clients", "Library clients and every published hostname are answering again.");
    }
  }

  // Once a week, check that the places we are published still show us. Folded
  // in here rather than given its own schedule because this is the job that
  // already runs daily and already knows how to raise an incident — and because
  // a listing that quietly goes invisible is the same class of failure as an
  // endpoint that quietly falls out of the index, which is what this cron exists
  // to prevent.
  /**
   * Did anyone come back yesterday?
   *
   * Runs here because this is the daily job that already knows how to raise an
   * incident, and because at 03:00 UTC yesterday is a closed day — reading
   * today would be three hours of partial data re-alerting every morning on the
   * same wallet. Never clears: a repeat purchase is an event, not a condition,
   * so there is nothing to recover from.
   */
  let repeat: Awaited<ReturnType<typeof checkRepeatBuyers>> | undefined;
  if (!dryRun && !extra) {
    repeat = await checkRepeatBuyers().catch(() => null);
    if (repeat && !repeat.degraded && repeat.returning.length) {
      await alertOwner("repeat-buyer", repeatBuyerMessage(repeat));
    }
  }

  let surfaces: Awaited<ReturnType<typeof checkSurfaces>> | undefined;
  if (!dryRun && !extra && !(await kvGet("surfaces:checked"))) {
    await kvSet("surfaces:checked", "1", 60 * 60 * 24 * 7);
    surfaces = await checkSurfaces(getConfig().payTo);
    const broken = surfaces.filter((s) => !s.ok);
    if (broken.length) {
      await alertOwner(
        "surfaces",
        `Published surfaces that would not find us today:\n\n${broken.map((s) => `• ${s.name}: ${s.detail}`).join("\n")}`,
      );
    } else {
      await clearAlert("surfaces", "All published surfaces are showing us again.");
    }
  }

  const results: Array<{ service: string; status: number | string; cents?: number }> = [];
  let refreshed = 0;
  let attempts = 0;
  let spent = 0;
  /** Price of the one over-cap purchase a run may make, deliberately kept out
   *  of `spent` so it does not consume the budget it was exempted from. */
  let exempted = 0;
  let stale = 0;
  let aiSkipped = 0;

  // Which ones need paying for, and which of those are closest to falling out.
  //
  // This used to be one pass in catalogue order, and with a backlog larger than
  // a run's budget that is the same as choosing at random: on 2026-09-05 ten
  // services sat inside their last ten days while the conveyor spent the day's
  // twelve slots on endpoints with three weeks of margin. The budget is not the
  // problem — the order it is spent in was. So the stale set is collected first
  // and sorted by when it last settled, oldest first, and a service with no
  // timestamp at all (never settled, or so long ago the record expired) sorts
  // ahead of every dated one.
  /**
   * What the index says is missing, which our own freshness key cannot know.
   *
   * `indexFreshKey` records that WE settled something. The discovery index forms
   * its own view, and only when a settlement actually produces a record — so the
   * two drift, and the drift is invisible from here. On 2026-09-14 eleven
   * services were absent from discovery and every one of them read as `fresh`,
   * so this cron was never going to touch them: we had paid to keep them alive,
   * the payment had kept nothing alive, and nothing would ever have retried.
   *
   * So the run asks the index itself, which costs three free requests and works
   * when KV is out of quota. The list cron/index-gap wrote down is the fallback
   * for a night the index cannot be read.
   */
  const index = await checkIndexHealth(getConfig().payTo ?? "", ORIGIN).catch(() => null);
  const indexRead = Boolean(index && !index.degraded);
  // Without the index an extra round could pay again for what the last one just paid for.
  if (extra && !indexRead) return NextResponse.json({ skipped: "extra round: the index could not be read", refreshed: 0 });
  const written = (await kvGetMany([MISSING_KEY, OUTDATED_KEY])).map(
    (list) => new Set((list ?? "").split(",").map((s) => s.trim()).filter(Boolean)),
  );
  const missingNow = indexRead ? new Set(index!.missing.map((m) => m.id)) : written[0];
  const outdatedNow = indexRead ? new Set(index!.outdated.map((m) => m.id)) : written[1];
  const mispricedNow = new Set(indexRead ? index!.stalePrice.map((m) => m.id) : []);

  const freshness = await kvGetMany(
    pool.flatMap((s) => [indexFreshKey(s.id), indexSeededKey(s.id), listingFpKey(s.id)]),
  );
  const staleSet: Array<{ s: (typeof pool)[number]; seededAt: number; age: number }> = [];
  /** Not due yet: paid for tonight only if the queue would otherwise be too long. */
  const waiting: typeof staleSet = [];
  const queue: Array<{ daysLeft: number; cents: number }> = [];
  for (const [i, s] of pool.entries()) {
    // Fresh already — either this cron settled it recently, or, better, a real
    // customer did. Unless discovery says it is not there at all, in which case
    // our record of having paid is exactly the thing that is wrong.
    const fresh = freshness[i * 3];
    // What the index last saw of it. No record is a baseline, not a change: the
    // first run after this shipped would otherwise re-buy the whole catalogue.
    // A record that differs means the name, tags, description or price changed
    // since the index last settled it, so freshness is exactly the wrong signal.
    const fp = listingFingerprint(s);
    const seenFp = freshness[i * 3 + 2];
    const seen = freshness[i * 3 + 1];
    const ours = seen && Number.isFinite(Number(seen)) ? Number(seen) : 0;
    const theirs = Date.parse(index?.settledAt[s.id] ?? "") || 0;
    // The index's own date decides, because its 30 days count from it. Ours only
    // stands in while a payment is too recent to show there, or with no date from it.
    const age = !theirs ? ours : Date.now() - ours < INDEX_LAG_MS ? Math.max(ours, theirs) : theirs;
    const daysLeft = age ? EVICTION_DAYS - (Date.now() - age) / DAY_MS : 0;
    const notDue = theirs ? Date.now() - age < INDEX_FRESH_SECONDS * 1000 : Boolean(fresh);
    const changed =
      (Boolean(seenFp) && seenFp !== fp) ||
      // The index itself shows an old text. Not again within a week of paying for it,
      // or for a wrong price, only the days a payment may take to show there.
      (outdatedNow.has(s.id) && Date.now() - age > (mispricedNow.has(s.id) ? INDEX_LAG_MS : OUTDATED_RETRY_MS));
    if (!seenFp && fresh && !dryRun) await kvSet(listingFpKey(s.id), fp, LISTING_FP_SECONDS);
    if (theirs) queue.push({ daysLeft, cents: priceCents(s.id === "buy-credits" ? "$0.25" : s.price) });
    if (!only.length && !missingNow.has(s.id) && notDue && !changed) {
      waiting.push({ s, seededAt: age, age });
      continue;
    }
    // About to leave goes first: 207 changed listings at 20 a night would have kept
    // a due one waiting for longer than it had left. Then the absent ones, which
    // nobody can find at all, then the changed ones, which are out of date but there.
    const missing = missingNow.has(s.id);
    const urgent = !missing && Boolean(theirs) && daysLeft <= URGENT_DAYS;
    // An extra round comes six hours after the last one, so what that one paid for is
    // left alone for a day, also when the index does not show it yet.
    if (extra && (!(missing || urgent || changed) || Date.now() - ours < DAY_MS)) {
      results.push({ service: s.id, status: "left-to-the-nightly-round" });
      continue;
    }
    // Above the ceiling a service is only bought as the first of a run, so an
    // urgent one has to be first or it is put off every night until it is gone.
    const first = urgent && s.id !== "buy-credits" && priceCents(s.price) > MAX_SPEND_CENTS;
    staleSet.push({ s, seededAt: first ? -4 : urgent ? -3 : missing ? -2 : changed ? -1 : age, age });
  }
  const early = !extra && !only.length && startEarly(queue, { count: MAX_PER_RUN, cents: MAX_SPEND_CENTS });
  if (early) staleSet.push(...waiting);
  else results.push(...waiting.map(({ s }) => ({ service: s.id, status: "fresh" })));
  // Within a group, the one settled longest ago is the closest to falling out.
  // Except that among the changed ones a wrong price goes first: on 2027-01-01 we cut 22
  // prices, up to tenfold, and buyers in the index would have read the old ones for ten
  // more nights, behind listings that only lacked an example.
  const late = (x: (typeof staleSet)[number]) => (x.seededAt === -1 && !mispricedNow.has(x.s.id) ? 1 : 0);
  staleSet.sort((a, b) => a.seededAt - b.seededAt || late(a) - late(b) || a.age - b.age);

  for (const { s } of staleSet) {
    stale++;
    // Not counted as an attempt: it never reached the wire, and it should be
    // first in line the moment the account is topped up.
    if (!ai.ok && s.category === "AI") {
      aiSkipped++;
      results.push({ service: s.id, status: "skipped-ai-unavailable" });
      continue;
    }
    // Credit packs are kept listed with the smallest pack: the money reaches our own
    // payout wallet and the credit is thrown away. The listed $5.00 pack would take
    // more than a week of this budget.
    const pack = s.id === "buy-credits" ? "0.25" : null;
    const cents = priceCents(pack ? `$${pack}` : s.price);
    // The cap bounds a run; it must not make an endpoint unbuyable. Our two
    // $0.75 reports cost more than the whole per-run budget, so `spent + cents >
    // cap` was true for them at spent = 0 — they were deferred every single run,
    // forever, and would have evicted from the index with keepalive never once
    // having tried. Letting the FIRST purchase of a run exceed the cap fixes
    // that and still bounds the worst case at cap + one price.
    // The exempted purchase does not eat the budget it was exempted from.
    //
    // `spent` counts only what the cap is meant to govern. When an over-cap
    // service is let through as the first purchase, its price is recorded in
    // `exempted` instead — otherwise it lands in `spent`, immediately exceeds
    // the cap on its own, and every remaining service is deferred.
    //
    // That is what happened once the conveyor began sorting by urgency on
    // 2026-09-05: a 75c report reached the front, and runs that reported
    // healthy were settling exactly one service a day. Eight live endpoints —
    // b20-gate, b20-guard, b20-batch, token-price and four more — aged past the
    // 30-day eviction window and fell out of discovery before anyone noticed,
    // because the cron's own output looked like a normal run.
    //
    // Worst case is unchanged and is still what the comment above promises:
    // cap plus one price.
    const exempt = spent === 0 && exempted === 0 && cents > MAX_SPEND_CENTS;
    const overCap = !exempt && spent + cents > MAX_SPEND_CENTS;
    const settled = dryRun ? attempts : refreshed;
    if (settled >= MAX_PER_RUN || attempts >= MAX_ATTEMPTS || overCap || Date.now() - startedAt > STOP_AFTER_MS) {
      results.push({ service: s.id, status: "deferred-next-run" });
      continue;
    }
    const params = pack ? { tier: pack } : (exampleInputFor(s) ?? {});
    const missingRequired = s.params.filter((p) => p.required && !params[p.name]).map((p) => p.name);
    if (missingRequired.length) {
      // The declaration cannot produce a runnable call, so neither can an agent.
      // Worth surfacing rather than silently skipping.
      results.push({ service: s.id, status: `no-example:${missingRequired.join(",")}` });
      continue;
    }

    if (dryRun) {
      results.push({ service: s.id, status: "would-pay", cents });
      attempts++;
      if (exempt) exempted = cents;
      else spent += cents;
      continue;
    }

    const qs = new URLSearchParams(params).toString();
    attempts++;
    try {
      const res = await pay(`${ORIGIN}/api/x402/${s.id}${qs ? `?${qs}` : ""}`);
      results.push({ service: s.id, status: res.status, cents });
      if (res.ok) {
        refreshed++;
        if (exempt) exempted = cents;
        else spent += cents;
        // What discovery costs us, recorded where the decision will be made.
        // Only on a successful settlement: a failed call buys no index presence
        // and must not be charged to one.
        await recordKeepaliveSpend(cents);
        await kvSet(indexFreshKey(s.id), "1", INDEX_FRESH_SECONDS);
        // Dated, so the next run with a backlog knows this one is now the least
        // urgent rather than merely "not fresh".
        await kvSet(indexSeededKey(s.id), String(Date.now()), INDEX_SEEDED_SECONDS);
        await kvSet(listingFpKey(s.id), listingFingerprint(s), LISTING_FP_SECONDS);
      }
    } catch (e) {
      // No answer is not proof of no payment, so it counts against the money ceiling.
      if (exempt) exempted = cents;
      else spent += cents;
      results.push({ service: s.id, status: e instanceof Error ? e.message.slice(0, 60) : "error" });
    }
  }

  // Settlement-health self-check. The wallet is funded (buyer-funds would have
  // fired otherwise) and AI is answering, yet we attempted settlements and NONE
  // landed. buyer-funds and ai-credits are both clear, so neither would catch
  // this — and `refreshed: 0` otherwise reads as a quiet, healthy morning while
  // discovery decays over ~30 days. dryRun never settles, so it is exempt.
  if (!dryRun) {
    const walletFunded = !funds?.low;
    if (attempts > 0 && refreshed === 0 && walletFunded && ai.ok) {
      const failing = results
        .filter((r) => (typeof r.status === "number" ? r.status >= 400 : /error|unavailable|40\d|50\d/i.test(String(r.status))))
        .map((r) => `${r.service} (${r.status})`)
        .slice(0, 10);
      await alertOwner(
        "keepalive-settle",
        `The index refresh attempted ${attempts} settlement(s) and NONE succeeded, with the buyer wallet funded and AI answering. Discovery decays over ~30 days, so this is a silent outage behind a healthy-looking refreshed:0.\n\nFailing: ${failing.join(", ") || "see results"}`,
      );
    } else if (refreshed > 0) {
      await clearAlert("keepalive-settle", `Keepalive settled ${refreshed} listing(s) again.`);
    }
  }

  return NextResponse.json({
    refreshed,
    indexRead,
    startedEarly: early,
    staleFound: stale,
    spentCents: spent,
    capCents: MAX_SPEND_CENTS,
    total: pool.length,
    dryRun,
    ...(edge ? { edge } : {}),
    ...(repeat ? { repeatBuyers: repeat } : {}),
    ...(funds ? { buyerFunds: funds } : {}),
    ...(surfaces ? { surfaces } : {}),
    ai: ai.ok ? { ok: true } : { ok: false, reason: ai.reason, creditsExhausted: ai.creditsExhausted, skipped: aiSkipped, alert: aiAlert },
    note:
      "Each settled call keeps a listing inside the discovery window for 21 days. Real customer payments mark a service fresh too, so this bill falls as demand rises." +
      (ai.ok ? "" : ` ${aiSkipped} AI endpoint(s) were skipped this run because the Anthropic account cannot answer — paying for them would settle nothing.`),
    results,
  });
}
