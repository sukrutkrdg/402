# Signal research notes

Date: 2026-12-13

## Goal

Strengthen direction A without turning it into a copy of a Web3 landing page or a generic dashboard template. The interface should make an agent payment feel inspectable: what was requested, what it cost, what was signed, and what came back.

## References reviewed

| Reference | Pattern worth keeping | Deliberately avoided |
| --- | --- | --- |
| Linear | Calm hierarchy, concise product narrative, one clear action per section | Issue-tracker styling and decorative product screenshots |
| Alchemy, Helius | Infrastructure confidence through capability grouping and operational proof | Unverified uptime or performance claims |
| Firecrawl, Browserbase | Endpoint-first organization and short paths from use case to call | Large card grids with interchangeable marketing copy |
| Resend, xmcp | Agent-native entry points: API, CLI, MCP, SDK and copyable commands | A developer-only page that hides the product's human value |
| Railway | A spatial model of connected services and explicit operational states | Turning the public homepage into a dense control panel |
| Nervos | One memorable protocol motion with a restrained palette | Continuous motion across every section |
| Basement / Geist | Precise typography and a strong editorial opening | Copying a studio's identity or experimental navigation |
| shadcn/ui blocks, Vercel starters | Accessible primitives and predictable implementation structure | A default admin-template appearance |
| x402.org | Protocol neutrality and direct explanation of the payment model | Treating a standard's documentation site as a visual identity |

Tailwind Plus template details and some inspiration galleries were not fully accessible. They were not used as visual references. Final checks use DOM measurements and computed colors rather than image-only claims.

## Synthesis for 402

1. **Quiet chrome, explicit signal.** Neutral surfaces and small mono labels leave room for prices, verdicts and hashes.
2. **Proof instead of promises.** The call ledger uses the real 0.03 USDC token-verdict price and follows request, 402, EIP-3009 signature, verdict and settlement proof.
3. **One signature visual.** Network Pulse is the single decorative motion. It is labelled illustrative, does not imply live traffic, and stops under reduced motion.
4. **Agent-native by default.** curl, MCP and TypeScript examples sit next to the components instead of being deferred to a separate developer story.
5. **Verdict meaning is data.** SAFE, CAUTION, AVOID, STOP and UNKNOWN keep their API values and canonical tones. A degraded or unmatched response becomes UNKNOWN rather than a false pass.
6. **No ornamental data.** Static catalog facts may be shown. Analytics disabled in production must not be replaced with invented counters, payment feeds or uptime numbers.

## Applied in this foundation

- Geist Sans / Geist Mono, semantic color tokens, accessible light and dark surfaces.
- Grouped Product / Agents / Developers navigation while preserving existing URLs.
- Shared buttons, cards, inputs, tabs, code blocks, stats, verdicts and four-step call ledger.
- Agent flow ordered as request, 402 + price, signature, verdict + settlement proof.
- Large color-coded verdict results with a secondary badge.
- Network Pulse with an explicit `Illustrative · demo` label and reduced-motion handling.
- Internal noindex design-system route and repeatable Playwright capture/contrast scripts.

The homepage composition is intentionally deferred to Phase 2. This phase establishes the primitives and validates them on the existing catalog, token check and agents pages.