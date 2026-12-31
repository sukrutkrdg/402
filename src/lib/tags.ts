/**
 * Discovery tags — the words an agent or a router actually searches for.
 *
 * Every listing used to carry the same three: the category, `x402`, `base`. So
 * all 60 Onchain services were `["onchain","x402","base"]`, and an agent (or a
 * routing oracle) looking for "honeypot", "rug check" or "sanctions" could not
 * reach any of them. Competitors in the same category tag
 * `security, token-safety, honeypot, rug-pull, rug-check, scam` — and the one
 * endpoint leading our category on distinct payers puts those exact words in
 * its listing.
 *
 * Tags are cheap and unbounded (unlike `description`, which the facilitator
 * refuses past ~500 code points), so the only cost of being specific is being
 * wrong. Rules, in order:
 *   1. an explicit per-service list, for the products we lead with;
 *   2. category keywords;
 *   3. words mined from the service id, which is already written for humans
 *      (`b20-freeze-check` → freeze, check).
 * Deduped, lowercase, capped so a listing stays readable.
 */

/** Words that carry no search intent on their own. */
const STOPWORDS = new Set(["ai", "api", "get", "the", "and", "a", "of", "v2", "x402", "base", "batch", "info", "check", "scan", "audit", "report"]);

// Each category also carries the Agentic.Market (Coinbase x402 storefront)
// taxonomy words agents BROWSE by — data / trading / security / infrastructure /
// inference / search — so a category sweep surfaces us, not just a keyword match.
const CATEGORY_TAGS: Record<string, string[]> = {
  Onchain: ["onchain", "base", "evm", "wallet-intel", "security", "data"],
  NEAR: ["near", "nep-141", "near-intents", "onchain", "data"],
  B20: ["b20", "base-token-standard", "freeze", "seize", "token-safety", "stablecoin", "compliance", "security", "data"],
  AI: ["ai", "llm", "analysis", "report", "inference", "data"],
  Markets: ["market-data", "price", "liquidity", "dex", "trading", "data"],
  Business: ["business", "verification", "due-diligence", "kyb", "data"],
  Lending: ["lending", "defi", "morpho", "liquidation", "trading", "data"],
  Accounts: ["account-abstraction", "smart-wallet", "paymaster", "erc4337", "infrastructure"],
  Utility: ["utility", "agent-tooling", "infrastructure", "data"],
  Files: ["files", "storage", "documents", "agent-artifacts", "infrastructure"],
  Web: ["web", "scraping", "extraction", "content", "data", "search"],
  Compliance: ["compliance", "sanctions", "ofac", "screening", "aml", "security", "data"],
};

/**
 * The listings worth naming precisely: our own category leaders, and anything
 * whose id does not say what a buyer would search for.
 */
