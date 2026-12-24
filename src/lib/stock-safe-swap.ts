/**
 * stock-safe-swap — check, then trade a Coinbase tokenized stock, in one call.
 *
 * Buys (USDC → stock) or sells (stock → USDC) a Coinbase B20 stock on Base and
 * returns a guarded, ready-to-sign transaction, or STOP with the failed rule.
 *
 * Every rule must pass. Nothing is relaxed for a stock:
 *   1. Eligibility. Coinbase's tokenized stocks are not offered to US persons.
 *      The caller must state notUsPerson=1, and a request from a US IP is
 *      refused. The stock's own transfer policy must let the taker receive it.
 *   2. The stock: on Coinbase's roster, transfers not paused, pre-trade-gate GO
 *      (issuance, transfer policy, wallet eligibility, DEX premium, route impact).
 *      HOLD is a STOP here.
 *   3. Price: the route's effective price per share against the reference
 *      (Chainlink, else Coinbase NAV, else the listed share's last price). On
 *      2026-12-16 LiFi quoted four illiquid stocks 10-1000x above their real
 *      price; that is what this rule exists for. Only OK passes, and the
 *      minimum the route guarantees must stay inside the STOP band too.
 *   4. The transaction: LiFi's Diamond as target and approval spender, Base,
 *      sent from and paid out to the taker, no ETH, exactly the amount asked,
 *      the right output token.
 *
 * We never hold funds or keys. Not financial advice.
 */

import "server-only";
import { createPublicClient, decodeFunctionData, erc20Abi, getAddress, parseAbi, type Address, type Hex } from "viem";
import { base } from "viem/chains";
import { baseTransport } from "./base-transport";
import { withBuilderCode } from "./builder-attribution";
import { stockLiquidityFor } from "./stock-liquidity-map";
import { preTradeGate } from "./gate";
import { findStockBySymbol, type TokenizedStock } from "./tokenized-stocks";
import { corporateActionCheck, quoteDecision, stockReference } from "./stock-quote-check";

const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
/** LiFi's address for the chain's native coin (ETH on Base). */
export const NATIVE = "0x0000000000000000000000000000000000000000";
/** Chainlink ETH / USD on Base: prices an ETH-funded buy against the stock's reference. */
const ETH_USD_FEED = "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70";
// Chainlink ETH/USD on Base updates at least every 20 min (heartbeat); an hour old means it stalled.
const ETH_FEED_MAX_AGE_S = 3600;
const feedAbi = parseAbi(["function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)"]);

/** ETH/USD from Chainlink on Base, or null when unreadable or stale. */
export async function ethUsd(): Promise<{ price: number; ageSec: number } | null> {
  try {
    const c = createPublicClient({ chain: base, transport: baseTransport(6000) });
    const r = await c.readContract({ address: ETH_USD_FEED, abi: feedAbi, functionName: "latestRoundData" });
    const price = Number(r[1]) / 1e8;
    const ageSec = Math.floor(Date.now() / 1000) - Number(r[3]);
    return price > 0 && ageSec <= ETH_FEED_MAX_AGE_S ? { price, ageSec } : null;
  } catch {
    return null;
  }
}
/** LiFi's Diamond on Base: the only contract a stock swap may target or be approved for. */
export const LIFI_DIAMOND = "0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae";
/** Each stock token's decimals, read from the token itself (all 8 so far), cached per instance. */
const stockDecimalsCache = new Map<string, number>();
export async function stockDecimals(token: string): Promise<number> {
  const k = token.toLowerCase();
  const hit = stockDecimalsCache.get(k);
  if (hit !== undefined) return hit;
  let d: number;
  try {
    const c = createPublicClient({ chain: base, transport: baseTransport(6000) });
    d = Number(await c.readContract({ address: getAddress(token), abi: erc20Abi, functionName: "decimals" }));
  } catch {
    throw new Error("Base RPC unreachable: could not read the stock token's decimals — not charged, retry shortly");
  }
  if (!Number.isInteger(d) || d < 0 || d > 36) throw new Error(`the stock token reports ${d} decimals — refused, not charged`);
  stockDecimalsCache.set(k, d);
  return d;
}

