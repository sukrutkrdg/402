import { withWhenToUse } from "./when-to-use";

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
    "Token safety check for any Base token: is this token safe, or a scam? Use before buying. Rug check of honeypot, tax, owner powers, holders, LP lock and proxy. 0-100 score and GO/HOLD/STOP.",
  sellability:
    "Can an agent SELL this Base token after buying? Use before the buy. Honeypot check: security simulation, live transfer simulation from a real holder, sell tax, exit liquidity. Returns canSell.",
  "pre-trade-gate":
    "Pre-trade check before an agent buys a Base token: token risk, sellability, swap route, price impact and deployer in one GO/HOLD/STOP. An outage is HOLD. Covers Coinbase tokenized stocks.",
  "honeypot-check":
    "Honeypot check for any Base token: can you sell after you buy? Use before buying. Sell tax, owner powers, exit liquidity and deployer in one SAFE / CAUTION / AVOID verdict. Not financial advice.",
  "address-trust":
    "Who is this Base address? Use before paying a stranger. Reads its Coinbase onchain verification (KYC'd account) and Basename. Returns a trust score. Identity is a signal, not proof of honesty.",
  sanctions:
    "OFAC sanctions / AML screening of a wallet address against the US Treasury SDN list, before an agent pays or receives. Direct address match, GO/STOP receipt. For names use sanctions-name.",
  "sign-guard":
    "Check a transaction before signing: decodes calldata (approve, permit, transfer, batches), shows who gets power over what, screens the spender. GO/HOLD/STOP. Pure decode, no simulation.",
  "sol-token-verdict":
    "Solana token safety check, honeypot check and rug check for any SPL token. Use before buying. Mint and freeze authority, Token-2022 traps, sellability, LP lock. SAFE/CAUTION/AVOID. Not advice.",
  "prompt-injection-check":
    "Prompt injection check for a web page, e-mail or tool result before your agent reads it: CLEAN / SUSPICIOUS / MALICIOUS with findings. Rules only, text not stored; clean is not a guarantee.",

  // Business and web
  "email-verify":
    "Email verification: syntax, live DNS (MX/A), disposable, role and typo-domain detection in one GO / HOLD / STOP verdict. Use before sending or sign-up. No SMTP probe: mailbox not confirmed.",
  "sanctions-name":
    "Sanctions screening for NAMES: a person or company against the U.S. Treasury OFAC SDN list, aliases included. Use before paying or onboarding. Full-name match only. Not a compliance determination.",
  "domain-check":
    "Domain age check from RDAP: days since registration, expiry, registrar, status, nameservers and DNSSEC. GO / HOLD / STOP. Use before paying an invoice, to spot the new domains used in vendor fraud.",
  "company-lei":
    "Company LEI lookup in GLEIF, the global Legal Entity Identifier register: LEI code, legal name, status, address. Use to verify a company. Exact name match only; others come back as candidates.",
  "counterparty-check":
    "Counterparty check to run before paying a new vendor or invoice: domain age (RDAP), mail DNS, OFAC name list and global LEI register in one call. GO / HOLD / STOP with every signal behind it.",
  weather:
    "Weather forecast for any place: temperature, humidity, wind, cloud, daily min/max and rain for 1-7 days. Use when a plan depends on the weather. Pass city= or lat= and lon=. Data from MET Norway.",
  "url-extract":
    "URL to Markdown: returns a web page's main content as clean Markdown or plain text. Use when an agent must read a page. Server-rendered pages up to 2 MB; for JavaScript pages use web-extract.",
  "vat-check":
    "Validate an EU VAT number offline: country prefix, national format, and check digits for 8 countries. Use before issuing an invoice. Says what was checked. Not proof of registration (no VIES).",
  "iban-check":
    "Validate an IBAN offline: country length, structure and mod-97 checksum. Use before a bank transfer. Returns normalised form, country, SEPA membership and bank id. Not proof the account exists.",
  "fx-convert":
    "Currency conversion for 30+ currencies at the European Central Bank daily reference rate, today or a past date. Use for invoices and reports. Returns the rate's real date. Not tradable quotes.",

  // Swap, stock and market data
  "safe-swap":
    "Safe swap for agents on Base. Use to buy or sell a token: checks it, applies your limits, returns the best-route swap to sign, exact approval only. STOP names the failed rule. We never hold funds.",
  "swap-route":
    "Best swap route on Base for a token and USD size: deepest pool, price impact, suggested slippage and minimum-out. Use before a swap. Gated on a honeypot and sell-tax check of the token.",
  "tokenized-stock-price":
    "Tokenized stock price onchain on Base: symbol=AAPL gives the deepest pool's price, liquidity, 24h move; no symbol lists all. Use before a stock trade. Can differ from NYSE. Not financial advice.",
  "stock-quote-check":
    "Tokenized stock quote check on Base: compares your route's price per share with the reference (Chainlink, else Coinbase NAV). Use before signing a stock swap. OK or STOP. Not financial advice.",
  "token-price":
    "Token price API: crypto price lookup for any Base token by contract address. USD price, 24h change, liquidity and volume from DexScreener. Use to value a token before a trade. No API key required.",
  "defi-tvl":
    "Top DeFi protocols ranked by TVL (DefiLlama) with 1d/7d change. Use to compare protocols by size. Filter by chain=, category=, limit= up to 50. Global TVL, not per chain. Not financial advice.",
  "gas-oracle":
    "Current Base gas price: baseFee, maxPriorityFee and three suggestions (slow, normal, fast) in Gwei, live from the Base RPC. For agents that time or cost-estimate transactions.",
  "trending-tokens":
    "Trending tokens on Base: up to 15 pools ranked by live DEX activity (GeckoTerminal) with price, 24h change, volume. Use to find what is moving. Paid promotions apart. Trending is not safety.",

  // Office. holiday-calendar keeps its full text: with the short one it fell
  // from 2nd to 8th for "holiday calendar" in the Bazaar search (2027-01-01).
  "business-days":
    "Add business days to a date, or count them between two dates, for ~110 countries, with weekends and national holidays; every skipped day is named. Use for due dates. Regional holidays apart.",
  "phone-check":
    "Phone number validation to E.164: cleans spacing, 00 prefix and trunk zero. Returns country, calling code, national number. Use before saving or texting a number. Not proof it is assigned.",

  // Everyday searches (2027-01-01). None of these came up in the first 20 results
  // for what it does ("web search", "funding rate", "translate text"), because the
  // text began with a pitch. They begin with the words a buyer types now.
  "web-search":
    "Web search API: pass query= and get ranked live results (title, URL, snippet, score) plus a one-paragraph answer built from them. 1-20 results. Use for facts newer than the model's training.",
  "web-extract":
    "Scrape web pages to clean text: up to 5 URLs per call, JavaScript rendered. Use for web apps and pages a plain fetch cannot read. Failed pages are listed; no charge if every URL fails.",
  "crypto-markets":
    "Crypto prices for the top coins by market cap: price, market cap, 24h change and volume from CoinGecko. Use for the whole market in one call. limit= up to 100, vs= usd, eur. Not financial advice.",
  "yield-scout":
    "USDC yield comparison on Base: live stablecoin supply rates from Aave v3, Moonwell and Base Earn vaults, the best DeFi yield first. Use before lending idle USDC. Not financial advice.",
  "polymarket-odds":
    "Polymarket odds for a prediction market: Yes/No probability, 24h volume, liquidity, resolution date. Use to see how likely an event is priced. query= (fed, btc) or a slug. Not financial advice.",
  "perp-funding":
    "Funding rate and open interest for a perpetual future across venues: symbol=BTC gives the weighted funding rate, who pays whom, basis. Use before opening a perp position. Not financial advice.",
  "wallet-tokens":
    "Wallet balance check on Base: ETH, WETH, USDC, USDbC, DAI and cbETH balances of any address with live USD values and a total. Use before a payment, to see if a wallet can cover it.",
  "tx-decode":
    "Transaction lookup on Base by hash: from, to, ETH value, status, gas used, block, method selector and nonce, straight from the Base RPC. Use to confirm that a payment went through.",
  "base-block":
    "Block number and block data on Base: latest, finalized, safe, or any height or hash. Hash, timestamp, age, transaction count, gas, base fee. Use to date an event or check finality.",
  "ai-translate":
    "Translate text to any language: up to 6,000 characters, only the translation comes back. Use when a reader needs another language. $0.03 up to 2,000 characters, $0.08 above; the 402 quotes it.",
  "ai-summarize":
    "Summarize text: articles, transcripts, email threads or reports of up to 16,000 characters become 3-5 precise bullet points as clean JSON. Use when a text is too long to read. Send text=.",
  "file-convert":
    "Convert CSV to JSON, JSON to CSV, TSV, CSV to a Markdown table, or Markdown to HTML. Use when a tool needs another format. Handles quoted fields; numbers and booleans get real types. No model call.",

  // Added on 2027-01-01 with the sentence that says when to use them
  "bic-check":
    "Validate a BIC/SWIFT code offline (ISO 9362): length, bank/country/location/branch layout, head office vs branch, test-BIC flag. Use before a wire transfer. Structure only, not proof the bank is live.",
  "tax-id-check":
    "Offline tax/customs id formats: EORI, US EIN/SSN, UK NINO, AU ABN (checksum), TR VKN/TCKN (checksum), CA BN. kind= selects one. Use before invoicing. Not proof of registration.",
  "address-check":
    "Structural address check: country, street, city, and postal pattern for common countries (TR, US, GB, DE, FR, NL, …). Use before shipping. Returns a one-line form and issues. Not proof of delivery.",
  "tracking-detect":
    "Guess UPS / FedEx / USPS / DHL / DPD / TNT / TR carriers from tracking-number shape, with the tracking URL. Use when you have a number but no carrier. Live parcel status is NOT fetched.",
  "hs-code":
    "Map a short product description to likely HS chapter/heading hints (electronics, apparel, coffee, pharma, …). Use before filling in a customs form. Keyword table, not a binding classification.",
  "url-risk":
    "Heuristic URL risk: scheme, IP hosts, deep subdomains, credential-themed labels, sensitive paths, optional brand= lookalike. Use before opening a link. GO/HOLD/STOP. Not a malware scan.",
  "receipt-parse":
    "Heuristic extraction from invoice/receipt text: totals, amounts, VAT hints, IBANs, dates, emails, invoice numbers. Use when booking an expense. Not OCR: convert a scan to text first.",
  "ssl-check":
    "TLS certificate probe for host=: subject, issuer, validFrom/validTo, daysRemaining, fingerprint, trust. STOP if expired, HOLD if untrusted or ending soon. Use to catch a certificate before it expires.",
  "sol-price":
    "Solana token price API: spot USD crypto price for any SPL mint from the deepest DEX pair (DexScreener), with FDV. Use to value a Solana token. No DEX price found: not charged. Not advice.",
  "token-pools":
    "Lists every DEX pool for a Base token (pair address, DEX, quote symbol, price, liquidity, 24h volume), sorted by liquidity. Use to find where, and how deep, a token can be traded.",
  "token-momentum":
    "Price change and trading volume across 1h, 6h and 24h windows for a Base token, plus a trend read (strong_up to strong_down). Use before entering, to see more than one 24h number.",
  "settlement-line":
    "Turn a USDC settlement into bookkeeping lines: amount, accounts, memo, optional Base tx= enrichment. Use after a payment, to record it. Journal JSON plus a two-line CSV. Not tax advice.",
  "bank-csv":
    "Parse a bank CSV (comma/semicolon/tab, quoted fields) and map common headers (date/amount/debit/credit/balance, TR aliases) into one schema. Use before bookkeeping. Up to 500 rows. Best-effort.",
};

/**
 * What the 402 challenge says about a service: the short text if there is one, else
 * the catalogue text with the sentence that says when to use it. Never more than 500
 * characters: Coinbase refuses to settle a payment whose description is longer.
 */
export function challengeDescription(service: { id: string; description: string }): string {
  if (Object.hasOwn(CHALLENGE_DESCRIPTIONS, service.id)) return CHALLENGE_DESCRIPTIONS[service.id];
  return withWhenToUse(service.id, service.description.replace(/^🆕\s*/u, ""));
}
