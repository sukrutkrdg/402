/**
 * Machine-readable service catalog for discovery.
 *
 * This is how agents / indexers / x402 directories find what we sell and how to
 * pay: every paid endpoint, its price, its x402 URL, and its input schema — as
 * JSON. Also served at /.well-known/x402 via a rewrite.
 */

import { mppOn, tempoFunding, tempoNetwork } from "@/lib/mpp-info";
import { SERVICES } from "@/lib/services";
import { getConfig, getSiteUrl, isSolanaPaymentsEnabled, SOLANA_NETWORK, SOLANA_USDC, getSolanaPayTo } from "@/lib/config";
import { POLICY_VERSION } from "@/lib/envelope";
import { exampleInputFor } from "@/lib/discovery-examples";
import { nearFunding } from "@/lib/near-funding";
import { ethCreditsOn, ethFunding, ETH_NETWORK } from "@/lib/eth-credits";
import { tagsFor } from "@/lib/tags";

// Checks that carry the FULL decision receipt (confidence/refusal/refund), vs the
// baseline (inputHash + policyVersion) every other paid service carries.
const VERDICT_CHECKS = ["token-risk", "rug-score", "sellability", "pre-trade-gate", "b20-safety", "sanctions", "sanctions-name", "email-verify", "domain-check", "counterparty-check", "address-trust"];

export const dynamic = "force-dynamic";