const SERVICE_TAGS: Record<string, string[]> = {
  // Token safety — the category we compete in.
  "token-risk": ["token-safety", "token-security", "honeypot", "rug-check", "scam-check", "security", "rug-pull", "contract-risk"],
  "wallet-tokens": ["wallet-balance", "token-balances", "erc20-balance", "portfolio", "holdings"],
  "wallet-networth": ["wallet-balance", "net-worth", "portfolio-value", "usd-value", "holdings"],
  "gas-oracle": ["gas-price", "gas-oracle", "gas-fee", "base-fee", "gwei"],
  "multi-chain-gas": ["gas-price", "gas-compare", "multichain", "gas-fee", "l2"],
  "contract-abi": ["contract-abi", "contract-verification", "verified-source", "abi", "solidity"],
  "whale-flow": ["whale-alerts", "whale-tracking", "large-transfers", "smart-money", "sell-pressure"],
  "geocode": ["geocoding", "reverse-geocoding", "address", "coordinates", "maps"],
  "weather": ["weather", "weather-forecast", "temperature", "rain", "climate"],
  "prompt-injection-check": ["prompt-injection", "ai-safety", "jailbreak", "content-safety", "agent-security"],
  "url-risk": ["url-safety", "phishing-check", "phishing-url", "malicious-link", "scam-link"],
  "ai-contract-risk": ["smart-contract-audit", "contract-audit", "contract-risk", "solidity", "ai-audit"],
  "morpho-health": ["health-factor", "liquidation-risk", "morpho", "lending", "position-health"],
  "swap-route": ["swap-quote", "swap-route", "dex-quote", "best-route", "price-impact"],
  "fear-greed": ["fear-and-greed", "fear-greed-index", "market-sentiment", "sentiment", "crypto"],
  "yield-scout": ["defi-yields", "yield", "usdc-yield", "apy", "stablecoin-yield"],
  "safe-earn": ["base-earn", "usdc-yield", "morpho-vault", "guarded-yield", "defi-yields", "erc-5792", "lending"],
  "token-momentum": ["trading-signal", "momentum", "token-momentum", "price-action", "trend"],
  "holders": ["token-holders", "holder-distribution", "holders", "concentration", "whales"],
  "wallet-portfolio": ["wallet-portfolio", "portfolio", "wallet-balance", "holdings", "defi-positions"],
  "stablecoin-peg": ["stablecoin-depeg", "stablecoin-peg", "depeg", "usdc", "peg-monitor"],
  "crypto-markets": ["crypto-price", "crypto-markets", "market-cap", "coin-price", "market-data"],
  "token-price": ["token-price", "crypto-price", "price", "usd-price", "dexscreener"],
  "multi-price": ["crypto-price", "token-price", "batch-price", "portfolio-price", "price"],
  "sol-price": ["solana-token-price", "token-price", "solana", "crypto-price", "spl"],
  "sol-token-risk": ["solana-token-safety", "token-safety", "rugcheck", "solana", "risk-score"],
  "wallet-drain-watch": ["wallet-risk", "wallet-security", "drain", "eip-7702", "approvals"],
  "ai-wallet-security": ["wallet-risk", "wallet-security", "security-audit", "approvals", "revoke"],
  "token-approvals": ["approval-check", "token-approvals", "allowance", "revoke", "wallet-security"],
  "rug-score": ["rug-pull", "rug-check", "token-safety", "scam", "risk-score"],
  sellability: ["honeypot", "can-i-sell", "sell-tax", "transfer-restriction", "token-safety", "exit"],
  "contract-danger": ["contract-risk", "token-safety", "mint", "pause", "blacklist", "upgradeable", "scam"],
  "pre-trade-gate": ["pre-trade", "token-safety", "honeypot", "rug-check", "trade-gate", "go-no-go"],
  "pre-trade-bundle": ["pre-trade", "bundle", "composite", "token-safety", "honeypot", "b20", "owner-privileges", "exit-liquidity", "go-no-go"],
  "sol-wallet-audit": ["solana", "wallet-security", "approval", "delegation", "drain-risk"],
  "sol-token-verdict": ["solana", "token-safety", "honeypot-check", "rug-check", "is-token-safe"],
  "arb-token-verdict": ["arbitrum", "token-safety", "honeypot-check", "rug-check", "is-token-safe"],
  "honeypot-check": ["honeypot", "honeypot-check", "sellability", "token-safety", "rug-check", "scam-check", "safe-caution-avoid"],
  "token-verdict": ["token-safety", "honeypot-check", "rug-check", "is-token-safe", "token-verdict", "pre-trade", "safe-caution-avoid", "scam-check"],
  "clanker-token-audit": ["clanker", "token-launch", "launch-verification", "provenance", "lp-lock", "farcaster", "memecoin"],
  "rug-monitor": ["rug-pull", "liquidity-drop", "monitor", "alert", "webhook", "token-safety"],
  "sign-guard": ["transaction-safety", "calldata", "approval", "sign", "wallet-security", "drainer"],
  "approval-advisor": ["approval-check", "revoke", "allowance", "wallet-security", "drain-risk"],
  "revoke-builder": ["revoke", "approval", "allowance", "wallet-security"],
  "deep-dd": ["due-diligence", "token-safety", "honeypot", "rug-check", "exit-liquidity", "research"],
  // Pre-trade safety suite — the differentiated reads agents search for by symptom.
  "dump-risk": ["exit-liquidity", "dump-risk", "rug-pull", "whale", "liquidity", "token-safety", "sell-pressure", "can-i-exit"],
  "price-impact": ["price-impact", "slippage", "liquidity-depth", "trade-sizing", "pre-trade", "dex", "market-impact"],
  "owner-powers": ["token-safety", "honeypot", "owner-privileges", "mintable", "blacklist", "rug-pull", "contract-risk", "renounce"],
  "supply-inflation": ["token-safety", "inflation", "mint", "supply-dilution", "rug-pull", "tokenomics", "emissions"],
  "activity-trend": ["momentum", "adoption", "activity-trend", "holder-growth", "token-health", "trending", "dying-token"],
  "address-poisoning": ["address-poisoning", "scam", "send-safety", "wallet-security", "phishing", "recipient-check", "before-you-send", "drainer"],
  "sanctioned-exposure": ["sanctions", "ofac", "compliance", "aml", "counterparty", "taint", "screening", "exposure"],
  // Forensics, MEV, liquidity & routing — under-tagged flagship reads.
  "mev-guard": ["mev", "sandwich", "front-running", "mev-protection", "trade-safety", "slippage"],
  "dex-spread": ["dex", "arbitrage", "price-spread", "liquidity", "mispricing", "market-data"],
  "wash-trading": ["wash-trading", "fake-volume", "volume-authenticity", "manipulation", "token-safety"],
  "launch-snipers": ["sniper", "launch", "bundled", "token-safety", "fair-launch", "insider"],
  "token-pools": ["liquidity", "pools", "dex", "lp", "token-safety", "market-data"],
  "holder-overlap": ["sybil", "coordinated", "holder-overlap", "farm", "token-safety"],
  "token-age": ["token-age", "new-token", "launch-date", "token-safety", "risk-input"],
  "bridge-route": ["bridge", "cross-chain", "bridge-route", "interop", "lifi", "cheapest-bridge"],
  "bridge-status": ["bridge", "cross-chain", "bridge-status", "tracking", "interop"],
  "safe-approve": ["approval", "allowance", "approve", "calldata", "wallet-security", "spend-cap"],
  "contract-owner": ["owner", "admin", "proxy-admin", "contract-risk", "token-safety", "control"],
  "deployer-rep": ["deployer", "serial-deployer", "reputation", "rug-history", "token-safety"],
  "perp-funding": ["funding-rates", "funding-rate", "perp", "open-interest", "basis", "derivatives", "futures", "trading"],
  "funding-radar": ["funding-rates", "funding-rate", "crowding", "squeeze", "perp", "derivatives", "long-short", "trading"],
  "stock-collateral-risk": ["tokenized-stock", "equities", "stocks", "aave", "lending", "liquidation", "health-factor", "weekend", "rwa"],
  "stock-fair-value": ["tokenized-stock", "equities", "stocks", "rwa", "nav", "premium", "oracle", "weekend", "chainlink", "b20"],
  "tokenized-stock-price": ["tokenized-stock", "equities", "stocks", "rwa", "aapl", "tsla", "price", "onchain-price", "b20"],
  "market-pulse": ["sentiment", "fear-greed", "trending", "funding", "market-mood", "risk-on", "trading", "positioning"],
  // Counterparty / address screening — the question with the most abandoned buyers.
  "safe-to-send": ["send-safety", "counterparty", "address-screening", "sanctions", "ofac", "scam-address", "before-you-send", "recipient-check"],
  sanctions: ["sanctions", "ofac", "screening", "compliance", "aml", "counterparty"],
  "sanctions-batch": ["sanctions", "ofac", "screening", "compliance", "aml", "bulk"],
  "sanctions-name": ["sanctions", "ofac", "name-screening", "compliance", "aml"],
  "compliance-check": ["compliance", "sanctions", "counterparty", "screening", "send-safety"],
  "address-trust": ["address-risk", "address-trust", "scam-address", "address-reputation", "counterparty", "send-safety", "screening"],
  "address-label": ["address-label", "known-address", "exchange-wallet", "protocol", "bridge", "erc-4626", "holder-analysis", "counterparty"],
  "address-intel": ["address-lookup", "counterparty", "wallet-intel", "eoa", "contract"],
  "first-funder": ["provenance", "funding-source", "sybil", "counterparty", "wallet-age"],
  "counterparty-check": ["counterparty", "supplier", "due-diligence", "kyb", "business-verification"],
  // Wallet exposure.
  "agent-wallet-audit": ["wallet-security", "approval", "spend-permission", "delegation", "drain-risk"],
  "wallet-delegation": ["eip-7702", "delegation", "smart-wallet", "wallet-security"],
  "portfolio-scan": ["portfolio", "holdings", "token-safety", "wallet-intel"],
  "spend-audit": ["spend-permission", "base-account", "wallet-security", "allowance"],
  // Raw reads — the shape with the widest reach on the network.
  "base-block": ["block-number", "block-data", "latest-block", "json-rpc", "chain-read"],
  "base-tx": ["transaction-lookup", "tx-by-hash", "transaction", "json-rpc", "chain-read"],
  "base-receipt": ["transaction-receipt", "tx-status", "receipt", "json-rpc", "chain-read"],
  "base-nonce": ["address-nonce", "transaction-count", "nonce", "json-rpc", "chain-read"],
  "token-balance": ["erc20-balance", "wallet-balance", "token-balance", "live-balance", "erc20", "json-rpc"],
  "token-supply": ["erc20-total-supply", "total-supply", "erc20", "supply", "json-rpc"],
  "contract-info": ["contract-info", "bytecode", "is-contract", "contract", "json-rpc"],
  "ens-resolve": ["ens-resolve", "ens", "ens-lookup", "name-resolution", "reverse-ens", "chain-read"],
  "near-token-safety": ["near", "nep-141", "token-safety", "upgradeability", "chain-read"],
  "near-account": ["near", "account", "access-keys", "wallet-intel", "chain-read"],
  "near-transfer-preflight": ["near", "nep-141", "transfer", "storage-deposit", "preflight"],
  "near-swap-quote": ["near", "near-intents", "swap", "quote", "cross-chain"],
  "near-pre-trade-gate": ["near", "pre-trade", "honeypot", "token-safety", "near-intents"],
  "near-portfolio": ["near", "portfolio", "net-worth", "nep-141", "wallet-intel"],
  "near-account-age": ["near", "account-age", "provenance", "sybil", "know-your-agent", "creator", "trust", "fresh-account"],
  "near-wallet-activity": ["near", "wallet-intel", "transaction-history", "counterparties", "indexer"],
  "near-token-holders": ["near", "nep-141", "holders", "concentration", "whale-watch"],
  "base-swap": ["base", "swap", "dex-aggregator", "0x", "execution"],
  "safe-swap": ["base", "swap", "dex-aggregator", "execution", "token-safety", "policy", "guardrails"],
  "stock-safe-swap": ["base", "swap", "tokenized-stocks", "execution", "policy", "guardrails"],
  "arb-safe-swap": ["arbitrum", "swap", "dex-aggregator", "execution", "token-safety", "policy", "guardrails"],
  "eth-safe-swap": ["ethereum", "swap", "dex-aggregator", "execution", "token-safety", "policy", "guardrails"],
  "eth-token-verdict": ["ethereum", "token-safety", "honeypot", "verdict", "pre-trade"],
  "op-safe-swap": ["optimism", "swap", "dex-aggregator", "execution", "token-safety", "policy", "guardrails"],
  "op-token-verdict": ["optimism", "token-safety", "honeypot", "verdict", "pre-trade"],
  "bsc-safe-swap": ["bnb-chain", "swap", "dex-aggregator", "execution", "token-safety", "policy", "guardrails"],
  "bsc-token-verdict": ["bnb-chain", "token-safety", "honeypot", "verdict", "pre-trade"],
  "polygon-safe-swap": ["polygon", "swap", "dex-aggregator", "execution", "token-safety", "policy", "guardrails"],
  "polygon-token-verdict": ["polygon", "token-safety", "honeypot", "verdict", "pre-trade"],
  "avax-safe-swap": ["avalanche", "swap", "dex-aggregator", "execution", "token-safety", "policy", "guardrails"],
  "avax-token-verdict": ["avalanche", "token-safety", "honeypot", "verdict", "pre-trade"],
  "linea-safe-swap": ["linea", "swap", "dex-aggregator", "execution", "token-safety", "policy", "guardrails"],
  "linea-token-verdict": ["linea", "token-safety", "honeypot", "verdict", "pre-trade"],
  "unichain-safe-swap": ["unichain", "swap", "dex-aggregator", "execution", "token-safety", "policy", "guardrails"],
  "unichain-token-verdict": ["unichain", "token-safety", "honeypot", "verdict", "pre-trade"],
  "sonic-safe-swap": ["sonic", "swap", "dex-aggregator", "execution", "token-safety", "policy", "guardrails"],
  "sonic-token-verdict": ["sonic", "token-safety", "honeypot", "verdict", "pre-trade"],
  "scroll-safe-swap": ["scroll", "swap", "dex-aggregator", "execution", "token-safety", "policy", "guardrails"],
  "scroll-token-verdict": ["scroll", "token-safety", "honeypot", "verdict", "pre-trade"],
  "bera-safe-swap": ["berachain", "swap", "dex-aggregator", "execution", "token-safety", "policy", "guardrails"],
  "bera-token-verdict": ["berachain", "token-safety", "honeypot", "verdict", "pre-trade"],
  "world-safe-swap": ["world-chain", "swap", "dex-aggregator", "execution", "token-safety", "policy", "guardrails"],
  "world-token-verdict": ["world-chain", "token-safety", "honeypot", "verdict", "pre-trade"],
  "sol-safe-swap": ["solana", "swap", "jupiter", "execution", "token-safety", "policy", "guardrails"],
  "near-swap": ["near", "near-intents", "swap", "cross-chain", "execution"],
  "near-swap-status": ["near", "near-intents", "swap", "status", "tracking"],
  "near-staking-yields": ["near", "staking", "liquid-staking", "yield", "apy"],
  "near-lending-health": ["near", "lending", "health-factor", "liquidation", "defi"],
  basename: ["basename", "name-resolution", "base", "primitive"],
  "basename-profile": ["basename", "profile", "name-resolution", "identity"],
  "polymarket-odds": ["polymarket", "prediction-market", "odds", "probabilities", "event-contracts", "oracle"],
  "farcaster-social-velocity": ["farcaster", "warpcast", "social-velocity", "cast-velocity", "bot-spam", "momentum", "sentiment"],
};

