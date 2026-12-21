/**
 * Two things a buyer needs before its first paid call, said where it looks.
 *
 * Reported by Maryan (PaidByBots / Sipiteno) after a paid sample on
 * 2026-12-21: each of these cost them one retry, and batch-risk was settled
 * twice because the first attempt went out with the wrong query parameter.
 *
 * 1. INPUT NAMES. The names were already published, but only where a generic
 *    x402 client does not look: the catalog (/.well-known/x402), llms.txt, and
 *    the bazaar discovery extension inside the challenge
 *    (`extensions.bazaar.info.input.queryParams` plus a JSON schema). A buyer
 *    reading the 402 body for "what do I send" found a sample and a price, and
 *    had to guess between ?token=, ?address= and ?tokenContract=. So the
 *    challenge body now carries a plain `input` block: each parameter's name,
 *    whether it is required, what it is, an example value, and one example URL
 *    that runs as-is. Body only — the payment requirements (and so what the
 *    facilitator verifies) are untouched.
 *
 * 2. AUTHORIZATION FIELD TYPES. In x402 v2 `exact` / EIP-3009 the signed
 *    authorization travels as JSON with `value`, `validAfter` and `validBefore`
 *    as decimal STRINGS and `nonce` as a 0x-prefixed 32-byte hex string — the
 *    shape @x402/evm builds (ExactEIP3009Payload). A hand-rolled payload with
 *    numbers there reaches our route, then the CDP facilitator rejects it at
 *    verify with a schema error that names a JSON path and not the fix. When a
 *    paid request comes back as a verify failure and its payload has that
 *    shape, the response now says what to change.
 *
 * Pure functions, no I/O: the route decides where they go.
 */

export interface ChallengeParam {
  name: string;
  label: string;
  required?: boolean;
}

export interface ChallengeInputService {
  id: string;
  params: ChallengeParam[];
}

export interface ChallengeInput {
  method: "GET";
  /** One entry per query parameter, in declaration order. */
  params: Array<{ name: string; required: boolean; description: string; example?: string }>;
  /** A URL that runs as-is (only when every required parameter has an example). */
  exampleUrl?: string;
  note: string;
}

/**
 * The `input` block for a 402 body.
 *
 * `examples` is the same example input the bazaar extension advertises (see
 * exampleInputFor), so the two can never name different parameters.
 */
/** Parameters that switch a safety check off or widen a policy: listed, never pre-filled. */
const OPT_OUT = /^allow/i;

export function challengeInputFor(
  service: ChallengeInputService,
  site: string,
  examples?: Record<string, string>,
): ChallengeInput {
  const base = `${site.replace(/\/$/, "")}/api/x402/${service.id}`;
  if (service.params.length === 0) {
    return { method: "GET", params: [], exampleUrl: base, note: "This endpoint takes no parameters." };
  }
  const params = service.params.map((p) => {
    const example = examples?.[p.name];
    return {
      name: p.name,
      required: Boolean(p.required),
      description: p.label,
      ...(example && !OPT_OUT.test(p.name) ? { example } : {}),
    };
  });
  const runnable = params.every((p) => !p.required || p.example);
  let exampleUrl: string | undefined;
  if (runnable) {
    const qs = new URLSearchParams();
    // Never put a safety opt-out (allowMutableSellControls…) in a URL agents copy as-is.
    for (const p of params) if (p.example && !OPT_OUT.test(p.name)) qs.set(p.name, p.example);
    const q = qs.toString();
    exampleUrl = q ? `${base}?${q}` : base;
  }
  const required = params.filter((p) => p.required).map((p) => `?${p.name}=`);
  return {
    method: "GET",
    params,
    ...(exampleUrl ? { exampleUrl } : {}),
    note:
      (required.length > 0
        ? `Send ${required.join(" and ")} in the query string (exact name${required.length > 1 ? "s" : ""}). `
        : "All parameters are optional. ") +
      "A call rejected as bad input answers with a 4xx status and is not charged (settlement happens only on a success). POST with the same names in a JSON body also works.",
  };
}

/** One line for llms.txt and the hint below: the field types CDP verify expects. */
export const EIP3009_PAYLOAD_FORMAT =
  "x402 v2 exact/EIP-3009 payload: authorization.value, validAfter and validBefore are decimal STRINGS (e.g. \"0\", \"1767225600\", \"30000\"), nonce is a 0x-prefixed 32-byte hex string (lowercase, as @x402/evm writes it). Numbers there pass our route but the CDP facilitator rejects them at verify with a schema error. @x402/fetch and @x402/evm build this shape for you.";

const NONCE_RE = /^0x[0-9a-fA-F]{64}$/;

/**
 * Look at a payment header that just failed verification and, when the
 * authorization has the wrong field types, say which fields and what they
 * should be. Returns null when the payload looks well-formed or cannot be read,
 * so a failure that has some other cause keeps the facilitator's own error.
 *
 * Accepts the v2 `payment-signature` and the v1 `x-payment` header: both are
 * base64 JSON with the authorization at `payload.authorization`.
 */
export function paymentPayloadHint(rawHeader: string | null | undefined): string | null {
  if (!rawHeader) return null;
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(rawHeader, "base64").toString("utf8"));
  } catch {
    return null;
  }
  const auth = (decoded as { payload?: { authorization?: Record<string, unknown> } } | null)?.payload?.authorization;
  if (!auth || typeof auth !== "object" || Array.isArray(auth)) return null;

  const problems: string[] = [];
  for (const f of ["value", "validAfter", "validBefore"] as const) {
    const v = auth[f];
    if (v === undefined) continue;
    if (typeof v === "number") problems.push(`${f} is a number, send it as a string ("${String(v)}")`);
    else if (typeof v !== "string") problems.push(`${f} must be a decimal integer string`);
    else if (!/^\d+$/.test(v)) problems.push(`${f} must be a decimal integer string`);
  }
  const n = auth.nonce;
  if (n !== undefined) {
    if (typeof n !== "string") problems.push("nonce must be a 0x-prefixed 32-byte hex string");
    else if (!NONCE_RE.test(n)) problems.push("nonce must be a 0x-prefixed 32-byte (64 hex characters) string");
  }
  if (problems.length === 0) return null;
  return `Payment payload format: ${problems.join("; ")}. ${EIP3009_PAYLOAD_FORMAT} Nothing was charged.`;
}
