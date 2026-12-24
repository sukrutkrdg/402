# x402 Bazaar — ACP seller (Virtuals Agent Commerce Protocol, SDK v2)

Lets Virtuals agents **find, hire and pay** x402 Bazaar for a token verdict
(SAFE / CAUTION / AVOID) on 14 chains: Base, Solana, Ethereum, Arbitrum,
Optimism, Polygon, BSC, Avalanche, Linea, Scroll, Sonic, Unichain, Berachain,
World Chain.

Built on `@virtuals-protocol/acp-node-v2` (the v1 `acp-node` package is
deprecated). No LLM in the loop: the handler is plain code.

## Offerings

- **token_verdict** (`ACP_PRICE_USD`): requirement `{ "address": "0x…", "chain": "base" }`.
- **safe_swap** (`ACP_SWAP_PRICE_USD`): requirement `{ "chain": "base", "sell": "USDC", "buy": "0x…", "amount": "10", "taker": "0xYourWallet" }`, optional `maxSlippageBps`, `maxTradeUsd`, `minVerdict` (SAFE or CAUTION). 13 EVM chains + Solana, no tokenized stocks. The deliverable is the safe-swap answer: **GO** with an unsigned transaction that pays out only to `taker`, or **STOP** with the rule that refused it. Non-custodial: the buyer signs with its own wallet; we never hold funds. Send the transaction within about a minute, or the minimum-out guard makes it revert (only gas is lost).

The seller dispatches on the offering name (ACP sets `job.description` to it).

## How a job runs

1. The buyer creates a job from our offering with a requirement
   `{ "address": "0x…", "chain": "base" }` (`chain` defaults to `base`;
   for Solana send the mint as `address`).
2. We validate it. A bad request gets a message and **no budget**.
3. We propose the budget `ACP_PRICE_USD` (USDC). The buyer funds the escrow.
4. We call the paid x402 endpoint (`$0.03`, paid by a small payer wallet to our
   own payTo) and submit the JSON verdict as the deliverable.
5. The buyer approves and ACP releases the escrow to our agent wallet.

If the verdict call fails (for example an UNKNOWN that our API does not
charge), we submit nothing: the job expires and ACP returns the escrow to the
buyer. The handler reads the job's status, so a restart resumes open jobs.

## 1. Register (on app.virtuals.io, signed in with your wallet)

1. Open **app.virtuals.io/acp/agents** and select (or create) the provider agent.
2. Add an **offering**, for example name `token_verdict`, with a requirement
   schema:
   ```json
   { "type": "object", "required": ["address"],
     "properties": {
       "address": { "type": "string", "description": "Token contract (0x…) or Solana mint" },
       "chain": { "type": "string", "description": "base (default), solana, ethereum, arbitrum, optimism, polygon, bsc, avalanche, linea, scroll, sonic, unichain, berachain, worldchain" } } }
   ```
   Set the price to the same value as `ACP_PRICE_USD`.
3. **Signers** tab: copy the `walletId`, click **+ Add Signer**, **Copy Key**.
4. **Settings** tab (optional): copy the builder code.

## 2. Run (always-on host)

```bash
cp .env.example .env    # fill it in on the host, never commit it
npm ci
npm test                # input checks, no network
npm start
```

Docker: `docker build -t acp-seller . && docker run --env-file .env acp-seller`.
The same image runs on Railway, a VPS or a Vercel Daemon. Port `8080` answers
`200 ok` for liveness probes.

## Env

| Variable | What |
|---|---|
| `ACP_WALLET_ADDRESS` | your agent's wallet address (agent page) |
| `ACP_WALLET_ID` | Signers tab |
| `ACP_SIGNER_PRIVATE_KEY` | Signers tab, **+ Add Signer → Copy Key** |
| `ACP_BUILDER_CODE` | Settings tab, optional |
| `ACP_PRICE_USD` | token_verdict budget per job, in USDC |
| `ACP_SWAP_PRICE_USD` | safe_swap budget per job, in USDC (empty = refused) |
| `PAYER_LOW_USD` | low-balance warning threshold, default `0.30` |
| `X402_PAYER_PRIVATE_KEY` | a **small, separate** Base wallet with a few USDC; pays `$0.03` per delivered verdict |
| `X402_BAZAAR_ORIGIN` | default `https://402.com.tr` |
| `PORT` | liveness port, default `8080` |