export interface Check {
  rule: string;
  ok: boolean;
  detail: string;
}

/** US and its territories: Coinbase's tokenized stocks are not offered there (Reg S). */
export const US_JURISDICTIONS = new Set(["US", "PR", "GU", "VI", "AS", "MP", "UM"]);
/** Comprehensively sanctioned (OFAC / EU / UK): Cuba, Iran, North Korea, Syria. */
export const SANCTIONED_COUNTRIES = new Set(["CU", "IR", "KP", "SY"]);
/** Sanctioned regions of Ukraine (ISO 3166-2): Crimea 43, Sevastopol 40, Donetsk 14, Luhansk 09. */
export const SANCTIONED_UA_REGIONS = new Set(["43", "40", "14", "09"]);

/** Pure: may this caller trade a tokenized stock at all? */
export function eligibilityChecks(notUsPerson: string | undefined, requestCountry: string | undefined, requestRegion?: string): Check[] {
  const stated = /^(1|true|yes)$/i.test((notUsPerson || "").trim());
  const country = (requestCountry || "").trim().toUpperCase();
  const region = (requestRegion || "").trim().toUpperCase().replace(/^UA-/, "");
  // Fail closed: an unknown country (Tor, no geo header) or a Ukrainian request whose region
  // can't be read could come from a blocked place, so neither passes (audit 2026-12-24).
  const unknownCountry = !/^[A-Z]{2}$/.test(country);
  const unknownUaRegion = country === "UA" && !region;
  const sanctioned = SANCTIONED_COUNTRIES.has(country) || (country === "UA" && SANCTIONED_UA_REGIONS.has(region));
  return [
    {
      rule: "caller states it is not a US person",
      ok: stated,
      detail: stated ? "notUsPerson=1" : "Coinbase's tokenized stocks are not offered to US persons; pass notUsPerson=1 to state you are not one",
    },
    {
      rule: "request does not come from the US",
      ok: !unknownCountry && !US_JURISDICTIONS.has(country),
      detail: unknownCountry
        ? "request country could not be determined (VPN/Tor or no geo data): tokenized stocks need a known, eligible country"
        : `request country ${country}`,
    },
    {
      rule: "request does not come from a sanctioned jurisdiction",
      ok: !sanctioned && !unknownUaRegion,
      detail: unknownUaRegion
        ? "request from Ukraine but the region could not be determined, so the occupied regions can't be ruled out"
        : sanctioned
        ? `request from ${country}${region ? "-" + region : ""}: comprehensively sanctioned (OFAC / EU / UK); tokenized stocks are not offered there`
        : "not Cuba, Iran, North Korea, Syria or the occupied regions of Ukraine",
    },
  ];
}

/**
 * Pure: the caller's own limits, checked on the worst fill the route can be held to (its minimum
 * output), not only on the estimate. limitPrice is USD per share: the most a buy may pay, the least
 * a sell may receive. maxPremiumBps tightens the default band: the most the worst fill may sit
 * against the caller, versus the reference.
 */
export function limitChecks(opts: {
  side: "buy" | "sell";
  usdc: number;
  shares: number;
  sharesMin: number | null;
  usdcMin: number | null;
  reference: number;
  limitPrice: number | null;
  maxPremiumBps: number | null;
}): Check[] {
  const { side, usdc, shares, reference, limitPrice, maxPremiumBps } = opts;
  if (limitPrice === null && maxPremiumBps === null) return [];
  const worst =
    side === "buy"
      ? opts.sharesMin && opts.sharesMin > 0 ? usdc / opts.sharesMin : usdc / shares
      : opts.usdcMin && opts.usdcMin > 0 ? opts.usdcMin / shares : usdc / shares;
  const out: Check[] = [];
  if (limitPrice !== null) {
    out.push({
      rule: side === "buy" ? `pay at most $${limitPrice} per share` : `receive at least $${limitPrice} per share`,
      ok: side === "buy" ? worst <= limitPrice : worst >= limitPrice,
      detail: `worst fill $${worst.toFixed(4)} per share`,
    });
  }
  if (maxPremiumBps !== null) {
    const bps = Math.round((side === "buy" ? worst / reference - 1 : reference / worst - 1) * 10_000);
    out.push({
      rule: `worst fill at most ${(maxPremiumBps / 100).toFixed(2)}% against the reference`,
      ok: bps <= maxPremiumBps,
      detail: `worst fill ${bps >= 0 ? "+" : ""}${(bps / 100).toFixed(2)}% against you vs reference $${reference.toFixed(4)}`,
    });
  }
  return out;
}

