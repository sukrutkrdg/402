/**
 * Canonical response envelope — one vocabulary + one timestamp for the whole API.
 *
 * Services grew independently and diverged: verdicts landed under `verdict`,
 * `riskLevel`, `level`, `dangerLevel` or `decision`, with values from a dozen
 * different vocabularies, and timestamps as `checkedAt` / `generatedAt` /
 * `fetchedAt`. Consumers (the x402 gateway, gate, batch, position-health) each
 * hand-rolled the same field-sniffing to read them.
 *
 * This module centralizes that knowledge:
 *  - `finish()` stamps `checkedAt` so every response carries one timestamp field.
 *  - `riskSignal()` extracts a normalized {score, level, decision, degraded} from
 *    ANY handler output, tolerant of the historical field-name aliases — so the
 *    alias list lives in exactly one place.
 *  - `TokenRiskResult` / `TokenSecurity` are the shared shapes composites read,
 *    replacing four near-identical local copies.
 *
 * Migration is additive: handlers keep their existing fields, so external agents,
 * the mini-app and the catalog docs are unaffected.
 */

import "server-only";
import { createHash } from "node:crypto";

/** Pre-action decision gate. */
export type Decision = "go" | "hold" | "stop";

// ---- Decision receipt (axiombot spec) --------------------------------------
// An agent routes work to a check BY DEFAULT only if it can trust the check's
// decision quality across calls — not just that payment succeeded. That needs a
// machine-verifiable receipt: WHAT was evaluated (inputHash), under WHICH logic
// (policyVersion), how sure we are (confidence band), what a non-decision looks
// like (refusal shape), and when we don't charge for one (refund rule).
// This block is ADDITIVE — handlers keep every existing field.

/** Decision-logic version per endpoint. Bump when a check's scoring/rules change,
 * so an agent can detect that the policy behind a verdict moved between calls. */
export const POLICY_VERSION: Record<string, string> = {
  // 1.3: on an established token (>=50k holders and >=$1M Base DEX liquidity)
  // owner/mint/LP-lock/proxy flags are context, not scored risk.
  "token-risk": "1.3.0",
  "rug-score": "1.1.0",
  "sellability": "1.0.0",
  // 1.1: a kept owner is not a HOLD reason on an established token.
  // 1.2: Coinbase tokenized stocks take a stock path (transfer policy, premium, reference age).
  "pre-trade-gate": "1.2.0",
  "b20-safety": "1.0.0",
  "deep-dd": "1.0.0",
  "sanctions": "1.0.0",
  "sanctions-name": "1.0.0",
  "email-verify": "1.0.0",
  "domain-check": "1.0.0",
  "counterparty-check": "1.0.0",
  "address-trust": "1.0.0",
  // 2.x: factory-record detection; 1.x (owner()/bytecode heuristics) was withdrawn.
  "clanker-token-audit": "2.0.0",
  // 2.x: composite of the hardened gates, fail-closed; 1.x (score-based) was withdrawn.
  // 2.1: dump-risk excludes sourced lending/DEX/bridge/locker holders and the
  // token's own pools/vaults, and judges the largest non-exchange holder.
  // 2.2: token-risk 1.3 (established tokens) and dump-risk 1.1 (a bag under
  // three days of volume is fragile, not an exit trap).
  // 2.3: a recognised regulated issuer's B20 powers are context in b20-gate.
  // 2.4: a GO can carry the trade — an optional ready-to-sign, fee-bearing buy
  // (base-swap) when the caller passes taker=. Additive; the read is unchanged.
  "pre-trade-bundle": "2.4.0",
  "b20-gate": "1.1.0",
  "dump-risk": "1.1.0",
  // 1.1: a revoke is never held over the destination's powers; an upgradeable
  // proxy on an established token is context.
  "sign-guard": "1.1.0",
  // 1.1: the token's pools, labelled infrastructure and contracts are excluded
  // from the round-trip verdict (reported separately).
  "wash-trading": "1.1.0",
};

/** Confidence in the verdict, derived from how complete the inputs were. */
export type ConfidenceBand = "high" | "medium" | "low";

