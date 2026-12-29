# 402 Guard

A small program that holds your AI agent's wallet key and signs only what your policy allows.

The agent never sees the key. It sends its transactions to the guard, and the guard answers in one of three ways:

- **signed:** the policy allows it;
- **held:** it is over one of your limits, so it waits for you;
- **refused:** the policy does not name it.

Anything the policy does not mention is refused.

> **Version 0.1. No outside audit yet.** Start with a wallet that holds little money, and try `--dry-run` first.

## What it checks

| | Rule |
| --- | --- |
| Payments | Only to payees you list, with a limit per payment and per 24 hours. An address that merely looks like one of yours is refused. |
| x402 payments | Small payments to services you did not list, with their own limits. |
| Approvals | Only to spenders you list, up to a dollar cap. Unlimited approvals are refused. Removing one is always allowed. |
| Swaps | Uniswap SwapRouter02 only. Listed tokens, a fair minimum price, and the output must come back to this wallet. |
| Token check | Before buying a token not marked `trusted`, it asks 402.com.tr for a signed verdict. AVOID is refused. CAUTION, or no answer, is held for you. |
| Signatures | Standard Permit, Permit2 and x402 payment signatures, short-lived only. Sign-in messages for sites you list. |

It never signs raw hashes, free text, contract deployments, batches (`wallet_sendCalls`) or EIP-7702 delegations.

## Start

You need Node.js 20 or newer. It runs on Windows, macOS and Linux.

1. Copy the policy for your chain from `examples/` and put in your own payees and limits. There is one for Base, Ethereum, Arbitrum, Optimism, Polygon, BNB Chain and Avalanche.
2. Set three environment variables:
   - `GUARD_KEY_FILE`: a file holding the wallet's private key
   - `GUARD_ACCESS_TOKEN`: a random text of at least 16 characters, which the agent sends with each request
   - `GUARD_RPC_URL`: an RPC address for your chain
3. Start it:

```
npm install
node bin/402-guard.mjs start --policy my-policy.json --dry-run
```

A dry run sends no transactions, but it does sign messages and payment signatures, and those are real. Use a test wallet for it.

4. Point the agent at `http://127.0.0.1:8402` as its wallet RPC, with the header `Authorization: Bearer <access token>`.

One guard serves one wallet on one chain. For more, start more, each with its own `--port` and `--dir`.

## Requests that wait for you

```
node bin/402-guard.mjs held
node bin/402-guard.mjs approve <id>
node bin/402-guard.mjs deny <id>
```

An approval covers that exact request, once, for 15 minutes. The agent then sends it again. It lifts the limits only; every other rule still applies.

## Keep the agent away from the key

Run the guard as a different user of the computer, or on another machine or container. If the agent runs as the same user and can open files, it can read the key and approve its own requests, and the guard protects nothing.

## Known limits

- Other swap routers (0x, LCX Liberty, Jupiter) are refused, because this version cannot read them.
- Smart contract wallets and Solana are not supported.
- It does not simulate transactions.
- On layer-2 chains the gas limit does not count the layer-1 data fee.
- USDC is counted as $1. Other prices come from Chainlink; if a price is older than 26 hours, nothing is signed.
- A listed payee or spender that turns bad can still take what the policy allows it.