export function GET() {
  const cfg = getConfig();
  const SITE_URL = getSiteUrl();
  const tempo = tempoNetwork(SITE_URL, cfg.payTo);
  return Response.json(
    {
    name: "x402 Bazaar",
    description:
      `Guarded swaps for AI agents — safe-swap (Base + 13 more EVM chains), sol-safe-swap, stock-safe-swap (tokenized stocks & ETFs, pay USDC or ETH), stable-swap and near-swap (cross-chain) return a transaction only after the token and the route pass checks; a refused swap is not charged. Plus a pay-per-call API marketplace & data feeds for agents on Base, Arbitrum, Ethereum, Optimism, BNB Chain, Polygon, Avalanche, Linea, Unichain, Sonic, Scroll, Berachain, World Chain, Robinhood, NEAR and Solana — fresh-launch feeds (Base & Solana new-pairs and safe-launches, delta-pollable via ?since=<cursor> for a tight sniper loop), ERC-20 and SPL token safety, wallet intel, swaps and AI reports. Call any endpoint over HTTP; pay a USDC micro-payment via x402 on Base or Solana${mppOn() ? ", in USDC.e on Tempo via MPP" : ""}, or with a credit token bought from NEAR (no keys, no accounts). Payments on Base are attributed onchain with Builder Codes.`,
    x402Version: 2,
    protocol: "x402",
    network: "eip155:8453",
    asset: "USDC",
    // Every payment rail an agent can use, so Base, Solana AND NEAR agents all
    // see a path. Base + Solana settle directly via x402 (the challenge's
    // accepts[] carries both); NEAR agents fund a prepaid credit token from NEAR
    // and call with x-credit-token — no Base/Solana wallet needed.
    networks: [
      // payTo here lets an agent compare it with the 402 challenge before it signs
      // (same address as accepts[].payTo for eip155:8453).
      { chain: "Base", network: "eip155:8453", asset: "USDC", ...(cfg.payTo ? { payTo: cfg.payTo } : {}), settlement: "x402-exact" },
      ...(isSolanaPaymentsEnabled()
        ? [{ chain: "Solana", network: SOLANA_NETWORK, asset: SOLANA_USDC, payTo: getSolanaPayTo(), settlement: "x402-exact" }]
        : []),
      ...(tempo ? [tempo] : []),
      ...(ethCreditsOn()
        ? [{
            chain: "Ethereum",
            network: ETH_NETWORK,
            asset: "USDC",
            ...(cfg.payTo ? { payTo: cfg.payTo } : {}),
            settlement: "credits",
            note: "Send one plain USDC transfer on Ethereum mainnet (see payment.ethereum) to claim an x-credit-token — then call any endpoint with no gas and no per-call signature.",
          }]
        : []),
      { chain: "NEAR", settlement: "credits", note: "Fund a prepaid credit token from NEAR (see payment.near), then send x-credit-token on any endpoint — no Base/Solana wallet needed." },
    ],
    builderCode: cfg.appBuilderCode,
    baseUrl: SITE_URL,
    docs: `${SITE_URL}/agents`,
    // `networks` above are payment rails; the chains served (safe-swap, token-verdict) and the symbols each accepts are here.
    chains: `${SITE_URL}/api/chains`,
    // Every parameter below is a query-string parameter of a GET; said once here
    // rather than on each of ~600 parameters (see MANIFEST_BUDGET_BYTES).
    parameterLocation: "query",
    // How to pay, and what each status means — so an agent handles non-200s.
    payment: {
      how: "GET the endpoint; on 402 read the accepts[] (price, payTo, asset, network), pay a USDC micro-payment via x402, and retry with the PAYMENT-SIGNATURE header (x402 v2; the legacy x-payment header is also accepted). Libraries (@x402/fetch) do this automatically.",
      freeTier: "1 free call per service per day per IP (full result) — ASK for it with ?free=1 or the header x-402-free: 1; a request without that flag returns the 402 challenge. After the daily call is used the same flag returns a preview (headline only) with an 'unlock' message. Services with freeTier:false (AI/metered) are always paid.",
      credits: "Prepaid alternative: one x402 settlement on /api/x402/buy-credits (tier=0.25|1|5|20|50|100|250 USD; bigger packs carry a bigger bonus — $5 +10%, $20 +20%, $50 +30%, $100 +40%, $250 +50%, so a high-frequency agent's effective per-call price falls as it commits) returns a bearer creditToken (shown once). Send it as the x-credit-token header on any paid call — the price is debited from your balance, no per-call signature or settlement. Responses carry paidVia:'credits', creditBalanceUsd, and the x-credit-balance header (cents). Balance lasts 180 days.",
      // Other ways to fund the same payment; the challenge above is unchanged.
      ...(ethCreditsOn() ? { ethereum: ethFunding(SITE_URL, cfg.payTo) } : {}),
      near: nearFunding(SITE_URL),
      ...(mppOn() ? { tempo: tempoFunding(SITE_URL) } : {}),
    },
    errors: {
      "200": "Success — full result (paid or free call), or a preview when the free tier is used up (preview:true).",
      "400": "Bad input (e.g. missing/invalid address). You were NOT charged.",
      "402": "Payment required — pay per accepts[] and retry with PAYMENT-SIGNATURE (or legacy x-payment). The body may include a 'sample' (preview of a recent real response), 'freeCall' and 'noWalletNeeded' hints. With an x-credit-token, a 402 means the balance is too low (body has balanceUsd + topUp).",
      "429": "Rate limited — back off and retry after the retry-after header.",
      "502": "Upstream data provider failed. You were NOT charged; retry later.",
    },
    // Extra fields an agent may see in paid responses (all optional):
    responseFields: {
      sinceLastCheck: "token-risk / rug-score: how the score moved since this token was last checked from your network.",
      receipt: "Every PAID response carries a decision receipt — see the decisionReceipt block for its schema. It's how you verify decision quality and route work here by default.",
      upgrade: "a discounted follow-up offer (e.g. paying token-risk earns ai-token-report at $0.05 for 1h on the same token).",
      paidVia: "'credits' when the call was debited from a prepaid balance instead of an x402 settlement.",
    },
    // Machine-readable decision-receipt contract — so an agent can trust decision
    // QUALITY (not just payment success) and route work here by default.
    decisionReceipt: {
      description:
        "Every paid response carries a `receipt`: a machine-verifiable record of what was evaluated, under which logic, and how sure the answer is. Present on x402-settled and x-credit-token calls; omitted on free-tier previews.",
      fields: {
        endpoint: "the check that produced this verdict (e.g. token-risk)",
        inputHash: "sha256: + 32 hex of the canonical {endpoint+inputs}; addresses lowercased, keys sorted, so identical inputs hash identically — dedupe/cache/provenance",
        policyVersion: "endpoint@semver of the decision logic; bumped when scoring/rules change so you can detect policy drift between calls",
        decision: "GO | HOLD | STOP | REFUSE (verdict checks only); REFUSE = a non-decision, see confidence/refusal",
        confidence: "{ band: high|medium|low, basis } — low when our core feed was unavailable, medium when secondary signals were missing, high when every input was consulted (verdict checks)",
        refusal: "{ reason, missing } | null — structured non-decision; null on a real verdict (verdict checks)",
        refundable: "boolean — whether this call qualifies for a refund (a refusal is never billed, on either payment path) (verdict checks)",
        refundRule: "the enforced rule: a refusal (confidence=low, core feed down) is auto-refunded on the credit path, and returned as 502 on the x402 path so the payment never settles; both stamp x-refunded:true. Full-confidence verdicts are final (verdict checks)",
      },
      tiers: {
        full: { services: VERDICT_CHECKS, carries: ["endpoint", "inputHash", "policyVersion", "decision", "confidence", "refusal", "refundable", "refundRule"] },
        baseline: { services: "every other paid service", carries: ["endpoint", "inputHash", "policyVersion"] },
      },
      refund: {
        rule: "refusal (core feed unavailable) is never billed",
        credits: "the debit is auto-refunded; 200 with paidVia:'credits-refunded'",
        x402: "returned as HTTP 502 so the payment is never settled; body carries paidVia:'not-settled' and the full receipt",
        header: "x-refunded: true",
      },
      policyVersions: POLICY_VERSION,
      docs: "https://github.com/sukrutkrdg/402/blob/main/docs/decision-receipt.md",
    },
    // The x402 discovery draft's list: one entry per paid endpoint with `url`
    // and `method`. Discovery crawlers (SealKeeper among them) read this, not
    // `services`, to find our 402 challenges. `services` below stays the full
    // record for agents.
    resources: SERVICES.filter((s) => !s.hidden).map((s) => ({
      url: `${SITE_URL}/api/x402/${s.id}`,
      method: "GET",
      price: s.price,
    })),
    services: SERVICES.filter((s) => !s.hidden).map((s) => ({
      id: s.id,
      name: s.name,
      description: s.tagline || s.description,
      category: s.category,
      // Six are enough to classify; the full list is on /api/llms and the service page.
      tags: tagsFor(s).slice(0, 6),
      requiresAI: s.category === "AI",
      price: s.price,
      // Whether the daily free trial applies — AI/metered services never serve free.
      freeTier: s.category !== "AI" && !s.noFreeTier,
      // buy-credits actually charges the chosen tier, not the listed base price.
      ...(s.id === "buy-credits" ? { tiers: { "0.25": "$0.25", "1": "$1.00", "5": "$5.00 (+10% bonus)", "20": "$20.00 (+20% bonus)", "50": "$50.00 (+30% bonus)", "100": "$100.00 (+40% bonus)", "250": "$250.00 (+50% bonus)" } } : {}),
      method: "GET",
      x402: true,
      endpoint: `${SITE_URL}/api/x402/${s.id}`,
      input: (() => {
        /**
         * The example has to be a value an agent can send, not the hint a human
         * reads above an input box.
         *
         * This published `p.placeholder` — our UI copy — so 107 of the 159
         * required parameters here advertised things like
         * `"0x… token address"`. An agent that discovers us through this
         * document (and `/.well-known/x402` rewrites to it, so most do) has no
         * way to construct a valid call from that: it either invents an address
         * or gets `400 Provide a valid 0x… address` and leaves. Measured on
         * 2026-09-14 by paying for a credit pack and trying to spend it from
         * the catalogue alone — 52 of 159 parameters were runnable.
         *
         * `exampleInputFor` already derives real values from each parameter's
         * label, and the keepalive settles against them daily, so the values
         * were sitting one import away the whole time. Its own header describes
         * this exact defect and fixes it — for the discovery payload and the
         * 402 body. This surface was left behind.
         *
         * A parameter we hold no real value for gets no `example`. Its
         * placeholder used to stand in, and an agent copying the examples sent
         * `payment=0x… 32-byte hash` and `days=30 (max 90)` (seen on our own
         * paid sweep, 2026-10-17). The shape is kept, labelled as a hint.
         */
        const runnable = exampleInputFor(s) ?? {};
        return Object.fromEntries(
          s.params.map((p) => [
            p.name,
            {
              type: "string",
              required: Boolean(p.required),
              description: p.label,
              example: runnable[p.name],
              ...(runnable[p.name] === undefined && p.placeholder ? { hint: p.placeholder } : {}),
            },
          ]),
        );
      })(),
    })),
    // First-party partner services (same owner, separate host) — listed so
    // agents discovering the Bazaar also find them; they settle via x402 too.
    partners: [
      {
        name: "Warden",
        description:
          "Pre-execution security for agents on Base: token/address/tx risk verdicts (block/review/clear), calldata decode + simulation. x402-paid guard API + free-tier firewall keys.",
        baseUrl: "https://warden402.xyz",
        catalog: "https://warden402.xyz/.well-known/x402",
        x402: true,
        network: "eip155:8453",
      },
    ],
    },
    {
      headers: {
        "cache-control": "public, max-age=300",
        "access-control-allow-origin": "*",
      },
    },
  );
}