/** Pure: is the route's price sane against the reference? Buys pay USDC per share; sells receive it. */
export function priceCheck(opts: {
  side: "buy" | "sell";
  usdc: number;
  shares: number;
  sharesMin: number | null;
  usdcMin: number | null;
  reference: number;
  referenceFrozen: boolean;
}): { check: Check; worst: Check; deviationBps: number } {
  const { side, usdc, shares, reference, referenceFrozen } = opts;
  const effective = usdc / shares;
  // Positive = worse for the caller: paying above the reference, or selling below it.
  const devBps = Math.round((side === "buy" ? effective / reference - 1 : reference / effective - 1) * 10_000);
  const { decision, okBps, stopBps } = quoteDecision(devBps, referenceFrozen);
  // The least the route promises: the worst fill the caller can be held to.
  const worstEff =
    side === "buy"
      ? opts.sharesMin && opts.sharesMin > 0 ? usdc / opts.sharesMin : null
      : opts.usdcMin && opts.usdcMin > 0 ? opts.usdcMin / shares : null;
  const worstBps = worstEff === null ? null : Math.round((side === "buy" ? worstEff / reference - 1 : reference / worstEff - 1) * 10_000);
  const pct = (b: number) => `${(b / 100).toFixed(2)}%`;
  return {
    deviationBps: devBps,
    check: {
      rule: `price within ${okBps / 100}% of the reference`,
      ok: decision === "OK",
      detail: `effective $${effective.toFixed(4)} per share vs reference $${reference.toFixed(4)} (${devBps >= 0 ? "+" : ""}${pct(devBps)} against you; STOP beyond ${pct(stopBps)})`,
    },
    worst: {
      rule: "the route's guaranteed minimum stays inside the stop band",
      ok: worstBps !== null && Math.abs(worstBps) <= stopBps,
      detail: worstBps === null ? "the route returned no minimum output" : `worst fill ${worstBps >= 0 ? "+" : ""}${pct(worstBps)} against you`,
    },
  };
}

export interface LifiTx {
  tool?: string;
  action?: { fromToken?: { address?: string }; toToken?: { address?: string }; fromAmount?: string; fromAddress?: string; toAddress?: string };
  estimate?: { toAmount?: string; toAmountMin?: string; approvalAddress?: string; feeCosts?: { amountUSD?: string }[]; gasCosts?: { amountUSD?: string }[] };
  transactionRequest?: { to?: string; from?: string; data?: string; value?: string; chainId?: number; gasLimit?: string };
}

/**
 * LiFi's same-chain swap entry points (GenericSwapFacetV3 + the legacy generic one). All take
 * (transactionId, integrator, referrer, receiver, minAmountOut, swapData). A transaction that is
 * none of them is refused: we only hand out calldata we can read (audit 2026-12-24).
 */
