export type VerdictStatus = {
  label: "DANGER" | "CAUTION" | "PASSED" | "UNKNOWN";
  icon: string;
  style: string;
};

export const UNKNOWN_VERDICT_STATUS: VerdictStatus = {
  label: "UNKNOWN",
  icon: "❔",
  style: "border-gray-500/40 bg-gray-500/15 text-gray-300",
};

const DANGER = new Set([
  "AVOID",
  "STOP",
  "BLOCKED",
  "DANGER",
  "DANGEROUS",
  "CRITICAL",
  "HIGH",
  "HIGH_RISK",
  "UNSAFE",
  "HONEYPOT",
  "EXIT_TRAP",
  "ACTION_REQUIRED",
  "EXPOSED",
  "ABORT",
  "DO_NOT_TRADE",
  "CANNOT_SELL",
  "RUG",
  "SEVERE",
]);

const CAUTION = new Set([
  "CAUTION",
  "HOLD",
  "WARNING",
  "MEDIUM",
  "MODERATE",
  "ILLIQUID",
  "RISKY",
  "SUSPICIOUS",
  "POOR",
  "WATCH",
  "REVIEW",
  "REDUCE_SIZE",
]);

const PASSED = new Set([
  "SAFE",
  "GO",
  "PASS",
  "PASSED",
  "CLEAR",
  "LOW",
  "LOW_RISK",
  "OK",
  "HEALTHY",
  "SECURE",
  "MINIMAL",
  "TRADEABLE",
  "SELLABLE",
  "RESILIENT",
  "PROTECTED",
  "TRUSTED",
  "NO_RISK",
]);

const UNKNOWN = new Set(["UNKNOWN", "UNVERIFIED", "UNAVAILABLE", "N/A", "NA", "NO_DATA", "INSUFFICIENT_DATA"]);

const normalize = (value: unknown) =>
  String(value ?? "")
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");

function statusFor(label: "DANGER" | "CAUTION" | "PASSED" | "UNKNOWN"): VerdictStatus {
  if (label === "DANGER") return { label, icon: "🚨", style: "border-red-500/40 bg-red-500/15 text-red-300" };
  if (label === "CAUTION") return { label, icon: "⚠️", style: "border-amber-500/40 bg-amber-500/15 text-amber-300" };
  if (label === "PASSED") return { label, icon: "🛡️", style: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300" };
  return UNKNOWN_VERDICT_STATUS;
}

function rawVerdict(d: Record<string, unknown>): { key: string; value: unknown } | null {
  const receipt = d.receipt && typeof d.receipt === "object" ? (d.receipt as Record<string, unknown>) : null;
  const candidates: Array<[string, unknown]> = [
    ["verdict", d.verdict],
    ["decision", d.decision],
    ["gate", d.gate],
    ["riskLevel", d.riskLevel],
    ["dangerLevel", d.dangerLevel],
    ["exitRisk", d.exitRisk],
    ["rugRisk", d.rugRisk],
    ["upgradeRisk", d.upgradeRisk],
    ["concentrationRisk", d.concentrationRisk],
    ["reputation", d.reputation],
    ["level", d.level],
    ["depth", d.depth],
    ["decision", receipt?.decision],
  ];
  for (const [key, value] of candidates) {
    if (typeof value === "string" && value.trim()) return { key, value };
  }
  return null;
}

export function verdictStatusFromData(d: Record<string, unknown> | null | undefined): VerdictStatus {
  if (!d || Object.keys(d).length === 0) return UNKNOWN_VERDICT_STATUS;

  const degraded = d.degraded === true;
  const found = rawVerdict(d);
  let label: VerdictStatus["label"] | null = null;

  if (typeof d.canSell === "boolean") {
    label = d.canSell ? "PASSED" : "DANGER";
  } else if (found) {
    const value = normalize(found.value);
    if (found.key === "reputation") {
      label = value === "TRUSTED" ? "PASSED" : value === "UNKNOWN" ? "UNKNOWN" : value === "SUSPICIOUS" || value === "SCAM" ? "DANGER" : "CAUTION";
    } else if (UNKNOWN.has(value)) label = "UNKNOWN";
    else if (DANGER.has(value)) label = "DANGER";
    else if (CAUTION.has(value)) label = "CAUTION";
    else if (PASSED.has(value)) label = "PASSED";
    else label = "UNKNOWN";
  }

  if (label === "DANGER") return statusFor(label);
  if (degraded && label === "PASSED") return UNKNOWN_VERDICT_STATUS;
  if (degraded && !label) return UNKNOWN_VERDICT_STATUS;
  return label ? statusFor(label) : UNKNOWN_VERDICT_STATUS;
}