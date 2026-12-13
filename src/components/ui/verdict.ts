import { verdictStatusFromData } from "@/lib/verdict-status";

type Tone = "safe" | "caution" | "danger" | "unknown";

const LABELS = ["verdict", "decision", "gate", "riskLevel", "dangerLevel", "exitRisk", "rugRisk", "upgradeRisk", "concentrationRisk", "reputation", "level", "depth"] as const;

function rawLabel(data: Record<string, unknown>): string | null {
  const receipt = data.receipt && typeof data.receipt === "object" ? (data.receipt as Record<string, unknown>) : null;
  if (typeof data.canSell === "boolean") return data.canSell ? "SELLABLE" : "CANNOT SELL";
  for (const key of LABELS) {
    const value = data[key];
    if (typeof value === "string" && value.trim()) return value.trim().toUpperCase().replace(/[\s-]+/g, "_");
  }
  if (typeof receipt?.decision === "string" && receipt.decision.trim()) {
    return receipt.decision.trim().toUpperCase().replace(/[\s-]+/g, "_");
  }
  return null;
}

export function verdictPresentation(data: Record<string, unknown> | null | undefined) {
  const status = verdictStatusFromData(data);
  const raw = data ? rawLabel(data) : null;
  const tone: Tone =
    status.label === "DANGER" ? "danger" : status.label === "CAUTION" ? "caution" : status.label === "PASSED" ? "safe" : "unknown";
  return {
    label: tone === "unknown" ? "UNKNOWN" : raw ?? "UNKNOWN",
    tone,
  };
}