const LIFI_SWAP_ABI = parseAbi([
  "struct SwapData { address callTo; address approveTo; address sendingAssetId; address receivingAssetId; uint256 fromAmount; bytes callData; bool requiresDeposit; }",
  "function swapTokensGeneric(bytes32 _transactionId, string _integrator, string _referrer, address _receiver, uint256 _minAmountOut, SwapData[] _swapData)",
  "function swapTokensSingleV3ERC20ToERC20(bytes32 _transactionId, string _integrator, string _referrer, address _receiver, uint256 _minAmountOut, SwapData _swapData)",
  "function swapTokensSingleV3ERC20ToNative(bytes32 _transactionId, string _integrator, string _referrer, address _receiver, uint256 _minAmountOut, SwapData _swapData)",
  "function swapTokensSingleV3NativeToERC20(bytes32 _transactionId, string _integrator, string _referrer, address _receiver, uint256 _minAmountOut, SwapData _swapData)",
  "function swapTokensMultipleV3ERC20ToERC20(bytes32 _transactionId, string _integrator, string _referrer, address _receiver, uint256 _minAmountOut, SwapData[] _swapData)",
  "function swapTokensMultipleV3ERC20ToNative(bytes32 _transactionId, string _integrator, string _referrer, address _receiver, uint256 _minAmountOut, SwapData[] _swapData)",
  "function swapTokensMultipleV3NativeToERC20(bytes32 _transactionId, string _integrator, string _referrer, address _receiver, uint256 _minAmountOut, SwapData[] _swapData)",
]);

type LifiSwapStep = { sendingAssetId: string; receivingAssetId: string; fromAmount: bigint };

/** Pure: the receiver, minimum and swap steps the LiFi calldata actually encodes, or null. */
export function decodeLifiSwap(data: string | undefined): { fn: string; receiver: string; minOut: bigint; steps: LifiSwapStep[] } | null {
  if (!data || !/^0x[0-9a-fA-F]+$/.test(data)) return null;
  try {
    const d = decodeFunctionData({ abi: LIFI_SWAP_ABI, data: data as Hex });
    const [, , , receiver, minOut, sd] = d.args as unknown as [string, string, string, string, bigint, LifiSwapStep | LifiSwapStep[]];
    const steps = Array.isArray(sd) ? sd : [sd];
    if (!steps.length) return null;
    return { fn: d.functionName, receiver: receiver.toLowerCase(), minOut, steps };
  } catch {
    return null;
  }
}

