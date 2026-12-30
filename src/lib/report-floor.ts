/**
 * Hard limits on what a model-written token report may conclude.
 *
 * The model writes the prose, but a proven honeypot is a fact, not an opinion.
 * These rules only ever make a report more careful, never more favourable.
 */

export type ReportVerdict = "avoid" | "high_caution" | "caution" | "neutral" | "favorable";
const ORDER: ReportVerdict[] = ["avoid", "high_caution", "caution", "neutral", "favorable"];

/** Findings that end the discussion on their own. */
const TERMINAL: Record<string, string> = {
  honeypot: "honeypot: buyers cannot sell",
  cannot_sell_all: "holders cannot sell their full balance",
  airdrop_scam: "flagged as an airdrop scam",
  extreme_sell_tax: "sell tax of 50% or more",
};

/** Of those, the ones that mean a buyer cannot get out. */
export const SELL_BLOCKERS = ["honeypot", "cannot_sell_all", "extreme_sell_tax"];

export interface FloorInput {
  verdict?: unknown;
  safetyScore?: unknown;
  confidence?: unknown;
}

export function applyReportFloor(
  model: FloorInput,
  facts: { flags?: string[]; riskLevel?: string | null; sanctioned?: boolean | null; unavailable?: string[] },
) {
  const known = ORDER.includes(model.verdict as ReportVerdict);
  let verdict: ReportVerdict = known ? (model.verdict as ReportVerdict) : "caution";
  let score =
    typeof model.safetyScore === "number" && Number.isFinite(model.safetyScore)
      ? Math.min(100, Math.max(0, Math.round(model.safetyScore)))
      : null;
  let confidence = ["low", "medium", "high"].includes(model.confidence as string) ? (model.confidence as string) : "low";
  const before = { verdict, score };
  const atMost = (max: ReportVerdict, maxScore: number) => {
    if (ORDER.indexOf(verdict) > ORDER.indexOf(max)) verdict = max;
    if (score !== null && score > maxScore) score = maxScore;
  };

  const reasons = (facts.flags ?? []).filter((f) => Object.hasOwn(TERMINAL, f)).map((f) => TERMINAL[f]);
  if (facts.sanctioned === true) reasons.push("address is on the OFAC sanctions list");
  if (reasons.length > 0) atMost("avoid", 10);
  else if (facts.riskLevel === "high") {
    atMost("high_caution", 30);
    reasons.push("the measured risk level is high");
  }

  const missing = facts.unavailable ?? [];
  if (missing.length > 0) {
    // An unread check is not a passed check.
    if (verdict === "favorable") {
      verdict = "neutral";
      reasons.push(`could not read: ${missing.join(", ")}`);
    }
    if (confidence === "high") confidence = "medium";
  }

  const changed = verdict !== before.verdict || score !== before.score;
  return { verdict, safetyScore: score, confidence, ...(changed && reasons.length > 0 ? { limitedBy: reasons } : {}) };
}
