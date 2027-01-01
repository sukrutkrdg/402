# x402 Bazaar — Pre-Sign Swap Guard, B20/Equity Safety & Spend Firewall for AI Agents on Base (+ 15 Chains)

[![Open Source: MIT](https://img.shields.io/badge/open%20source-MIT-0052FF)](LICENSE)
[![Built on Base](https://img.shields.io/badge/built%20on-Base-0052FF)](https://base.org)
[![x402](https://img.shields.io/badge/x402-pay--per--call-0052FF)](https://docs.cdp.coinbase.com/x402)
[![ERC-8021](https://img.shields.io/badge/ERC--8021-Builder%20Codes-0052FF)](https://402.com.tr/dashboard)
[![Verdict record: since 25 Dec 2026](https://img.shields.io/badge/verdict%20record-since%2025%20Dec%202026-lightgrey)](https://402.com.tr/accuracy)

**Non-custodial pre-signature security & guarded execution for autonomous AI wallets.** Before an agent wallet on **Base** (or Ethereum, Arbitrum, Optimism, Solana, and 11 more chains) signs a trade, **x402 Bazaar** checks the token, enforces caller/fleet policy, runs a **stateful `eth_simulateV1` EVM bundle simulation** (`[approve → swap → post-buy transfer probe]`), and decodes the router calldata (**0x AllowanceHolder**, **LCX Liberty DEX**, **LiFi**, **Jupiter**):

- **`GO`** returns a verified unsigned transaction + an atomic **EIP-5792 `wallet_sendCalls` Smart Wallet batch** (`erc5792Batch`, carrying **ERC-8021 Builder Code `bc_pa0gqlv1`**) + an **Ed25519-signed decision receipt** ([`/.well-known/402-signing-key.json`](https://402.com.tr/.well-known/402-signing-key.json)).
- **`STOP`** names the exact failed rule with `transaction: null` — nothing to sign, $0 lost, and degraded upstream reads are automatically refunded.
- **Fleet Spend & Trade Firewall (`/fleet`):** Fund once (via Base x402, signature-free Ethereum mainnet USDC/USDT pre-orders at [`/credits/ethereum`](https://402.com.tr/credits/ethereum), or NEAR), issue per-agent child tokens with atomic UTC daily/hourly spend caps and immutable `swapPolicy` rules, and refund unused paid principal on-chain to the original paying `0x…` wallet ([`/api/credits/refund`](https://402.com.tr/api/credits/refund)).
- **Public verdict record (`/accuracy`), started 25 December 2026:** paid token verdicts, and a small daily sample of our own chosen by a published rule, are recorded with an Ed25519-signed timestamp and measured again 1, 7 and 30 days later (AVOID also after 12 hours). The sample is still small, so it does not show how accurate the verdicts are yet — [402.com.tr/accuracy](https://402.com.tr/accuracy) · [B2B Wallet Partner Kit](https://402.com.tr/partners).

Install via **MCP** ([`npx -y x402-bazaar-mcp`](https://www.npmjs.com/package/x402-bazaar-mcp)), **Coinbase AgentKit** ([`x402-bazaar-agentkit`](https://www.npmjs.com/package/x402-bazaar-agentkit) / [`coinbase/agentkit#1661`](https://github.com/coinbase/agentkit/pull/1661)), **Python SDK** (`sdk/python`), **LangChain**, **ElizaOS**, or plain HTTP over **x402**.
288 public services ([live catalogue](https://402.com.tr/api/catalog) is the source of truth) — token safety,
a 30-tool B20 protection suite incl. real-time seizure alerts and cover for all of Coinbase's
tokenized equities, Cobalt coverage (validity/conditional swaps, composite policies, scheduled
multiplier), a full x402 agent-trust suite (seller & payer reputation, Know-Your-Agent identity,
pre-pay screening, wallet drain-surface, MEV/sandwich guard), address-poisoning and
sanctioned-exposure (OFAC taint-by-association) forensics, pre-trade price-impact
(how much your size moves the pool) and dump-risk (exit-liquidity: can the pool
absorb the big holders), owner-powers (the latent rug surface — what the owner can
still do to you after you buy), supply-inflation (is the token quietly minting,
and how fast), activity-trend (adoption trajectory — growing or quietly dying),
perp-funding (futures funding/basis/OI — the spot-vs-perp decision data),
funding-radar (market-wide crowded longs/shorts — squeeze-setup scanner),
tokenized-stock-price (live onchain price & liquidity of every tokenized stock),
market-pulse (trading-grade mood + attention + leverage), x402 market intelligence,
stablecoin-peg monitoring, wallet intelligence, OFAC screening, AI-written reports — sold to AI
agents and humans over
[**x402**](https://docs.cdp.coinbase.com/x402), settled in USDC via the Coinbase CDP facilitator,
with onchain attribution via [**Builder Codes**](https://docs.cdp.coinbase.com/x402/core-concepts/builder-codes)
(ERC-8021 Schema 2). Listed in the CDP x402 discovery index; consumable via MCP
([`x402-bazaar-mcp`](https://www.npmjs.com/package/x402-bazaar-mcp)), plain HTTP, or the Farcaster/Base App mini-app.

One Next.js app plays all three roles in the x402 flow:

| Role | Builder Code | Where |
|------|--------------|-------|
| **Seller** (resource server) | `a` (app) | `src/app/api/x402/[service]/route.ts` |
| **Buyer** (client) | `s` (service) | `src/app/api/buy/route.ts` |
| **Facilitator** (Coinbase CDP) | `w` = `cdp_facil` | settles + writes the calldata suffix |

## 402 Guard: a local signer for AI agents

[`402-guard`](guard/README.md) runs on your own computer, holds the agent's wallet key and signs only what your policy
allows. Requests over a limit wait for you; anything else is refused. 14 EVM chains, X Layer (payments only) and Solana.
Version 0.4, no outside audit yet.

```
npm install -g 402-guard
402-guard try
```

Guide: [402.com.tr/guard](https://402.com.tr/guard)

## What it does

- **Marketplace** (`/`): every service is a real x402-protected, pay-per-call endpoint — pay from your own
  browser wallet (or the server buyer), a USDC micro-payment settles on Base, you get the data +
  the settlement tx. Safety responses include an auditable pre-spend `receipt` (GO/HOLD/STOP).
- **B20 protection suite**: 30 tools reading Base's native-token precompiles — freeze/seize risk,
  "when did it turn seizable", real-time PolicyUpdated alerts (CDP webhooks), launch radar.
- **Tokenized equities**: Coinbase's tokenized stocks are B20 Asset tokens, so the same reads cover
  them. `b20_safety` tells a real issuance apart from a token merely wearing an equity ticker, by
  checking who administers the transfer policy on chain — not by consulting a list of addresses.
  That recognises all of them (AAPLc, AMZNc, GOOGLc, METAc, NVDAc, TSLAc, MSTRc, COINc … the
  roster has grown from the original 13 as Coinbase keeps issuing more) with no per-token configuration, and the
  next the day it is issued — the operator anchor needs no list. It also
  reports holder-eligibility gating and gated mint as the regulated shape they are, rather than
  scoring a compliant issuer as dangerous. A daily watcher records corporate actions, and caught the
  first one any of them has ever had: on 14 September 2026 GOOGLc's multiplier moved
  `1.0 → 1.000377118676784179` in block 51310619 while `balanceOf` for the largest holder — Uniswap
  V4's PoolManager — returned `49170507575` on both sides of it, and `totalSupply` did not move
  either. The entitlement changed; the number every contract and wallet reads did not. That is the
  whole case for `stock-position`, and it is now evidenced on the real assets rather than a test
  token.
- **Protect wallet** (`/app?mode=wallet`): scan approvals, revoke the risky ones **gas-free**
  (sponsored via CDP Paymaster; one-signature Revoke All on smart wallets).
- **Attribution dashboard** (`/dashboard`): paste any Base settlement tx hash; we read its calldata
  and decode the `a` / `w` / `s` Builder Codes straight from chain (no DB, no trust).
- **Workflows** (`/workflows`, `POST /api/workflows/run`): up to five paid services in one request,
  each step debited from a prepaid credit token exactly like a direct call; a failed step is
  refunded and nothing after a failure or a STOP decision is called or charged. `/terminal` runs the
  same endpoints from a command line in the browser.
- **Fleet** (`/fleet`, `/api/credits/fleet`): child credit tokens that spend from one balance under a
  daily cap, optional hourly cap (so a stuck loop cannot burn the day in minutes), per-call maximum
  and service allowlist, with a pause switch that applies on the next call. Limits can be changed in
  place without reissuing the token. Nothing new is minted.
- **Radar** (`/radar`, `/api/radar`) and a live event stream (`/api/events/live`): cross-DEX spreads
  for liquid Base tokens and alerts that actually fired — recorded events only.
- **Leaderboard** (`/leaderboard`): services ranked by paid calls from outside payers, our own
  purchases excluded, counts only.
- **Alerts**: price and rug (liquidity-pull) monitors checked every 30 minutes; webhook deliveries
  are HMAC-signed and retried.

## Trade: check, then swap (verified on-chain)

Agents and people can trade through us end to end. Funds never pass through us: the
answer is a transaction the caller's own wallet signs, and only after every check passed.

| Endpoint | Price | What it does |
|---|---|---|
| [`safe-swap`](https://402.com.tr/api/x402/safe-swap) | $0.04 | Base. token-verdict on the token you buy, a refusal if its owner can still block selling (raisable tax, pause, blacklist), your rules (`minVerdict`, `maxTradeUsd`, `maxSlippageBps`, `allowTokens`), then the better of **0x** and **[LCX Liberty DEX](https://www.lcx.com)** with the transaction guarded: known router, exact sell amount, payout to your own wallet, no stray ETH. GO carries a ready-to-sign transaction, STOP names the failed rule. Ed25519-signed. |
| [`sol-safe-swap`](https://402.com.tr/api/x402/sol-safe-swap) | $0.04 | Solana. The same check, a Jupiter route, the transaction decoded and checked. |
| [`arb-safe-swap`](https://402.com.tr/api/x402/arb-safe-swap) | $0.04 | Arbitrum. The same check and policy, the better of 0x and LCX Liberty DEX on chain 42161, the transaction guarded. |
| [`eth-safe-swap`](https://402.com.tr/api/x402/eth-safe-swap) | $0.04 | Ethereum. The same check and policy, the better of 0x and LCX Liberty DEX on chain 1, the transaction guarded. Token verdict alone: `eth-token-verdict` ($0.03). |
| [`op-safe-swap`](https://402.com.tr/api/x402/op-safe-swap) | $0.04 | Optimism. The same check and policy, the better of 0x and LCX Liberty DEX on chain 10, the transaction guarded. Token verdict alone: `op-token-verdict` ($0.03). |
| [`bsc-safe-swap`](https://402.com.tr/api/x402/bsc-safe-swap) | $0.04 | BNB Chain. The same check and policy, 0x on chain 56, the transaction guarded. Token verdict alone: `bsc-token-verdict` ($0.03). |
| [`polygon-safe-swap`](https://402.com.tr/api/x402/polygon-safe-swap) | $0.04 | Polygon. The same check and policy, 0x on chain 137, the transaction guarded. Token verdict alone: `polygon-token-verdict` ($0.03). |
| [`avax-safe-swap`](https://402.com.tr/api/x402/avax-safe-swap) | $0.04 | Avalanche. The same check and policy, 0x on chain 43114, the transaction guarded. Token verdict alone: `avax-token-verdict` ($0.03). |
| [`linea-safe-swap`](https://402.com.tr/api/x402/linea-safe-swap) | $0.04 | Linea. The same check and policy, 0x on chain 59144, the transaction guarded. Token verdict alone: `linea-token-verdict` ($0.03). |
| [`unichain-safe-swap`](https://402.com.tr/api/x402/unichain-safe-swap) | $0.04 | Unichain. The same check and policy, 0x on chain 130, the transaction guarded. Token verdict alone: `unichain-token-verdict` ($0.03). |
| [`sonic-safe-swap`](https://402.com.tr/api/x402/sonic-safe-swap) | $0.04 | Sonic. The same check and policy, 0x on chain 146, the transaction guarded. Token verdict alone: `sonic-token-verdict` ($0.03). |
| [`scroll-safe-swap`](https://402.com.tr/api/x402/scroll-safe-swap) | $0.04 | Scroll. The same check and policy, 0x on chain 534352, the transaction guarded. Token verdict alone: `scroll-token-verdict` ($0.03). |
| [`bera-safe-swap`](https://402.com.tr/api/x402/bera-safe-swap) | $0.04 | Berachain. The same check and policy, 0x on chain 80094, the transaction guarded. Token verdict alone: `bera-token-verdict` ($0.03). |
| [`world-safe-swap`](https://402.com.tr/api/x402/world-safe-swap) | $0.04 | World Chain. The same check and policy, 0x on chain 480, the transaction guarded. Token verdict alone: `world-token-verdict` ($0.03). |
| [`rh-safe-swap`](https://402.com.tr/api/x402/rh-safe-swap) | $0.04 | Robinhood Chain. The same check and policy, 0x on chain 4663, the transaction guarded (ETH, WETH, USDG, USDe and any token GoPlus covers; Stock Tokens are not routed). Token verdict alone: `rh-token-verdict` ($0.03), which also flags fake USDG. |
| [`stock-safe-swap`](https://402.com.tr/api/x402/stock-safe-swap) | $0.05 | Base. Buy or sell a **Coinbase tokenized stock or iShares ETF** (NVDA, AAPL, GOOGL, IVV, IQQ, SOXX…). Requires `notUsPerson=1`, refuses requests from the US, then: stock checks GO (real Coinbase issuance, transfers open, your wallet may hold it), price within 1% of the reference (Chainlink, else NAV), the route's guaranteed minimum inside the stop band (or your own `limitPrice` / `maxPremiumBps`), **no trade while a corporate action has frozen the reference** (Base's B20 rule: never settle against a frozen feed), and a LiFi transaction that only goes to the LiFi Diamond and pays only you. |
| [`stock-quote-check`](https://402.com.tr/api/x402/stock-quote-check) | $0.03 | Any route's stock quote against the reference price: OK / CAUTION / STOP (always STOP on a frozen reference). |
| [`stable-swap`](https://402.com.tr/api/x402/stable-swap) | $0.04 | Base or Solana. Stablecoin to stablecoin, or USD to EUR: refuses a leg that lost its peg, runs the safe-swap guard, and holds the worst fill to the fair rate (1:1, or the ECB rate) within `maxSpreadBps`. |
| [`stablecoin-accept-check`](https://402.com.tr/api/x402/stablecoin-accept-check) | $0.03 | Base. Before counting a stablecoin payment as received: real token, issuer blacklist, OFAC, peg, transfer landed. Solana twin: `sol-stablecoin-accept-check` ($0.03, USDC/USDT/PYUSD/USDG/EURC, issuer freeze on the payer's account). |
| [`stablecoin-peg`](https://402.com.tr/api/x402/stablecoin-peg) | $0.003 | 11 stablecoins on Base and Solana, deepest-pool price vs peg (EURC vs the euro). |

**Tested with real money.** These are our own tests with our own wallets, not outside customers or an audit:

- 17 Dec 2026 — first agent swap: 1 USDC → ETH on Base, 8/8 transaction checks, routed via LCX Liberty DEX
  ([tx](https://basescan.org/tx/0xf444f1dfe70df38dfb440d8ac44e52cc86ab61faf6d5279d404d51be5481d77a)).
  A honeypot in the same run got STOP, with nothing to sign.
- 18 Dec 2026 — first agent stock trade: 2 USDC → 0.0149084 NVDA on Base, 14/14 checks, +0.38% vs Chainlink
  ([approve](https://basescan.org/tx/0xaed866ae2fa7ca75e90acfc95b2e5d1fb51f3826c603bec59a44ebaf97bfa624),
  [trade](https://basescan.org/tx/0x3b3d18c025bde7a263e4aab66d34b133aac78c8cbb0f61b527a592e8e0ee8426)).
  Stocks without a live Base pool (AEO, AMC) got STOP.
- 24 Dec 2026 — agent-to-agent: a test agent bought `safe_swap` from our Virtuals ACP seller and executed it,
  2 USDC → ETH on Base through LCX Liberty DEX, GO 12/12 plus 6/6 local checks, Builder Code on-chain
  ([tx](https://basescan.org/tx/0xc052a4ae31974f5ecba58396d2fbc44fa3c163adb055a3fdb8be3824ed69d78c)).
- 278 of 278 paid services answered a real x402 payment in the 24 Dec 2026 sweep (`scripts/paid-sweep.mjs`, $9.45); 17 Dec: 249/250.

Reproduce them: `node scripts/agent-swap-test.mjs` and `node scripts/agent-stock-test.mjs` (dry run by default;
`--send` signs with your own `BUYER_PRIVATE_KEY`).

**In a browser:** [402.com.tr/swap](https://402.com.tr/swap) — Base swaps, a **Stocks** tab
([/swap?tab=stocks](https://402.com.tr/swap?tab=stocks), non-US only) and cross-chain swaps. Same checks,
your own wallet signs.

**Tokenized stocks today:** Coinbase's API lists 569 on Base (536 stocks, 21 ADRs, 12 ETFs; 247 minted so far,
24 Dec) and every one is recognised, but only the ones with a live DEX pool can be traded: on 18 Dec, 15 had over $50k of liquidity (NVDA, GOOGL, META, AAPL,
MSFT, ORCL, MCD…) and 13 between $5k and $50k (TSLA, AMZN…). The rest get STOP until a pool exists,
and are tradeable the day one opens, with no change on our side. Not offered to US persons. Not financial advice.

**For agent owners:** bind `swapPolicy` to a fleet credit token and that agent trades only through
safe-swap with your rules merged in (the stricter side wins); it cannot loosen them.

## Agents on NEAR

Agents from the NEAR ecosystem reach the same catalogue two ways; the x402 challenge itself stays Base-only.

- **Chain Signatures** — a NEAR account controls an EVM address and signs the standard x402 payment on Base.
- **NEAR Intents credits** (`ENABLE_NEAR_CREDITS=true`) — pay a credit pack with USDC, USDT or NEAR on NEAR
  (or any asset NEAR Intents routes). `POST /api/credits/near/quote` returns a deposit address; once the swap
  settles as USDC on Base at `PAY_TO_ADDRESS`, `GET /api/credits/near/status` returns the `x-credit-token`.
  Humans can do the same from [`/credits`](https://402.com.tr/credits). Plan and design: [`docs/near-plan.md`](docs/near-plan.md).
- **NEAR-native services** — `near-pre-trade-gate`, `near-token-safety`, `near-transfer-preflight`,
  `near-swap-quote`, `near-account`, `near-account-age` (provenance/Sybil — is this account or
  AI-Agent-Market agent a fresh throwaway?), `near-portfolio`, `near-wallet-activity`: the Base
  safety toolkit's counterparts for NEP-141 tokens and NEAR accounts, read live from the NEAR RPC,
  the NearBlocks indexer and NEAR Intents. Paid in USDC on Base like every other endpoint.

## Agents on Tempo

Every service except `buy-credits` is also sold at `https://402.com.tr/api/mpp/<service>` over
[MPP](https://mpp.dev) (Machine Payments Protocol): same parameters, same prices, paid in USDC.e on
Tempo (`eip155:4217`) with any MPP client, for example [`mppx`](https://www.npmjs.com/package/mppx).
The transfer is sent only after the service has answered, so errors and refusals are not charged.
Code: `src/app/api/mpp/[service]/route.ts`, `src/lib/mpp-pay.ts`. Env: `MPP_SECRET_KEY`.

## Use it from an agent framework

| Framework | Install | What you get |
|---|---|---|
| Any MCP client | `npx x402-bazaar-mcp`, or hosted at `https://402.com.tr/mcp` | Every service as a tool |
| Coinbase AgentKit | `npm i x402-bazaar-agentkit` | `x402BazaarActionProvider`: `token_verdict_check`, `safe_swap` (executes on Base and Arbitrum), `stock_safe_swap` (executes, non-US only; `limitPrice` / `maxPremiumBps`), `base_swap` (executed from the AgentKit wallet, every transaction checked before signing), `cross_chain_swap` |
| LangChain (Python) | `pip install langchain-x402bazaar` | `token_verdict`, `safe_swap` (Base, Arbitrum, Solana), `stock_safe_swap` (non-US only), `base_swap` (ready-to-sign), `cross_chain_swap` |
| CrewAI (Python) | `pip install crewai-x402bazaar` | `TokenVerdictTool`, `SafeSwapTool` (Base, Arbitrum, Solana), `StockSafeSwapTool` (non-US only), `BaseSwapTool` (ready-to-sign), `CrossChainSwapTool` |
| MetaMask Agent Wallet (`mm`) | `mm plugins install mm-plugin-x402-bazaar` ([setup](metamask/README.md)) | `mm bazaar check`: SAFE / CAUTION / AVOID before a buy, on 14 EVM chains and Solana. Asks for no wallet permission. MetaMask's plugin system is in beta |
| ElizaOS | `npm i @sukrutkrdg/plugin-x402-bazaar` | `x402BazaarPlugin`: the same five actions |

Check, then swap: every framework gets the pre-trade verdict and the swap in one install (the MetaMask plugin has the verdict only). Tokenized stocks (`stock_safe_swap`, non-US only) are in all three framework packages, on the hosted MCP and over plain HTTP. From 0.7.0 (24 Dec 2026) AgentKit, LangChain and CrewAI attach our Builder Code to every x402 payment they make (ERC-8021 `s`; needs `@x402/extensions` / `x402[extensions]`), verified on Base in [tx 0x4a87c54d…c5b2](https://basescan.org/tx/0x4a87c54dc235fca3c526245aecb72cffd5b7a9f77155f52a7873f7466ef6c5b2).
Source: [x402-bazaar-plugins](https://github.com/sukrutkrdg/x402-bazaar-plugins) (framework packages) and [`mcp/`](mcp).

## Plug into a trading agent (Coinbase for Agents & any MCP)

Coinbase for Agents can structure and place a trade from your chat — but its flow
goes *portfolio → view → buy research → compare → structure → execute* with **no
token-safety step**. For ETH that's fine; for any altcoin it's the step that
decides whether you're entering a trap. x402 Bazaar is that step.

MCP clients can run several servers at once, so add ours **alongside** Coinbase's
(`npx x402-bazaar-mcp`, or hosted `https://402.com.tr/mcp`). Then drop a safety
gate into the same chat, between "form a view" and "structure the trade":

> **Before we size this, call x402 Bazaar.** Run `pre-trade-gate`, `dump-risk` and
> `price-impact` on `<token>` for a `$<size>` buy. If `pre-trade-gate` returns STOP
> or `dump-risk` is an exit_trap, don't structure the trade — tell me why.

and before you send to a new address:

> Run x402 Bazaar `address-poisoning` (my wallet → this recipient) and
> `sanctioned-exposure` on the recipient. Only proceed if both are clear.

Each call is a USDC micro-payment on Base ($0.002–$0.10), pay-per-call, no
subscription — the cheap, agent-native complement to Nansen/Arkham/Glassnode for
the onchain-safety reads their flow doesn't make.

## How Builder Codes are wired

**Seller** declares the app code per route:

```ts
import { BUILDER_CODE, declareBuilderCodeExtension } from "@x402/extensions/builder-code";

extensions: { [BUILDER_CODE]: declareBuilderCodeExtension(appBuilderCode) }
```

**Buyer** attaches the client code (and auto-echoes the seller's `a`):

```ts
import { BuilderCodeClientExtension } from "@x402/extensions/builder-code";

client.registerExtension(new BuilderCodeClientExtension(clientBuilderCode));
```

**Our own transactions** carry it too: every swap we return (safe-swap, stock-safe-swap, stable-swap…), every approval and revoke on [402.com.tr/swap](https://402.com.tr/swap) and the wallet-protect screen, and the calldata from `safe-approve` / `revoke-builder` end in the ERC-8021 suffix for `bc_pa0gqlv1`. `/api/paymaster` strips it before its strict approve(spender, 0) check.

**Verification** reads it back from the chain:

```ts
import { parseBuilderCodeSuffixFromCalldata } from "@x402/extensions/builder-code";

const attribution = parseBuilderCodeSuffixFromCalldata(tx.input); // { a, w, s }
```

## Setup

1. **Install**
   ```bash
   npm install
   ```

2. **Get a Builder Code** at [dashboard.base.org](https://dashboard.base.org):
   register your app → verify your domain → **Settings → Builder Codes**.

3. **Configure** — copy `.env.example` to `.env.local` and fill in:
   - `APP_BUILDER_CODE` / `CLIENT_BUILDER_CODE` — your codes (`^[a-z0-9_]{1,32}$`)
   - `PAY_TO_ADDRESS` — wallet that receives USDC
   - `CDP_API_KEY_ID` / `CDP_API_KEY_SECRET` — from [portal.cdp.coinbase.com](https://portal.cdp.coinbase.com) (needed for **mainnet** settlement)
   - `BUYER_PRIVATE_KEY` — a wallet with USDC + a little ETH on Base, used by the server-side *Pay & call* button
   - `NEXT_PUBLIC_BASE_APP_ID` — your `base:app_id` (renders the Base App verification meta tag). **Not** the Builder Code — that's a separate short code under base.dev → Settings → Builder Code.
   - `ENABLE_BUYER` (`true`/`false`) and `BUY_ACCESS_TOKEN` — public-deploy safety (see below)

4. **Run**
   ```bash
   npm run dev
   ```
   Open http://localhost:3000. The status bar shows whether the seller and buyer are fully wired.

> **Mainnet = real money.** Prices are small ($0.002–$0.75 USDC per call) but every *Pay & call* is a real
> onchain settlement. Keep the buyer wallet funded with only what you need.

## Deploy to Vercel

The repo is Vercel-ready. Import `sukrutkrdg/402` in Vercel, add the env vars
above in **Project → Settings → Environment Variables**, and deploy.

**Before exposing it publicly, read this:**

- 🔑 **The buyer wallet spends real USDC.** `/api/buy` is the server-side spend endpoint.
  On a public URL, anyone could trigger payments. Protect it:
  - `ENABLE_BUYER=false` → fully view-only showcase (browse + on-chain dashboard, no spending), **or**
  - `BUY_ACCESS_TOKEN=<secret>` → callers must supply the token (UI field / `x-buy-token` header).
  - A per-IP rate limit (5/min) is always on as a backstop.
  - Keep only a small balance in the buyer wallet regardless.
- 💾 **Recent settlements are not durable on serverless.** The store keeps an
  in-memory cache + best-effort temp file; it won't persist across instances on
  Vercel. The dashboard's on-chain lookup is unaffected. For durable history,
  swap `src/lib/store.ts` for Vercel KV / Upstash (same function signatures).

## Verifying attribution

- In-app: every purchase shows its tx + decoded `a`/`w`/`s`, with links to BaseScan and the
  [Coinbase Builder Code checker](https://buildercode-checker.vercel.app/).
- In the Base dashboard: x402 traffic with your `a` code is attributed to your project (note: early
  user counts may be overstated since they reflect facilitator relayer addresses).

## Stack

Next.js 16 (App Router) · `@x402/next` · `@x402/fetch` · `@x402/evm` · `@x402/extensions` ·
`@coinbase/x402` (CDP facilitator) · viem · Tailwind CSS.

## Project layout

```
src/
  lib/
    config.ts        env + network constants
    services.ts      the marketplace catalog (+ handlers)
    x402-server.ts   seller: resource server + CDP facilitator
    x402-client.ts   buyer: signer + payment-enabled fetch
    store.ts         flat-file payment log
  app/
    api/x402/[service]/route.ts   seller endpoints (declares `a`)
    api/buy/route.ts              buyer (attaches `s`, settles)
    api/attribution/route.ts      decode `a/w/s` from calldata
    api/payments/route.ts         recent settlements
    api/status/route.ts           config status for the UI
    page.tsx                      marketplace
    dashboard/page.tsx            attribution dashboard
```
