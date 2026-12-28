# Upstream PR Kit — `coinbase/agentkit` & `coinbase/x402`

This folder is structured so `X402BazaarActionProvider` can be opened directly as a community ActionProvider PR in **`github.com/coinbase/agentkit`** (`typescript/agentkit/src/action-providers/x402-bazaar/`) and listed in **`github.com/coinbase/x402`**.

## Why Coinbase / Base Reviewers Care
1. **Solves AgentKit's #1 DeFi pain point (blind swap signing):** Before an AgentKit wallet signs a swap on Base, Ethereum, Arbitrum, or Optimism, `safe_swap` runs `token-verdict` (honeypot, B20 Cobalt seize/freeze precompiles, mutable owner powers, exit liquidity), enforces caller/Fleet policy (`minVerdict`, `maxTradeUsd`, `maxGasPct`), runs a live stateful `eth_simulateV1` bundle simulation, and decodes the router calldata (`0x AllowanceHolder` + `LCX Liberty DEX`). On any failure, `decision: "STOP"` returns with `transaction: null` — nothing is signed.
2. **Native x402 + ERC-8021 Builder Codes + EIP-5792 Smart Wallet support:** Pays seamlessly via AgentKit's wallet over x402 (`eip155:8453`) or via a zero-gas `x-credit-token` (including Fleet child tokens with daily spend caps).

## Step-by-Step Upstream PR Submission (`coinbase/agentkit`)
1. Fork `https://github.com/coinbase/agentkit` and create branch `feat/action-provider-x402-guard`:
   - Copy `src/client.ts` and `src/index.ts` into `typescript/agentkit/src/action-providers/x402-bazaar/` (`x402BazaarActionProvider.ts`, `schemas.ts`, `client.ts`, `index.ts`).
   - Export `x402BazaarActionProvider` from `typescript/agentkit/src/action-providers/index.ts`.
2. Proposed PR Title:
   `feat(typescript): add x402BazaarActionProvider for guarded swaps and pre-trade token safety on Base`
3. Proposed PR Summary:
   > Adds a non-custodial pre-signature token safety and guarded swap `ActionProvider` powered by x402 (`eip155:8453` per-call USDC or prepaid bearer credit tokens). Includes Base B20 precompile seize/freeze checks, `eth_simulateV1` stateful swap bundle simulation, decoded `0x` / `LCX` router verification, Ethereum L1 `USDT approve(0)` reset handling, and ERC-8021 Builder Code attribution.
