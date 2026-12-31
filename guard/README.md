# 402 Guard

A small program that holds your AI agent's wallet key and signs only what your policy allows.

The agent never sees the key. It sends its transactions to the guard, and the guard answers in one of three ways:

- **signed:** the policy allows it;
- **held:** it is over one of your limits, so it waits for you;
- **refused:** the policy does not name it.

Anything the policy does not mention is refused.

> **Version 0.4. No outside audit yet.** Start with a wallet that holds little money, and try `--dry-run` first.
>
> Tried with real money on 29 December 2026: payments, refusals and limits on Base and Solana, an owner approval on Base, a swap through LCX on Base and one through Jupiter on Solana. The other networks, swaps through 0x, Uniswap and LiFi, and tokenized stocks have only been tested without sending anything.

## What it checks

| | Rule |
| --- | --- |
| Payments | Only to payees you list, with a limit per payment and per 24 hours. An address that merely looks like one of yours is refused. |
| x402 payments | Small payments to services you did not list, with their own limits. |
| Seller's wallet | When a site you paid before asks for the money at another wallet, the payment waits for you. The agent has to name the site; see [below](#name-the-site-you-pay). |
| Approvals | Only to spenders you list, up to a dollar cap. Unlimited approvals are refused. Removing one is always allowed. |
| Swaps | Through 0x, LCX Liberty DEX, Uniswap SwapRouter02, on Base also LiFi or, on Solana, Jupiter. Listed tokens, a fair minimum price against a price feed, and the output must come back to this wallet. |
| Tokenized stocks | On Base. Only while their reference price is live: refused when the US market is closed or the issuer has paused the token. |
| Token check | Before buying a token not marked `trusted`, it asks 402.com.tr for a signed verdict. AVOID is refused. CAUTION, or no answer, is held for you. |
| Signatures | Standard Permit, Permit2 and x402 payment signatures, short-lived only. Sign-in messages for sites you list. |

## Networks

| Network | Swaps |
| --- | --- |
| Base, Ethereum, Arbitrum, Optimism | 0x, LCX Liberty DEX, Uniswap |
| Polygon, BNB Chain, Avalanche | 0x, Uniswap |
| Linea, Unichain, Sonic, Scroll, Berachain, World Chain, Robinhood Chain | 0x |
| Solana | Jupiter |
| X Layer | payments only |

It never signs raw hashes, free text, contract deployments, batches (`wallet_sendCalls`) or EIP-7702 delegations.

## Start

You need Node.js 20 or newer. It is written for Windows, macOS and Linux.

```
npm install -g 402-guard
402-guard try
```

`try` shows what the guard allows and refuses, with an empty throwaway wallet. It sends nothing.

1. Run `402-guard init base` (or another chain). This writes `my-policy.json`. Put in your own payees and limits.
2. Set these environment variables:
   - `GUARD_KEY_FILE`: a file holding the wallet's private key. For Solana, a `solana-keygen` file or a base58 key.
   - `GUARD_ACCESS_TOKEN`: a random text of at least 16 characters, which the agent sends with each request
   - `GUARD_RPC_URL`: an RPC address for your chain
   - `GUARD_PRICE_RPC_URL`: only for Solana and World Chain (an Ethereum RPC address) and Berachain (a Monad RPC address), because their price feeds are read there
   - `GUARD_CREDIT_TOKEN`: optional. A 402.com.tr credit token that pays for token checks. Without it, buying a token not marked `trusted` always waits for you.

   On macOS and Linux:

```
export GUARD_KEY_FILE=/path/to/key
export GUARD_ACCESS_TOKEN=$(node -p "crypto.randomUUID()")
export GUARD_RPC_URL=https://mainnet.base.org
```

   On Windows (PowerShell):

```
$env:GUARD_KEY_FILE = "C:\path\to\key"
$env:GUARD_ACCESS_TOKEN = node -p "crypto.randomUUID()"
$env:GUARD_RPC_URL = "https://mainnet.base.org"
```

   Give the agent the same access token.
3. Start it:

```
402-guard start --policy my-policy.json --dry-run
```

A dry run sends no transactions. On chains other than Solana it still signs messages and payment signatures, and those are real, so use a test wallet.

One guard serves one wallet on one chain. For more, start more, each with its own `--port` and `--dir`.

## For the agent

Send JSON-RPC to `http://127.0.0.1:8402` with the header `Authorization: Bearer <access token>`.

On Ethereum-like chains, use it like any wallet: `eth_accounts`, `eth_sendTransaction`, `eth_signTypedData_v4`.

On Solana:

| Method | Params |
| --- | --- |
| `guard_accounts` | `[]` |
| `guard_swap` | `[{ "sell": "USDC", "buy": "SOL", "amount": "10" }]`. The guard asks Jupiter, checks the answer and sends it. |
| `signAndSendTransaction` | `[base64 transaction]`, one payment |
| `signTransaction` | the same, but returns it signed, for x402 payments |

```
curl http://127.0.0.1:8402 -H "Authorization: Bearer $GUARD_ACCESS_TOKEN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"guard_swap","params":[{"sell":"USDC","buy":"SOL","amount":"10"}]}'
```

Error `-32001` means the request waits for the owner. Tell the owner, and send the same request again after the approval. Error `-32000` means refused. The reason is in the message; do not look for a way around it.

### Name the site you pay

An x402 payment holds a wallet address, not the site it is for. If the agent names the site as the last parameter, the guard remembers which wallet each site was paid at. When that wallet changes, the payment is held: the site may have been taken over, or it may simply have a new wallet. Ask the seller through another channel before you approve.

