/**
 * One short sentence per service: when to call it.
 *
 * Coinbase asks for it ("what the endpoint does and when to call it") and scores a
 * listing on it, and an agent that compares tools reads little else. On 2027-01-01
 * 232 of our 285 listed services said what they do and never when to use them.
 *
 * Added to what agents read: the 402 challenge, which the discovery index copies,
 * the MCP tool list and the MPP offer. The site keeps the catalogue text. A service
 * whose own text already says it has no line here; the test checks that one of the
 * two is true for every service, so a new one cannot go without.
 */
export const WHEN_TO_USE: Readonly<Record<string, string>> = {
  // Tokens on Base
  "pre-trade-bundle": "Use before a larger buy.",
  "token-verdict": "Use before buying any Base token.",
  "token-age": "Use as the first filter on a token you do not know.",
  "wash-trading": "Use before trusting a token's volume.",
  "volume-check": "Use before trusting a token's 24h volume.",
  "launch-snipers": "Use before buying a newly launched token.",
  "holder-overlap": "Use when two launches look related.",
  "holder-forensics": "Use before buying, to see who could dump.",
  "price-impact": "Use before sizing a buy.",
  "dump-risk": "Use before buying in size.",
  "owner-powers": "Use before you hold a token.",
  "supply-inflation": "Use before buying a mintable token.",
  "activity-trend": "Use before buying.",
  "whale-flow": "Use before a trade, to see which way large holders move.",
  "token-unlock": "Use while you hold a token with locked liquidity.",
  "token-compare": "Use when choosing which token to buy.",
  "lp-lock": "Use before buying a small or new token.",
  "clanker-token-audit": "Use when a token claims to be a Clanker launch.",
  "deployer-rep": "Use before buying a token from an unknown team.",
  "position-health": "Use while you hold a token.",
  "rug-monitor": "Use right after buying a token with thin liquidity.",
  "price-alert": "Use to hear when a price is hit.",
  "watchlist-diff": "Use when you check the same tokens every day.",
  "token-supply": "Use to work out market cap or dilution.",
  "farcaster-social-velocity": "Use before trusting social hype around a token.",

  // Wallets, approvals and counterparties
  "spend-audit": "Use to see who can still pull from a wallet.",
  "agent-wallet-audit": "Use before funding an agent wallet.",
  "wallet-delegation": "Use before trusting or funding a wallet.",
  "wallet-drain-watch": "Use on any wallet that holds funds.",
  "approval-advisor": "Use when cleaning up a wallet.",
  "token-approvals": "Use before putting more funds in a wallet.",
  "revoke-builder": "Use after approval-advisor flags a spender.",
  "safe-approve": "Use before any swap or deposit.",
  "portfolio-scan": "Use to check everything you already hold.",
  "address-poisoning": "Use before every send.",
  "sanctioned-exposure": "Use before accepting funds from a wallet.",
  "fund-trace": "Use for source-of-funds checks.",
  "address-label": "Use to name an unknown address in a transaction.",
  "address-intel": "Use as a first look at an unknown wallet.",
  "basename-profile": "Use to learn who is behind a counterparty address.",
  "compliance-check": "Use before paying or onboarding an address.",
  "x402-seller-check": "Use before paying an unknown API.",
  "agent-pay-gate": "Use before each USDC payment.",
  "agent-reputation": "Use before giving credit to a paying wallet.",
  "know-your-agent": "Use before dealing with an unknown agent.",
  "wallet-portfolio": "Use to value everything a wallet holds.",
  "wallet-networth": "Use when you need one total for a wallet.",
  "wallet-summary": "Use to tell an old wallet from a fresh one.",
  "fresh-bridge": "Use to spot capital that just arrived on Base.",
  "gas-payer": "Use to see if an app runs a wallet.",
  "commerce-escrow": "Use before shipping an order paid onchain.",

  // Contracts and chain reads
  "proxy-check": "Use before trusting a contract with funds.",
  "contract-danger": "Use before calling an unfamiliar contract.",
  "contract-abi": "Use before calling a contract.",
  "contract-info": "Use when you meet an unknown address.",
  "decode-selector": "Use to read an unknown contract call.",
  basename: "Use to pay or show a name.",
  "ens-resolve": "Use to pay a .eth name.",
  "base-tx": "Use when you need the raw transaction.",
  "base-receipt": "Use after sending a transaction.",
  "token-balance": "Use before a transfer, or to confirm a payment arrived.",
  "unit-convert": "Use when building a transaction amount.",
  hash: "Use to check a hash or find a selector.",

  // Swaps, bridges and execution
  "base-swap": "Use to swap a token you trust.",
  "stable-swap": "Use to change one stablecoin into another.",
  "bridge-route": "Use to move funds between chains.",
  "bridge-status": "Use after sending a bridge.",
  "base-withdrawal": "Use after starting a withdrawal from Base to Ethereum.",
  "base-swap-validity": "Use when a swap must not land late.",
  "validity-build": "Use when a transaction must land on your terms or not at all.",
  "mev-guard": "Use before a large swap.",
  "arb-token-verdict": "Use before buying a token on Arbitrum.",
  "arb-token-risk": "Use when you want every flag, not one verdict.",
  "arb-safe-swap": "Use to trade a token on Arbitrum.",

  // B20
  "b20-safety": "Use before holding a B20 token.",
  "b20-transfer-preflight": "Use before each B20 transfer.",
  "b20-seizure-history": "Use before holding a B20 in size.",
  "b20-config-audit": "Use before launching a B20, or when its transfers fail.",
  "b20-policy-members": "Use when you need the full blocklist, not one wallet.",
  "b20-genesis-audit": "Use before buying a newly launched B20.",
  "b20-dossier": "Use before a large or long B20 position.",
  "b20-supply": "Use before buying, to judge dilution.",
  "b20-metadata": "Use when a B20's name looks familiar.",
  "b20-permit": "Use when building a signature approval for a B20.",
  "b20-policy-admin": "Use to learn who could freeze you.",
  "b20-access-type": "Use before receiving a permissioned B20.",
  "b20-policy-watch": "Use while you hold a B20, to see when its rules changed.",
  "b20-guard": "Use while you hold a B20 that could turn seizable.",
  "b20-info": "Use for the basic facts of a B20 token.",
  "b20-freeze-check": "Use to check your own wallet before receiving a B20.",
  "b20-rebase": "Use before reading a B20 balance as final.",

  // NEAR
  "near-swap-quote": "Use before near-swap, to see the cost.",
  "near-swap": "Use to swap from NEAR or across chains.",
  "near-portfolio": "Use to value a NEAR account.",
  "near-wallet-activity": "Use to see how a NEAR account is used.",
  "near-token-holders": "Use before buying a NEAR token.",
  "near-staking-yields": "Use before staking NEAR.",
  "near-lending-health": "Use while borrowing on Rhea, as prices move.",

  // Solana
  "sol-safe-swap": "Use when an agent buys a token on Solana.",
  "sol-wallet-audit": "Use before funding a wallet.",
  "sol-token-risk": "Use for a quick filter over many mints.",
  "sol-lp-check": "Use before buying a small Solana token.",
  "sol-holder-concentration": "Use before buying a newly launched mint.",
  "sol-safe-launches": "Use to find new Solana tokens.",
  "sol-liquidity": "Use before sizing a trade.",

  // Tokenized stocks
  "rh-stock-verify": "Use before buying any stock token there.",
  "rh-stock-price": "Use before trading a Robinhood stock token.",
  "rh-stock-peg": "Use before trading outside US market hours.",
  "stock-liquidity-map": "Use before a larger stock trade.",
  "stock-safe-swap": "Use to trade tokenized stocks.",
  "stock-fair-value": "Use when the US stock market is closed.",
  "stock-position": "Use to show a wallet's real tokenized-stock holdings.",
  "stock-collateral-risk": "Use before the weekend if you borrow against stocks.",
  "corporate-actions": "Use when you hold or lend tokenized stocks.",
  "rwa-dividend-feed": "Use when you keep books on tokenized stocks.",

  // AI
  "deep-dd": "Use before a large buy.",
  "ai-wallet-report": "Use before dealing with an unknown wallet.",
  "ai-token-report": "Use when a person needs a readable report on a token.",
  "ai-market-brief": "Use at the start of a trading session.",
  "ai-tx-explain": "Use when you need to know what a transaction did.",
  "ai-contract-risk": "Use before approving or depositing into a contract.",

  // Markets and lending
  "funding-radar": "Use to find crowded perp trades.",
  "incentive-check": "Use before relying on a pool's depth or yield.",
  "market-pulse": "Use to set risk before trading.",
  "fear-greed": "Use as a quick mood check before trading.",
  "multi-chain-gas": "Use to choose the cheapest chain to send on.",
  "stablecoin-peg": "Use before holding a stablecoin.",
  "stablecoin-mcap": "Use for the state of the whole stablecoin market.",
  "dex-spread": "Use before trusting a pool price.",
  "morpho-liquidatable": "Use to find positions to liquidate now.",
  "safe-earn": "Use to earn on idle USDC.",
  "x402-market-intel": "Use before pricing a paid API.",

  // Business, web and tools
  "onramp-quote": "Use before sending a person to buy crypto.",
  "inflation-adjust": "Use to compare prices of different years.",
  "bin-check": "Use when you need a card's network.",
  "breach-check": "Use when a person picks a password.",
  "meeting-slots": "Use to meet across time zones.",
  "upc-lookup": "Use on a scanned barcode.",
  "dns-lookup": "Use to check a domain's records.",
  "exa-contents": "Use when you have the URLs.",
};

/** A closing disclaimer stays the last thing said. */
const DISCLAIMER = / (?=(?:Not (?:financial |tax )?advice|Not offered to US persons\. Not financial advice)\.$)/;

/** `text` with the sentence for this service added, before a closing disclaimer. */
export function withWhenToUse(id: string, text: string): string {
  const when = Object.hasOwn(WHEN_TO_USE, id) ? WHEN_TO_USE[id] : "";
  if (!when || text.includes(when)) return text;
  return DISCLAIMER.test(text) ? text.replace(DISCLAIMER, ` ${when} `) : `${text.trimEnd()} ${when}`;
}
