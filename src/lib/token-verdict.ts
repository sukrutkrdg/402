/**
 * token-verdict — the one call an agent makes before it buys a Base token.
 *
 * The catalogue already has the deepest pre-trade stack in x402 (token-risk,
 * sellability, owner-powers, dump-risk, b20-gate, deployer-rep — composed by
 * pre-trade-bundle). But depth is not what an agent polls: it wants ONE answer,
 * fast, in a shape it can branch on. This distils the whole composite to a single
 * verdict — SAFE / CAUTION / AVOID — with the reasons behind it, a confidence, a
 * max safe size and a shareable card. Same engine, one decision.
 *
 * Billing follows the bundle underneath: the composite's receipt is passed
 * through unchanged, so a degraded read (a gating check that could not run) is a
 * refusal here too — refundable, never a false "SAFE".
 */

import "server-only";
import { signedCardUrl } from "./verdict-card";
import { getAddress } from "viem";
import { preTradeBundle } from "./pre-trade-bundle";
import { getSiteUrl } from "./config";

type Verdict = "SAFE" | "CAUTION" | "AVOID" | "UNKNOWN";

const FROM_DECISION: Record<string, Verdict> = { GO: "SAFE", HOLD: "CAUTION", STOP: "AVOID" };

const HEADLINE: Record<Verdict, string> = {
  SAFE: "Looks clean — every applicable pre-trade check passed.",
  CAUTION: "Tradeable, but with real risks — size down and stay exit-ready.",
  AVOID: "Do not trade — a terminal flag is set (honeypot, seize/freeze, or critical owner power).",
  UNKNOWN: "Not verified — one or more safety checks could not run. Re-check before trading.",
};

export async function tokenVerdict(params: Record<string, string>) {
  const raw = (params.address || params.token || "").trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(raw)) throw new Error("Provide a valid 0x… Base token address (address=)");
  const address = getAddress(raw);

  // Reuse the composite (the FUNCTION, not the paid endpoint — no double charge).
  const b = await preTradeBundle(params);

  const verdict: Verdict =
    b.decision === "STOP" ? "AVOID" : b.degraded ? "UNKNOWN" : FROM_DECISION[b.decision] ?? "UNKNOWN";
  const confidence = b.receipt?.confidence?.band ?? "low";
  // UNKNOWN names the checks that could not run: "came back clean" would be
  // false there, and it is the line an integrator shows its user.
  const notVerified = b.unverified
    .filter((u) => u.gating)
    .map((u) => `[${u.check}] not verified: ${u.reason}`);
  const reasons =
    b.observedRisks.length > 0
      ? [...b.observedRisks, ...(verdict === "UNKNOWN" ? notVerified : [])].slice(0, 4)
      : verdict === "UNKNOWN"
        ? notVerified.length > 0
          ? notVerified.slice(0, 4)
          : ["One or more safety checks could not run."]
        : b.positives.length > 0
          ? b.positives.slice(0, 3)
          : ["Every applicable safety check ran and came back clean."];
  const recommendedMaxSizeUsd =
    verdict === "UNKNOWN"
      ? null
      : typeof (b.sizing as { recommendedMaxSizeUsd?: unknown }).recommendedMaxSizeUsd === "number"
        ? ((b.sizing as { recommendedMaxSizeUsd: number }).recommendedMaxSizeUsd)
        : null;

  const short = `${address.slice(0, 6)}…${address.slice(-4)}`;
  const card = `${short} → ${verdict} (${confidence} confidence). ${reasons[0]}`;

  // A link to the shareable PNG of THIS verdict. The card route is a pure
  // renderer (it draws these params, never recomputes), so linking it is free.
  const cardUrl = signedCardUrl({ v: verdict, addr: address, conf: confidence, size: recommendedMaxSizeUsd, reason: reasons[0] });

  return {
    address,
    verdict, // SAFE | CAUTION | AVOID | UNKNOWN
    confidence, // high | medium | low
    headline: HEADLINE[verdict],
    reasons,
    recommendedMaxSizeUsd,
    /** The full composite, for agents that want the per-check detail. */
    detail: {
      decision: b.decision,
      checks: b.checks,
      observedRisks: b.observedRisks,
      positives: b.positives,
      sizing: b.sizing,
    },
    /** Launchpad factory and the pool's trading tax, when a known launchpad launched it. */
    ...("launchpad" in b && b.launchpad ? { launchpad: b.launchpad } : {}),
    /** A one-line, shareable summary. */
    card,
    /** A 1200×630 PNG of this verdict, ready to embed or post. */
    cardUrl,
    // Pass the composite's receipt through unchanged so the x402/credit rails
    // apply the SAME billing + refund-on-degraded semantics.
    receipt: b.receipt,
    checkedAt: new Date().toISOString(),
  };
}