export interface DecisionReceiptMeta {
  /** sha256 (truncated) of the canonical {endpoint + inputs} this verdict ran on. */
  inputHash: string;
  /** `endpoint@semver` of the decision logic that produced this verdict. */
  policyVersion: string;
  /** How sure the verdict is, and why. `low` when the core feed was unavailable. */
  confidence: { band: ConfidenceBand; basis: string };
  /** Structured non-decision: null on a real verdict; populated when we REFUSE. */
  refusal: { reason: string; missing: string[] } | null;
  /** Whether THIS call qualifies for a refund (a refusal is never billed on
   * either payment path — see refundRule). */
  refundable: boolean;
  /** The stated, enforced rule an agent can rely on. */
  refundRule: string;
}

/** Attach a BASELINE decision receipt (inputHash + policyVersion + endpoint) to
 * any paid response that doesn't already carry a richer one — so EVERY service,
 * not just the verdict checks, is verifiable/dedupable by an agent. A service's
 * own receipt fields always win (spread last). No-op on non-object payloads. */
export function withBaseReceipt(data: unknown, endpoint: string, params: Record<string, unknown>): unknown {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  const d = data as Record<string, unknown>;
  const existing = d.receipt && typeof d.receipt === "object" ? (d.receipt as Record<string, unknown>) : {};
  return {
    ...d,
    receipt: {
      endpoint,
      inputHash: inputHash(endpoint, params),
      policyVersion: `${endpoint}@${POLICY_VERSION[endpoint] ?? "1.0.0"}`,
      // Said in the receipt too: an unbilled answer is delivered as its receipt.
      ...(isUnanswered(d) ? { refusal: { reason: "upstream_data_unavailable", missing: [] }, refundable: true } : {}),
      ...existing,
    },
  };
}

/** The fields our services put their one-word answer in. */
const MAIN_ANSWER = ["verdict", "decision", "reputation", "recommendation", "kya"] as const;

/**
 * True when the answer itself is "unknown": a source did not reply, so the
 * question was not answered.
 *
 * The rule "no answer, no charge" used to depend on each service remembering to
 * set `receipt.refundable`. A dozen did not: on 2027-01-01 gas-payer took $0.05
 * to say "unknown" because one data read had timed out. It is decided here now,
 * from the answer, so a new service cannot forget it. A service that sets
 * `receipt.refundable` itself still has the last word.
 */
export function isUnanswered(data: unknown): boolean {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  const d = data as Record<string, unknown>;
  const unknown = (v: unknown) => typeof v === "string" && v.toLowerCase() === "unknown";
  // A decision that was reached (GO, HOLD, STOP) is the answer, whatever else could not be read.
  if (typeof d.decision === "string" && !unknown(d.decision)) return false;
  return MAIN_ANSWER.some((k) => unknown(d[k]));
}

/** True when a handler output is a refusal that must not be billed — the gateway
 * auto-refunds the credit debit and stamps `x-refunded` (see `refundRule`). */
export function isRefundable(data: unknown): boolean {
  const own = (data as { receipt?: { refundable?: unknown } } | null)?.receipt?.refundable;
  return typeof own === "boolean" ? own : isUnanswered(data);
}

/** Canonical, stable hash of what a check actually evaluated — lets an agent
 * dedupe, cache, and prove provenance of a verdict. Addresses are lowercased and
 * keys sorted so the same logical input always hashes identically. */
export function inputHash(endpoint: string, params: Record<string, unknown>): string {
  const norm: Record<string, unknown> = { endpoint };
  for (const k of Object.keys(params).sort()) {
    const v = params[k];
    norm[k] = typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v) ? v.toLowerCase() : v;
  }
  return "sha256:" + createHash("sha256").update(JSON.stringify(norm)).digest("hex").slice(0, 32);
}

/** Build the standardized decision-receipt block. `degraded` (core feed down) →
 * confidence low + a structured refusal + refundable; `missing` secondary signals
 * → confidence medium; otherwise high. */