const MAX_TAGS = 12;

/** Search tags for a listing. Always includes `x402` and `base` last. */
/**
 * The CDP Bazaar index keeps only the first INDEXED_TAGS tags of a listing
 * (checked 2026-12-25: every entry, ours and competitors', carries exactly 5).
 * Category words used to come second, so for every service without an explicit
 * list the five indexed tags were the same generic category words and the
 * words that say what it does (token-price -> token, price) were cut. Order is
 * now: explicit list, then words from the id, then category words.
 */
export const INDEXED_TAGS = 5;

/** Short chain prefixes in ids, spelled the way an agent types them. */
const CHAIN_WORDS: Record<string, string> = {
  sol: "solana", rh: "robinhood", eth: "ethereum", arb: "arbitrum", op: "optimism", bsc: "bnb-chain",
  avax: "avalanche", bera: "berachain", world: "world-chain",
};
const CHAIN_TAGS = new Set([
  "base", "solana", "near", "b20", "polygon", "linea", "unichain", "sonic", "scroll",
  ...Object.values(CHAIN_WORDS),
]);

/**
 * The id as one phrase, chain prefix spelled out: sol-token-verdict ->
 * solana-token-verdict; b20-freeze-check stays. Measured 2026-12-25: 125 of
 * 283 services were absent from a search for their own leading tag, because
 * that tag was one generic word (sol, b20, token, stock, wallet). The phrase
 * is what an agent searching for this exact job types.
 */