| Network | Params |
| --- | --- |
| Ethereum-like chains | `eth_signTypedData_v4`: `[wallet, typed data, { "seller": "https://api.example.com" }]` |
| Solana | `signTransaction`: `[base64 transaction, { "seller": "https://api.example.com" }]` |

With viem, make the x402 signer for the site the agent is about to call:

```js
const text = (_key, v) => (typeof v === "bigint" ? v.toString() : v);
const signerFor = (seller) => ({
  address,
  signTypedData: (data) => wallet.request({ method: "eth_signTypedData_v4", params: [address, JSON.stringify(data, text), { seller }] }),
});
```

Use the address the agent calls, not one the seller's answer contains.

- Your approval is for that site and that wallet, not for one payment. The limits still apply. Once paid, the new wallet is remembered too.
- The first payment to a site is not compared with anything.
- A payment that names no site is signed as before. To refuse those, set `"requireSeller": true` under `x402` in the policy.
- The records are in `sellers.json`, in the guard's folder.

## Tokenized stocks on Base

`402-guard init base-stocks` writes a policy for USDC and the 13 Coinbase stocks that had a Chainlink price feed on Base on 30 December 2026, swapped through LiFi.

- **Who may hold them is up to you to check.** They are not offered to US persons, nor in some countries. The guard does not know who or where you are. It starts only after you set `stocks.eligible` to `true`, which is your own statement.
- The policy lists the genuine token addresses. A token that only has the same name is refused.
- The feeds move from Sunday 20:00 to Friday 20:00 New York time, except on market holidays. Outside those hours, buying, selling, sending or approving a stock is refused, also with your approval. Payments in USDC go on.
- The same holds while the issuer has paused transfers, mint or burn, for example during a split.
- `stock: true` marks a stock in `tokens`. It needs a `feed`.
- The agent gets the swap from LiFi's API (`li.quest/v1/quote`) or from [stock-safe-swap](https://402.com.tr) and sends it to the guard. Approve the exact amount first.

This is not investment advice.

## Requests that wait for you

```
402-guard held
402-guard approve <id>
402-guard deny <id>
```

An approval covers that exact request, once, for 15 minutes. It lifts the limits only; every other rule still applies. For a seller's new wallet, the approval covers that site and wallet instead.

## Inside an Open Wallet Standard wallet

The [Open Wallet Standard](https://github.com/open-wallet-standard/core) (OWS) keeps the key itself and can ask a program before it signs for an agent. The guard can be that program, with the same rules. It then holds no key and runs no server.

```
export GUARD_RPC_URL=https://mainnet.base.org
402-guard ows --policy my-policy.json --wallet 0xYourOwsWalletAddress
ows policy create --file ows-policy.json
ows key create --name my-agent --wallet my-wallet --policy 402-guard-8453
```

Give the agent only the `ows_key_...` token. With your passphrase OWS signs without asking any policy.

- EVM chains only, on macOS and Linux. `node` must be on the PATH of the program that uses OWS.
- One policy file covers one chain and one wallet address. Your settings are copied into it: after a change, write it again.
- OWS does not say which site a payment is for, so a seller's changed wallet is not noticed here, and `requireSeller` cannot be used.
- The transaction must state its gas and fee, because the guard cannot set them here.
- A request over a limit is denied with an id. After `402-guard approve <id>`, the agent sends it again.
- The guard counts what it allowed. If OWS then fails to sign or send, that amount still counts for 24 hours.
- OWS waits five seconds. A slow RPC address or token check means "denied" or "ask the owner".
- The advice below holds here too: an agent that can edit `~/.ows` or `~/.402-guard` can change its own rules.

## Keep the agent away from the key

Run the guard as a different user of the computer, or on another machine or container. If the agent runs as the same user and can open files, it can read the key and approve its own requests, and the guard protects nothing.

## Known limits

- `maxSlippageBps` compares the worst result of a swap with the price feed. Ask your swap service for about half of it, because feeds can lag a little.
- LCX's `makerSwap` call is refused, because we found no published source for the code that runs it. `swapSplitWithFee` on LCX's router has no published source either; there we tested by simulation that a swap paying too little reverts.
- LCX's router can be upgraded by its owner, and 0x names its own contracts in a registry. The guard trusts both.
- LiFi's contract can be changed by its owner. Before every swap the guard asks which code would run and signs only for the one we read; after a change, LiFi swaps are refused until you update the guard. An approval you gave LiFi stays open, so approve only what you are about to swap.
- Holidays of the US market are known up to the end of 2027. After that, stocks are refused until you update the guard.
- On Solana, the swap itself comes from Jupiter's API. The guard checks accounts, amounts and price, but trusts Jupiter to build the route honestly.
- A small x402 payment may go to anyone, within the `x402` limits, because services are not listed. Leave `x402` out of the policy if the agent does not need it.
- The guard believes the agent about which site it pays. A tricked agent can name another site, or none; `requireSeller` stops only the second. The `x402` limits hold either way.
- A site that hosts many sellers, or uses a new wallet for each payment, is held for each new wallet. On Solana the guard compares token accounts.
- On Solana a payment over the limit can hardly be approved in time: the approval is for that exact transaction, and Solana lets it expire after about a minute. Raise the limit in the policy instead. Swaps do not have this problem.
- Smart contract wallets are not supported.
- It does not simulate transactions.
- On layer-2 chains the gas limit does not count the layer-1 data fee.
- Stablecoins in the example policies are counted as $1. Other prices come from Chainlink; if a price is older than 26 hours, nothing is signed. An old stock price stops only that stock.
- A listed payee or spender that turns bad can still take what the policy allows it.