/** Pure: guard the LiFi transaction before anyone signs it. */
export function guardLifiTransaction(q: LifiTx, want: { sellToken: string; buyToken: string; amountBaseUnits: string; taker: string }): Check[] {
  const tx = q.transactionRequest ?? {};
  const lc = (s?: string) => (s ?? "").toLowerCase();
  const taker = lc(want.taker);
  // Calldata as 32-byte words after the selector: an address or amount argument
  // is one whole word, so matching words (not substrings) cannot be fooled by a
  // value that merely contains the address or the number.
  const body = lc(tx.data).replace(/^0x/, "").slice(8);
  const words = new Set<string>();
  for (let i = 0; i + 64 <= body.length; i += 64) words.add(body.slice(i, i + 64));
  const word = (addr: string) => addr.replace(/^0x/, "").padStart(64, "0");
  let minWord: string | null = null;
  try {
    const m = BigInt(q.estimate?.toAmountMin ?? "");
    if (m > 0n) minWord = m.toString(16).padStart(64, "0");
  } catch {
    minWord = null;
  }
  let value = -1n;
  try {
    value = BigInt(tx.value ?? "0");
  } catch {
    value = -1n;
  }
  const dec = decodeLifiSwap(tx.data);
  let quotedMin = -1n;
  try {
    quotedMin = BigInt(q.estimate?.toAmountMin ?? "");
  } catch {
    quotedMin = -1n;
  }
  const asset = (a: string) => (lc(a) === NATIVE || lc(a) === "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" ? NATIVE : lc(a));
  const first = dec?.steps[0];
  const last = dec?.steps[dec.steps.length - 1];
  return [
    { rule: "known swap contract (LiFi Diamond)", ok: lc(tx.to) === LIFI_DIAMOND, detail: `transaction targets ${tx.to ?? "nothing"}` },
    {
      rule: "calldata decodes as a LiFi same-chain swap",
      ok: dec !== null,
      detail: dec ? dec.fn : `unreadable selector ${(tx.data ?? "").slice(0, 10) || "none"}`,
    },
    {
      rule: "decoded receiver is your wallet",
      ok: !!dec && dec.receiver === taker,
      detail: dec ? `receiver ${dec.receiver}` : "not decoded",
    },
    {
      rule: "decoded minimum at least the quoted minimum",
      ok: !!dec && quotedMin > 0n && dec.minOut >= quotedMin,
      detail: dec ? `minAmountOut ${dec.minOut} vs quoted ${q.estimate?.toAmountMin ?? "none"}` : "not decoded",
    },
    {
      rule: "decoded swap sells exactly the amount asked, and buys the token asked",
      ok:
        !!first && !!last &&
        asset(first.sendingAssetId) === asset(want.sellToken) &&
        first.fromAmount.toString() === want.amountBaseUnits &&
        asset(last.receivingAssetId) === asset(want.buyToken),
      detail: first && last ? `sells ${first.fromAmount} of ${first.sendingAssetId}, buys ${last.receivingAssetId}` : "not decoded",
    },
    { rule: "Base mainnet", ok: Number(tx.chainId) === 8453, detail: `chainId ${tx.chainId}` },
    { rule: "sent from your wallet", ok: lc(tx.from) === taker, detail: `from ${tx.from}` },
    {
      rule: "pays out to your wallet",
      ok: lc(q.action?.toAddress) === taker && words.has(word(taker)),
      detail: `receiver ${q.action?.toAddress ?? "unknown"}`,
    },
    {
      rule: "the transaction enforces the quoted minimum",
      ok: minWord !== null && words.has(minWord),
      detail: minWord === null ? "no minimum quoted" : `minimum ${q.estimate!.toAmountMin} base units ${words.has(minWord) ? "is" : "is NOT"} in the calldata`,
    },
    {
      rule: "approval only for the swap contract",
      ok: lc(q.estimate?.approvalAddress) === LIFI_DIAMOND,
      detail: `approval spender ${q.estimate?.approvalAddress ?? "none given"}`,
    },
    lc(want.sellToken) === NATIVE
      ? { rule: "sends exactly the ETH sold", ok: value.toString() === want.amountBaseUnits, detail: `value ${value} wei` }
      : { rule: "no ETH sent", ok: value === 0n, detail: `value ${tx.value ?? "0"} wei` },
    {
      rule: "sells exactly the amount asked",
      ok: lc(q.action?.fromToken?.address) === lc(want.sellToken) && q.action?.fromAmount === want.amountBaseUnits,
      detail: `sells ${q.action?.fromAmount ?? "?"} base units of ${q.action?.fromToken?.address ?? "?"}`,
    },
    {
      rule: "buys the token asked",
      ok: lc(q.action?.toToken?.address) === lc(want.buyToken),
      detail: `buys ${q.action?.toToken?.address ?? "?"}`,
    },
  ];
}

function toBaseUnits(amount: string, decimals: number): string {
  const [w, f = ""] = amount.split(".");
  if (f.length > decimals) throw new Error(`amount has more than ${decimals} decimals`);
  return (BigInt(w || "0") * 10n ** BigInt(decimals) + BigInt((f + "0".repeat(decimals)).slice(0, decimals) || "0")).toString();
}

async function lifiTx(from: string, to: string, amountBaseUnits: string, taker: string, slippageBps: number): Promise<LifiTx> {
  const url =
    `https://li.quest/v1/quote?fromChain=8453&toChain=8453&fromToken=${from}&toToken=${to}` +
    `&fromAmount=${amountBaseUnits}&fromAddress=${taker}&toAddress=${taker}&slippage=${slippageBps / 10_000}`;
  let res: Response;
  try {
    res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new Error("Route (LiFi) unreachable — not charged, retry shortly");
  }
  const j = (await res.json().catch(() => ({}))) as LifiTx & { message?: string };
  if (!res.ok || !j.transactionRequest || !j.estimate?.toAmount) {
    throw new Error(`No route for this stock at this size (LiFi: ${j.message ?? res.status}) — not charged`);
  }
  return j;
}