export function needPhrase(id: string): string {
  const [head, ...rest] = id.split("-");
  return [CHAIN_WORDS[head] ?? head, ...rest].join("-");
}

export function tagsFor(service: { id: string; category?: string }): string[] {
  const out = new Set<string>();
  const explicit = SERVICE_TAGS[service.id] ?? [];
  // A hand-written lead that is already a phrase (token-safety, erc20-balance)
  // keeps first place; a one-word or chain-name lead gives it to the phrase.
  const lead = explicit[0];
  const strongLead = Boolean(lead) && lead.includes("-") && !CHAIN_TAGS.has(lead);
  const phrase = needPhrase(service.id);
  if (!strongLead && phrase.includes("-")) out.add(phrase);
  for (const t of explicit) out.add(t);
  // The id is already written for a human to read; its words say what the
  // service does, so they come before the generic category words.
  for (const word of service.id.split("-")) {
    const w = CHAIN_WORDS[word] ?? word;
    if (w.length > 2 && !STOPWORDS.has(w)) out.add(w);
  }
  for (const t of CATEGORY_TAGS[service.category ?? ""] ?? [String(service.category ?? "").toLowerCase()]) {
    if (out.size >= MAX_TAGS) break;
    if (t) out.add(t);
  }
  const tags = [...out].filter((t) => t !== "x402" && t !== "base").slice(0, MAX_TAGS);
  return [...tags, "base", "x402"];
}
