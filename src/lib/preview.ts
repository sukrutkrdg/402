/**
 * Free-tier teaser.
 *
 * Turns a full service result into a preview: keep the headline scalars a caller
 * needs to feel the value (score, level, verdict, booleans, symbol, address),
 * reduce every detail array to just its COUNT ("3 signals found", not what they
 * are), and drop the prose and nested detail blocks. The actual signals, flags,
 * factors, holders, pool, recommendation and summary are what a PAID call
 * unlocks — this is the shop window, not the goods.
 */

import "server-only";

// Prose/value fields hidden entirely in a preview (the paid report's payoff).
const HIDDEN_KEYS = new Set(["recommendation", "summary", "advice", "note", "explanation", "verdict_reason"]);
// Scalar strings longer than this are truncated (long free-text is a value field).
const MAX_STR = 160;

export function toPreview(data: unknown): Record<string, unknown> {
  if (!data || typeof data !== "object") return {};
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(data as Record<string, unknown>)) {
    if (HIDDEN_KEYS.has(key)) continue;
    if (Array.isArray(v)) {
      // Reveal HOW MANY, hide WHAT — the detail is the paid value.
      out[`${key}Count`] = v.length;
    } else if (v && typeof v === "object") {
      // Nested detail blocks (bestPool, exit, creatorProfile, …) stay locked.
      continue;
    } else if (typeof v === "string" && v.length > MAX_STR) {
      out[key] = v.slice(0, MAX_STR).trimEnd() + "…";
    } else {
      // Headline scalars: score, level, verdict, booleans, symbol, address, dates.
      out[key] = v;
    }
  }
  return out;
}

/**
 * The decision itself — what a verdict-style call is bought for. A preview used
 * to carry it (verdict/decision were "headline scalars"), so after the one free
 * call a day the whole token-verdict answer kept coming back for free on every
 * input: cached repeats unlimited, new tokens 12 a minute. Owner's call
 * (2026-12-23): the preview shows that there IS an answer and how many reasons
 * back it, never the answer. The daily free call still returns it in full.
 */
// card / cardUrl carry the verdict too ("0x4ed4…efed → CAUTION …", "/brand/verdict?v=CAUTION…"):
// missing them here left the preview answering for free (audit 2026-12-23).
const DECISION_KEYS = new Set([
  "verdict",
  "decision",
  // The same answer under another name: sol-pre-trade-gate and -bundle call it gate, and
  // agent-pay-gate repeats its decision as recipientScreen. Both were readable for free (2027-01-02).
  "gate",
  "recipientScreen",
  "confidence",
  "headline",
  "recommendedMaxSizeUsd",
  "maxSafeExitUsd",
  "card",
  "cardUrl",
]);

/**
 * The sellability services answer with yes/no fields, not with a word. That is their whole
 * product, so the preview withholds it (owner's call, 2027-01-02). riskLevel and
 * priceImpactPct go too: in these answers "high" and null mean "cannot sell". Other
 * services keep their riskLevel: the rule holds only for an answer that has one of SELL_MARKS.
 */
const SELL_MARKS = ["canSell", "sellable"];
const SELL_KEYS = new Set([...SELL_MARKS, "honeypot", "cannotSellAll", "riskLevel", "priceImpactPct"]);

/**
 * Fields that are the answer under another name, or that settle it: a certificate's end
 * date, the price impact that exitRisk is read from (owner's call, 2027-01-02). Listed by
 * service, because elsewhere `level` or `verified` can be a detail the preview may show.
 */
const ANSWER_FIELDS: Record<string, readonly string[]> = {
  "email-verify": ["deliverable", "syntaxValid", "domainResolves", "mxCount", "disposable", "roleAccount", "suggestedDomain"],
  "exit-liquidity": ["canExit", "exitRisk", "estBuyImpactPct", "estSellImpactPct"],
  "sol-token-risk": ["score", "level", "dangersCount"],
  "arb-token-risk": ["level", "terminalCount"],
  "sol-lp-check": ["lpLockedPct", "locked", "level"],
  "rh-stock-verify": ["verified"],
  "ssl-check": ["validTo", "daysRemaining", "expired", "expiringSoon", "authorized", "authorizationError"],
};

// Only withheld together with a decision; previews without one keep these fields.
const DECISION_EXPLANATIONS = ["reason", "guidance", "detail"];

/** A preview with the decision withheld. Also applied to cached previews written before this rule. */
export function toTeaser(data: unknown, serviceId = ""): Record<string, unknown> {
  const out = toPreview(data);
  const sells = SELL_MARKS.some((k) => k in out);
  const answer = ANSWER_FIELDS[serviceId] ?? [];
  let withheld = out.verdictLocked === true;
  for (const k of Object.keys(out)) {
    if (DECISION_KEYS.has(k) || (sells && SELL_KEYS.has(k)) || answer.includes(k)) {
      delete out[k];
      withheld = true;
    }
  }
  if (withheld) {
    // The explanation of the decision repeats it: safe-swap says reason "every check
    // passed", counterparty-check gives guidance on whether to send money. Cached
    // previews no longer have the decision, but keep verdictLocked.
    for (const k of DECISION_EXPLANATIONS) delete out[k];
    out.verdictLocked = true;
  }
  return out;
}

/**
 * What a refusal (a refundable, unbilled answer) may carry: its receipt, which
 * says which input could not be read, and the teaser. Never the full data: a
 * refusal is served without a settled payment, so the full body would be the
 * paid answer for free, and an unsettled payment can be presented again
 * (audit 2026-12-24).
 */
export function refusalView(data: unknown): Record<string, unknown> {
  const receipt = (data as { receipt?: unknown } | null)?.receipt;
  return { ...toTeaser(data), ...(receipt !== undefined ? { receipt } : {}), withheld: "refusal: the full answer is only delivered on a billed call" };
}
