# x402 Bazaar for MetaMask Agent Wallet

A plugin for the [MetaMask Agent Wallet](https://www.npmjs.com/package/@metamask/agent-wallet) command line (`mm`). It adds one command that checks a token before your agent buys it, and answers SAFE, CAUTION or AVOID with the reasons.

This is our own add-on, not an official part of MetaMask.

```
mm config set experimentalPlugins true
mm plugins install mm-plugin-x402-bazaar
mm bazaar check --chain 8453 --token 0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed
```

Plugins are a beta feature of `mm` and are off by default, so the first line turns them on. `mm` shows what the plugin asks for before it installs it. This one asks for no wallet capabilities.

On Windows, `mm` 9.0.0 cannot install any plugin from npm: it stops with `spawn npm ENOENT`. Use it inside WSL there. Installing on Linux works.

## What it does

- Sends the chain and the token address to [402.com.tr](https://402.com.tr). It sends nothing about your wallet, and it never signs or pays.
- Checks that the answer was signed by 402.com.tr in the last five minutes, for this token on this chain. Otherwise it gives no verdict.
- Looks at what can hurt a buyer, such as honeypots and sell taxes, what the owner can still change, and how much liquidity there is. What can be checked differs by chain.

| Verdict | Exit code |
| --- | --- |
| SAFE | 0 |
| CAUTION | 10 |
| AVOID | 20 |
| no answer | 3 |

So `mm bazaar check ... && <your buy command>` buys only after SAFE. In the interactive shell there are no exit codes; read `verdict`.

## Chains

| `--chain` | Network |
| --- | --- |
| 8453 | Base |
| 1 | Ethereum |
| 42161 | Arbitrum |
| 10 | Optimism |
| 56 | BNB Chain |
| 137 | Polygon |
| 43114 | Avalanche |
| 59144 | Linea |
| 130 | Unichain |
| 146 | Sonic |
| 534352 | Scroll |
| 80094 | Berachain |
| 480 | World Chain |
| 4663 | Robinhood Chain |
| solana | Solana |

## Price

One free check a day per chain and internet address. After that, a check costs $0.03 in USDC, over [x402](https://www.x402.org) or from prepaid credit. The plugin does not pay by itself: when the free check is used up, it prints the address where the check can be paid for. With a credit token from [402.com.tr](https://402.com.tr), set `BAZAAR_CREDIT_TOKEN` and each check is paid from your credit.

## Limits

- The plugin only answers when it is asked. It cannot stop a trade by itself. To enforce rules on a wallet, see [402 Guard](https://402.com.tr/guard).
- SAFE describes the token at that moment. It is not a promise, and not financial advice.
- Token names and texts can be made up by the token's creator. Check the address, not the name.