async function walletState(token: string, taker: Address, need: bigint) {
  try {
    const c = createPublicClient({ chain: base, transport: baseTransport(6000) });
    if (token === NATIVE) return { enough: (await c.getBalance({ address: taker })) >= need, approved: true };
    const [bal, allowance] = await Promise.all([
      c.readContract({ address: getAddress(token), abi: erc20Abi, functionName: "balanceOf", args: [taker] }),
      c.readContract({ address: getAddress(token), abi: erc20Abi, functionName: "allowance", args: [taker, getAddress(LIFI_DIAMOND)] }),
    ]);
    return { enough: bal >= need, approved: allowance >= need };
  } catch {
    return null;
  }
}

export async function stockSafeSwap(params: Record<string, string>) {
  const sell = (params.sell || "").trim();
  const buy = (params.buy || "").trim();
  const amount = (params.amount || "").trim();
  const taker = (params.taker || "").trim();
  if (!sell || !buy) throw new Error("sell and buy are required: one is USDC (or ETH when buying), the other a Coinbase stock (NVDA, NVDAc or its 0x address)");
  if (!/^\d*\.?\d+$/.test(amount) || Number(amount) <= 0) throw new Error("amount must be a positive number of the token you sell, e.g. 100");
  if (!/^0x[0-9a-fA-F]{40}$/.test(taker)) throw new Error("taker is required: the 0x… wallet that will sign and send the swap");
  const isUsdc = (t: string) => t.toUpperCase() === "USDC" || t.toLowerCase() === USDC;
  const isEth = (t: string) => t.toUpperCase() === "ETH" || t.toLowerCase() === NATIVE || t.toLowerCase() === "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
  if (isEth(buy)) throw new Error("selling a stock pays out USDC: set buy=USDC");
  const payEth = isEth(sell);
  const payStable = isUsdc(sell) || payEth;
  if (payStable === isUsdc(buy)) throw new Error("one side must be USDC (or ETH when buying) and the other a Coinbase tokenized stock");
  const side: "buy" | "sell" = payStable ? "buy" : "sell";
  const payToken = payEth ? NATIVE : USDC;
  const payDecimals = payEth ? 18 : 6;
  const paySym = payEth ? "ETH" : "USDC";
  const stockQ = side === "buy" ? buy : sell;
  const stock: TokenizedStock | null = await findStockBySymbol(stockQ);
  if (!stock) throw new Error(`${stockQ} is not a Coinbase tokenized stock on Base — not charged. For other tokens use safe-swap.`);
  const stockAddr = stock.token.toLowerCase();
  const maxTradeUsd = params.maxTradeUsd ? Number(params.maxTradeUsd) : null;
  if (maxTradeUsd !== null && !(maxTradeUsd > 0)) throw new Error("maxTradeUsd must be a positive number");
  const limitPrice = params.limitPrice ? Number(params.limitPrice) : null;
  if (limitPrice !== null && !(limitPrice > 0)) throw new Error("limitPrice is USD per share and must be positive — not charged");
  const maxPremiumBps = params.maxPremiumBps ? Number(params.maxPremiumBps) : null;
  if (maxPremiumBps !== null && (!Number.isInteger(maxPremiumBps) || maxPremiumBps < 0 || maxPremiumBps > 500)) throw new Error("maxPremiumBps is in bps: 0–500 — not charged");
  const slippageBps = params.slippage ? Number(params.slippage) : 50;
  if (!Number.isInteger(slippageBps) || slippageBps <= 0 || slippageBps > 300) throw new Error("slippage is in bps: 1–300 (default 50)");
  const sellToken = side === "buy" ? payToken : stockAddr;
  const buyToken = side === "buy" ? stockAddr : USDC;
  const STOCK_DECIMALS = await stockDecimals(stockAddr);
  const amountBaseUnits = toBaseUnits(amount, side === "buy" ? payDecimals : STOCK_DECIMALS);

  const checks: Check[] = [...eligibilityChecks(params.notUsPerson, params.requestCountry, params.requestRegion)];
  const head = { side, stock: { symbol: stock.sym, ticker: stock.ticker, name: stock.name, token: getAddress(stock.token) }, sell, buy, amount, taker };
  const stop = (reason: string, extra: Record<string, unknown> = {}) => ({
    decision: "STOP" as const,
    reason,
    ...head,
    checks,
    ...extra,
    transaction: null,
    checkedAt: new Date().toISOString(),
  });
  // Eligibility first: no route is fetched for a caller who may not trade.
  if (checks.some((c) => !c.ok)) return stop(checks.filter((c) => !c.ok).map((c) => `${c.rule}: ${c.detail}`).join("; "));

  // 1. The stock and the reference, in parallel.
  // Market structure (venue, Aave collateral overhang, incentives): context for sizing, never a gate.
  const marketP =
    process.env.NODE_ENV === "test" && process.env.MERKL_IN_TESTS !== "1" ? Promise.resolve(null) : stockLiquidityFor(stock.token, stock.sym).catch(() => null);
  const [{ fair, reference }, eth] = await Promise.all([stockReference(stock.token), payEth ? ethUsd() : Promise.resolve(null)]);
  const ref = reference?.price ?? null;
  if (payEth) checks.push({ rule: "ETH/USD from Chainlink, fresh", ok: eth !== null, detail: eth ? `$${eth.price.toFixed(2)}, ${Math.round(eth.ageSec / 60)} min old` : "Chainlink ETH / USD unreadable or older than 1 h" });
  // What the buy spends, in USD: USDC as is, ETH at Chainlink's price.
  const payUsd = side === "buy" ? (payEth ? (eth ? Number(amount) * eth.price : null) : Number(amount)) : null;
  const usdGuess = side === "buy" ? payUsd : ref ? Number(amount) * ref : null;
  const gate = (await preTradeGate({
    address: stock.token,
    amountUsd: String(Math.max(1, Math.round(usdGuess ?? 100))),
    ...(side === "buy" ? { wallet: taker } : {}),
  })) as { decision?: string; recommendation?: string; receipt?: { observedRisks?: string[] } };
  checks.push({
    rule: "stock checks pass (pre-trade-gate GO)",
    ok: gate.decision === "GO",
    detail: gate.decision === "GO" ? gate.recommendation ?? "GO" : `${gate.decision}: ${(gate.receipt?.observedRisks ?? []).join("; ") || gate.recommendation || "not GO"}`,
  });
  checks.push({ rule: "a reference price exists", ok: ref !== null, detail: reference ? `${reference.source} ${reference.price}` : "no Chainlink feed, NAV or market price" });
  checks.push(corporateActionCheck(fair));
  if (maxTradeUsd !== null) {
    checks.push({ rule: `trade at most ${maxTradeUsd}`, ok: usdGuess !== null && usdGuess <= maxTradeUsd, detail: usdGuess === null ? "trade size unknown" : `~${usdGuess.toFixed(2)}` });
  }
  if (checks.some((c) => !c.ok)) {
    // A STOP that only says "a feed could not be read" is not an answer: not billed (audit 2026-12-24).
    const gateUnread = (gate as { receipt?: { refundable?: boolean } }).receipt?.refundable === true;
    const readFailure = (c: Check) =>
      (c.rule.startsWith("ETH/USD") && eth === null) ||
      (c.rule === "a reference price exists" && ref === null) ||
      (c.rule.startsWith("stock checks pass") && gateUnread) ||
      (c.rule.startsWith("trade at most") && usdGuess === null);
    const failed = checks.filter((c) => !c.ok);
    const unread = failed.every(readFailure);
    return stop(failed.map((c) => `${c.rule}: ${c.detail}`).join("; "), {
      reference,
      referenceFrozen: fair.referenceFrozen,
      ...(unread ? { charged: false, receipt: { refundable: true, reason: "a price or data feed could not be read — not billed, retry shortly" } } : {}),
    });
  }

  // 2. The route, then its price and its transaction.
  const q = await lifiTx(sellToken, buyToken, amountBaseUnits, taker, slippageBps);
  const outDec = side === "buy" ? STOCK_DECIMALS : 6;
  const out = Number(q.estimate!.toAmount) / 10 ** outDec;
  const outMin = q.estimate!.toAmountMin ? Number(q.estimate!.toAmountMin) / 10 ** outDec : null;
  const price = priceCheck({
    side,
    usdc: side === "buy" ? payUsd! : out,
    shares: side === "buy" ? out : Number(amount),
    sharesMin: side === "buy" ? outMin : null,
    usdcMin: side === "sell" ? outMin : null,
    reference: ref!,
    referenceFrozen: fair.referenceFrozen,
  });
  checks.push(price.check, price.worst);
  checks.push(
    ...limitChecks({
      side,
      usdc: side === "buy" ? payUsd! : out,
      shares: side === "buy" ? out : Number(amount),
      sharesMin: side === "buy" ? outMin : null,
      usdcMin: side === "sell" ? outMin : null,
      reference: ref!,
      limitPrice,
      maxPremiumBps,
    }),
  );
  checks.push(...guardLifiTransaction(q, { sellToken, buyToken, amountBaseUnits, taker }));
  const quote = {
    router: `lifi:${q.tool ?? "?"}`,
    out: Number(out.toPrecision(8)),
    outMin: outMin !== null ? Number(outMin.toPrecision(8)) : null,
    outToken: side === "buy" ? stock.sym : "USDC",
    deviationBps: price.deviationBps,
    reference,
    referenceFrozen: fair.referenceFrozen,
  };
  if (checks.some((c) => !c.ok)) return stop(checks.filter((c) => !c.ok).map((c) => `${c.rule}: ${c.detail}`).join("; "), { quote });

  // 3. Can the taker send it now?
  const ws = await walletState(sellToken, getAddress(taker), BigInt(amountBaseUnits));
  if (ws && !ws.enough) return stop(`wallet holds less than ${amount} ${side === "buy" ? paySym : stock.sym}`, { quote });
  const tx = q.transactionRequest!;
  const m = await marketP;
  return {
    decision: "GO" as const,
    reason: "every check passed",
    ...head,
    checks,
    quote,
    ...(m
      ? {
          market: {
            totalLiquidityUsd: m.totalLiquidityUsd,
            aerodromeSharePct: m.aerodromeSharePct,
            deepestPool: m.deepestPool,
            aaveCollateralUsd: m.aaveCollateralUsd,
            overhangPct: m.overhangPct,
            incentivesEndingWithin7d: m.incentives.endingWithin7d,
            read: m.read,
          },
        }
      : {}),
    ...(payEth ? { paidWith: { symbol: "ETH", usd: Number(payUsd!.toFixed(2)), ethUsd: eth!.price } } : {}),
    needsApproval: payEth || (ws && ws.approved) ? null : { token: getAddress(sellToken), spender: getAddress(LIFI_DIAMOND), amountBaseUnits },
    transaction: { chainId: 8453, from: tx.from, to: tx.to, data: tx.data ? withBuilderCode(tx.data) : tx.data, value: tx.value ?? "0x0", gas: tx.gasLimit ?? null },
    next:
      payEth || (ws && ws.approved)
        ? "Send `transaction` from the taker on Base within about a minute."
        : "Approve the spender for exactly amountBaseUnits first, then call stock-safe-swap again for a fresh transaction.",
    note: "Coinbase can pause transfers, change who may hold the stock and seize a blocked holder's balance: the controls of a securities wrapper, checked here as they stand now. Not offered to US persons. Not financial advice.",
    proof: "Paid responses carry an Ed25519 seller signature (x-sig-* headers); verify with /.well-known/402-signing-key.json.",
    checkedAt: new Date().toISOString(),
  };
}
