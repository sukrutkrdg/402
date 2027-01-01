/**
 * Short descriptions for the 402 challenge (`resource.description`).
 *
 * vAPI Network drops a service's description AND its input fields when the
 * description in our challenge is longer than 200 characters, so a buyer there
 * has no box to type the input into (measured 2026-12-30 on 38 services).
 *
 * The catalog keeps the full text, which the site, MCP and OKX show. Only the
 * challenge uses these. The CDP Bazaar index reads the challenge too, so the
 * words agents search for come first. To go back to the full text for one
 * service, delete its line.
 */
export const CHALLENGE_DESCRIPTION_MAX = 200;

export const CHALLENGE_DESCRIPTIONS: Readonly<Record<string, string>> = {
  // Agent safety
  "token-risk":
    "Token safety check for any Base token: is this token safe, or a scam? Rug check of honeypot, tax, owner powers, holders, LP lock and proxy. Returns a 0-100 score and GO/HOLD/STOP.",
  sellability:
    "Can an agent SELL this Base token after buying? Honeypot check: security simulation, live transfer simulation from a real holder, sell tax and exit liquidity. Returns canSell with reasons.",
  "pre-trade-gate":
    "Pre-trade check before an agent buys a Base token: token risk, sellability, swap route, price impact and deployer in one GO/HOLD/STOP. An outage is HOLD. Covers Coinbase tokenized stocks.",
  "honeypot-check":
    "Honeypot check for any Base token: can you sell after you buy? Sell tax, owner powers, exit liquidity and deployer in one SAFE / CAUTION / AVOID verdict with reasons. Not financial advice.",
  "address-trust":
    "Who is this Base address? Reads its Coinbase onchain verification (KYC'd account) and Basename. Returns verified/named/anonymous and a trust score. Identity is a signal, not proof of honesty.",
  sanctions:
    "OFAC sanctions / AML screening of a wallet address against the US Treasury SDN list, before an agent pays or receives. Direct address match, GO/STOP receipt. For names use sanctions-name.",
  "sign-guard":
    "Check a transaction before signing: decodes calldata (approve, permit, transfer, batches), shows who gets power over what, screens the spender. GO/HOLD/STOP. Pure decode, no simulation.",
  "sol-token-verdict":
    "Solana token safety check, honeypot check and rug check for any SPL token: mint and freeze authority, Token-2022 traps, sellability, LP lock. SAFE / CAUTION / AVOID. Not financial advice.",
  "prompt-injection-check":
    "Prompt injection check for a web page, e-mail or tool result before your agent reads it: CLEAN / SUSPICIOUS / MALICIOUS with findings. Rules only, text not stored; clean is not a guarantee.",

  // Business and web
  "email-verify":
    "Email verification: syntax, live DNS (MX/A), disposable, role and typo-domain detection in one GO / HOLD / STOP verdict with reasons. No SMTP probe, so mailbox existence is not claimed.",
  "sanctions-name":
    "Sanctions screening for NAMES: a person or company against the U.S. Treasury OFAC SDN list, aliases included. GO / HOLD / STOP. Only a full-name match is a hit. Not a compliance determination.",
  "domain-check":
    "Domain age check from RDAP: days since registration, expiry, registrar, status codes, nameservers and DNSSEC in one GO / HOLD / STOP verdict. Spots new domains used in invoice and vendor fraud.",
  "company-lei":
    "Company LEI lookup in GLEIF, the global Legal Entity Identifier register: LEI code, legal name, status, jurisdiction, address. Only an exact name match is found; others come back as candidates.",
  "counterparty-check":
    "Counterparty check for a new vendor or invoice: domain age (RDAP), mail DNS, OFAC name list and global LEI register in one call. Returns GO / HOLD / STOP with every signal behind it.",
  weather:
    "Weather forecast for any place: temperature, humidity, wind, cloud, daily min/max and rain for 1-7 days. Pass city= or lat= and lon=. Data from MET Norway; forecasts, not station measurements.",
  "url-extract":
    "URL to Markdown: reads a public web page and returns its main content as clean Markdown or plain text, no menus or scripts. Server-rendered pages up to 2 MB; for JavaScript pages use web-extract.",
  "vat-check":
    "Validate an EU VAT number offline: country prefix, national format, and check digits for 8 countries. Says if the checksum or only the format was checked. Not proof of registration (no VIES call).",
  "iban-check":
    "Validate an IBAN offline: country length, structure and mod-97 checksum. Returns normalised form, country, SEPA membership and bank id. Names the failed check. Not proof the account exists.",
  "fx-convert":
    "Currency conversion for 30+ currencies at the European Central Bank daily reference rate, today or a past date. Returns amount, rate and the rate's real date. Not tradable quotes.",

  // Swap, stock and market data
  "safe-swap":
    "Safe swap for agents on Base: checks the token, applies your limits, then returns the best-route swap to sign, approval for the exact amount only. STOP names the failed rule. We never hold funds.",
  "swap-route":
    "Best swap route on Base for a token and USD size: deepest pool, estimated price impact, suggested slippage and minimum-out, gated on a honeypot and sell-tax check of the token you'd receive.",
  "tokenized-stock-price":
    "Tokenized stock price onchain on Base: symbol=AAPL gives the deepest pool's price, liquidity, 24h move and volume; no symbol lists every Coinbase stock. Can differ from NYSE. Not financial advice.",
  "stock-quote-check":
    "Tokenized stock quote check on Base: compares your route's price per share with the reference (Chainlink, else Coinbase NAV). OK, or STOP if too far off. Read-only. Not financial advice.",
  "token-price":
    "Token price API: crypto price lookup for any Base token by contract address. Current USD price, 24h change, liquidity and volume from DexScreener (highest-liquidity pair). No API key required.",
  "defi-tvl":
    "Top DeFi protocols ranked by TVL (DefiLlama) with 1d/7d change; no CEX, chains or bridges. Filter by chain=, category=, limit= up to 50. TVL shown is global, not per chain. Not financial advice.",
  "gas-oracle":
    "Current Base gas price: baseFee, maxPriorityFee and three suggestions (slow, normal, fast) in Gwei, live from the Base RPC. For agents that time or cost-estimate transactions.",
  "trending-tokens":
    "Trending tokens on Base: up to 15 pools ranked by live DEX activity (GeckoTerminal) with price, 24h change, volume, liquidity. Paid promotions listed apart. Trending is not safety.",

  // Office. holiday-calendar keeps its full text: with the short one it fell
  // from 2nd to 8th for "holiday calendar" in the Bazaar search (2027-01-01).
  "business-days":
    "Add business days to a date, or count them between two dates, for ~110 countries. Uses each country's weekend and national holidays and names every skipped day. Regional holidays listed apart.",
  "phone-check":
    "Phone number validation to E.164: cleans spacing, 00 prefix and trunk zero. Returns country, calling code, national number and length check. Offline: not proof the number is assigned or reachable.",

  // Everyday searches (2027-01-01). None of these came up in the first 20 results
  // for what it does ("web search", "funding rate", "translate text"), because the
  // text began with a pitch. They begin with the words a buyer types now.
  "web-search":
    "Web search API: pass query= and get ranked live results (title, URL, snippet, score) plus a one-paragraph answer built from them. 1-20 results. For facts newer than the model's training.",
  "web-extract":
    "Scrape web pages to clean text: up to 5 URLs per call, JavaScript rendered, so web apps and dashboards work too. Failed pages are listed with the reason; no charge if every URL fails.",
  "crypto-markets":
    "Crypto prices for the top coins by market cap: price, market cap, 24h change and volume from CoinGecko. limit= up to 100, vs= usd, eur and more. The whole market in one call. Not financial advice.",
  "yield-scout":
    "USDC yield comparison on Base: live stablecoin supply rates from Aave v3, Moonwell and Base Earn vaults, the best DeFi yield first, with yearly earnings for amount=. Not financial advice.",
  "polymarket-odds":
    "Polymarket odds for a prediction market: Yes/No probability, 24h volume, liquidity and resolution date. Search with query= (fed, btc) or a market slug. A probability, not financial advice.",
  "perp-funding":
    "Funding rate and open interest for a perpetual future across venues: symbol=BTC gives the weighted funding rate, who pays whom, basis and a neutral / elevated / extreme verdict. Not financial advice.",
  "wallet-tokens":
    "Wallet balance check on Base: ETH, WETH, USDC, USDbC, DAI and cbETH balances of any address with live USD values and a total. Only non-zero holdings are returned.",
  "tx-decode":
    "Transaction lookup on Base by hash: from, to, ETH value, status, gas used, block, method selector and nonce, straight from the Base RPC.",
  "base-block":
    "Block number and block data on Base: latest, finalized, safe, or any height or hash. Returns hash, timestamp, age, transaction count, gas used and base fee. Not mined yet: found:false.",
  "ai-translate":
    "Translate text to any language: up to 6,000 characters, and only the translation comes back. $0.03 up to 2,000 characters, $0.08 above; the 402 quotes the price for your text.",
  "ai-summarize":
    "Summarize text: articles, transcripts, email threads or reports of up to 16,000 characters become 3-5 precise bullet points as clean JSON. Send text=.",
  "file-convert":
    "Convert CSV to JSON, JSON to CSV, TSV, CSV to a Markdown table, or Markdown to HTML. Handles quoted fields; numbers and booleans get real types (typed=false turns it off). No model call.",
};

/** What the 402 challenge says about a service: the short text if there is one. */
export function challengeDescription(service: { id: string; description: string }): string {
  return Object.hasOwn(CHALLENGE_DESCRIPTIONS, service.id) ? CHALLENGE_DESCRIPTIONS[service.id] : service.description;
}