export function decisionReceipt(opts: {
  endpoint: string;
  params: Record<string, unknown>;
  degraded: boolean;
  /** Data that could not be consulted this call (drives confidence + refusal). */
  missing?: string[];
  /** Optional human-readable confidence rationale override. */
  confidenceBasis?: string;
  /** Why the check refused, when "the upstream is down, retry" is not the truth.
   *  A registry that publishes no RDAP at all is permanent: an agent branching on
   *  `refusal.reason` would otherwise retry forever against a wall. */
  refusalReason?: string;
}): DecisionReceiptMeta {
  const missing = opts.missing ?? [];
  const band: ConfidenceBand = opts.degraded ? "low" : missing.length ? "medium" : "high";
  const basis =
    opts.confidenceBasis ??
    (opts.degraded
      ? "core data feed unavailable this call — verdict is a partial read"
      : missing.length
        ? "primary checks ran; some secondary signals were unavailable"
        : "all declared inputs were consulted");
  return {
    inputHash: inputHash(opts.endpoint, opts.params),
    policyVersion: `${opts.endpoint}@${POLICY_VERSION[opts.endpoint] ?? "1.0.0"}`,
    confidence: { band, basis },
    refusal: opts.degraded ? { reason: opts.refusalReason ?? "upstream_data_unavailable", missing } : null,
    refundable: opts.degraded,
    refundRule:
      "A refusal (confidence=low: our core data feed was unavailable) is never billed. On the credit path the debit is auto-refunded; on the x402 path the response is returned with status 502 so the payment is never settled. Both carry x-refunded:true. Full-confidence verdicts are final.",
  };
}
/** Risk severity. `unknown` = a required input could not be read this call. */
export type Severity = "low" | "medium" | "high" | "critical" | "unknown";

/**
 * Stamp `checkedAt` if the payload didn't already set it. Use as the final step
 * of a handler (`return finish({ ... })`) so the whole API shares one timestamp
 * field. A payload's own `checkedAt` (or other keys) always wins.
 */
export function finish<T extends Record<string, unknown>>(payload: T): T & { checkedAt: string } {
  return { checkedAt: new Date().toISOString(), ...payload } as T & { checkedAt: string };
}

/**
 * Normalized risk signal extracted from any handler output, tolerant of the
 * historical field divergence (riskScore/rugScore/score, riskLevel/level/
 * dangerLevel, decision/verdict). `degraded` reflects an upstream that couldn't
 * be read (also inferred from a level/decision of "unknown").
 */
export function riskSignal(data: unknown): {
  score: number | null;
  level: string | null;
  decision: string | null;
  degraded: boolean;
} {
  const d = (data ?? {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" ? v : null);
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  const level = str(d.riskLevel) ?? str(d.level) ?? str(d.dangerLevel);
  const decision = str(d.decision) ?? str(d.verdict);
  return {
    score: num(d.riskScore) ?? num(d.rugScore) ?? num(d.score),
    level,
    decision,
    degraded: d.degraded === true || level === "unknown" || decision === "unknown",
  };
}

/** Sort rank for severity levels (riskiest first); unknown ranks just under high. */
export function severityRank(level: string | null | undefined): number {
  switch (level) {
    case "critical": return 0;
    case "high": return 1;
    case "unknown": return 2; // couldn't assess → treat as elevated, not safe
    case "medium": return 3;
    case "low": return 4;
    default: return 5;
  }
}

// ---- Shared upstream shapes (the fields composites read off tokenRisk) ----

export interface TokenSecurity {
  isHoneypot?: boolean;
  buyTaxPct?: number | null;
  sellTaxPct?: number | null;
  transferPausable?: boolean;
  creatorAddress?: string | null;
  creatorPct?: number | null;
  holderCount?: number | null;
}

export interface TokenRiskResult {
  address?: string;
  riskScore?: number;
  riskLevel?: string;
  flags?: string[];
  ownership?: { owner?: string | null; renounced?: boolean | null };
  security?: TokenSecurity | null;
  /** false → the security feed (honeypot/tax/holders) was NOT consulted this call. */
  securityChecked?: boolean;
  degraded?: boolean;
  sources?: string[];
  /** Admin flags demoted to context because the token is established (token-risk 1.3+). */
  contextFlags?: string[];
  established?: { established: boolean; holders: number | null; liquidityUsd: number | null; basis: string } | null;
}

/** Did tokenRisk actually consult the security feed? Tolerant of older outputs. */
export function securityChecked(risk: TokenRiskResult | null | undefined): boolean {
  if (!risk) return false;
  return risk.securityChecked ?? (Array.isArray(risk.sources) && risk.sources.includes("goplus"));
}
