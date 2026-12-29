/**
 * safe-swap — check, then swap, in one call.
 *
 * 1. Verdict on the token being bought (token-verdict; a Base major is taken as SAFE).
 * 2. The caller's policy: the weakest verdict it accepts, a trade-size cap, a
 *    slippage cap and an optional token allowlist. Our own recommended max size
 *    from the verdict is enforced too.
 * 3. Only when every rule passes: the best-route swap (base-swap), then a guard
 *    over the transaction itself (target contract, approval spender, ETH value,
 *    and the decoded calldata: token and amount sold, token bought, recipient,
 *    minimum out within the slippage asked) so the caller signs only what it
 *    asked for. Calldata that does not decode is a STOP.
 *
 * The answer is GO with a ready-to-sign transaction, or STOP with the rule that
 * failed and no transaction. Paid responses are Ed25519-signed by the route, so
 * the caller can later prove the check ran before it traded.
 */

import { decodeFunctionData, type Hex } from "viem";
import { stripBuilderCode } from "./builder-attribution";
import { zeroExSettlers } from "./zeroex-settler";
import { BASE_CHAIN, baseSwap, baseSwapFee, swapOn, type SwapChain } from "./base-swap";
import { lcxCalldataProblem, slippageFloor } from "./base-swap-lcx";
import { tokenVerdict } from "./token-verdict";
import { dexUsdPrices, priceImpactCheck } from "./market-price-check";
import { assertNoStockToken } from "./stock-token-guard";
import { buildErc5792Batch, simulateSwapBundle } from "./evm-bundle-sim";
import { DEFAULT_MAX_MARKET_LOSS_PCT } from "./swap-services";

/** Private-mempool RPCs on Ethereum L1 so agent swaps are not sandwiched in the public mempool. */
export const ETH_PRIVATE_BROADCAST_RPCS = [
  "https://rpc.flashbots.net/fast",
  "https://rpc.mevblocker.io",
] as const;

type Verdict = "SAFE" | "CAUTION" | "AVOID" | "UNKNOWN";
const RANK: Record<Verdict, number> = { SAFE: 3, CAUTION: 2, UNKNOWN: 1, AVOID: 0 };

/** 0x's AllowanceHolder (Cancun deployment; the same address on Base and Arbitrum). */
/**
 * The wrapped native coin per chain, which prices the native side of a swap.
 * majors.WETH is bridged ETH on Polygon, Sonic and Berachain (and absent on BSC
 * and Avalanche), so using it valued POL/S/BERA at the ETH price: every sale a
 * false STOP, every buy unchecked (audit 2026-12-23).
 */
const WRAPPED_NATIVE: Record<string, string> = {
  bsc: "WBNB",
  polygon: "WPOL",
  avalanche: "WAVAX",
  sonic: "WS",
  berachain: "WBERA",
};
export function wrappedNativeAddress(chain: { key: string; majors: Record<string, { address: string }> }): string {
  const sym = WRAPPED_NATIVE[chain.key] ?? "WETH";
  return chain.majors[sym]?.address ?? "";
}

export const ALLOWANCE_HOLDER = "0x0000000000001ff3684f28c67538d4d072c22734";
/** Contracts a Base or Arbitrum swap may target (same addresses on both): 0x's AllowanceHolder, LCX Liberty DEX's router and fee contract. */
export const SWAP_TARGETS = new Set([
  ALLOWANCE_HOLDER,
  "0x0000000000b1ae06c96ab73ff4360d7aeaab56f0",
  "0xa21cc8129ac9ed88435c67b889f66c0279bf63ce",
]);
const NATIVE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const ZERO = "0x0000000000000000000000000000000000000000";

/**
 * AllowanceHolder.exec (selector 0x2213bc0b): AllowanceHolder lets `operator` spend `amount` of
 * `token` from the caller for the length of one call to `target` with `data`, forwarding msg.value.
 */
export const ALLOWANCE_HOLDER_ABI = [
  { name: "exec", type: "function", stateMutability: "payable", inputs: [
    { name: "operator", type: "address" }, { name: "token", type: "address" },
    { name: "amount", type: "uint256" }, { name: "target", type: "address" }, { name: "data", type: "bytes" } ],
    outputs: [{ name: "result", type: "bytes" }] },
] as const;
/**
 * 0x Settler's taker-submitted entrypoint, execute(AllowedSlippage, bytes[] actions, bytes32 zid)
 * (selector 0x1fff991f), with AllowedSlippage = (recipient, buyToken, minAmountOut). Settler checks
 * after the actions that `recipient` received at least `minAmountOut` of `buyToken` (0xEeee… = ETH).
 */
export const SETTLER_ABI = [
  { name: "execute", type: "function", stateMutability: "payable", inputs: [
    { name: "slippage", type: "tuple", components: [
      { name: "recipient", type: "address" }, { name: "buyToken", type: "address" }, { name: "minAmountOut", type: "uint256" } ] },
    { name: "actions", type: "bytes[]" }, { name: "zid", type: "bytes32" } ],
    outputs: [{ name: "", type: "bool" }] },
] as const;

const lc = (s: string | null | undefined) => (s || "").toLowerCase();
const uint = (v: unknown): bigint | null => (typeof v === "string" && /^\d+$/.test(v) ? BigInt(v) : null);

/** What a swap's calldata was decoded to, or why it could not be. */
export type DecodedSwap =
  | { ok: true; provider: "0x" | "lcx"; recipient: string; minOut: bigint; detail: string; settler?: string }
  | { ok: false; problem: string };

/**
 * Decode the calldata of a 0x (AllowanceHolder → Settler) or LCX transaction and hold it to the quote:
 * the token and amount sold, the token bought and the recipient. Anything that does not decode, or
 * that decodes to something else, is a problem — never a pass.
 *
 * 0x: the Settler is held to 0x's on-chain registry by guardTransaction (the `settlers` the caller
 * read with zeroExSettlers), not here. AllowanceHolder bounds the call as well: it lets `operator` pull only `amount` of `token`, for one call to
 * `target`, so operator must equal target and token/amount must be exactly the sale.
 * Native ETH (or BNB, POL…) sold through AllowanceHolder: 0x encodes the token as the zero address
 * (seen in real Ethereum mainnet swaps on 2026-12-22, e.g. 0x4e7ab071…daf9, 0x3aaa9149…d512), with
 * amount = the value sent; 0xEeee… is accepted too. The zero address is accepted only when the quote
 * sells the native token — AllowanceHolder then grants no ERC-20 allowance at all — and the guard's
 * value rule still requires the value sent to equal the sale. Any other shape (a transaction straight to
 * Settler, the zero address as a target) is not a known target or fails here.
 */
export function decodeSwap(q: Quote, taker: string): DecodedSwap {
  const to = lc(q.transaction.to);
  const sellAmount = uint(q.sell.amountBaseUnits);
  if (sellAmount === null) return { ok: false, problem: "the quote's sell amount is not in base units" };

  if (to === ALLOWANCE_HOLDER) {
    let exec;
    try {
      exec = decodeFunctionData({ abi: ALLOWANCE_HOLDER_ABI, data: stripBuilderCode(q.transaction.data) as Hex });
    } catch {
      return { ok: false, problem: "calldata is not an AllowanceHolder exec call" };
    }
    const [operator, token, amount, target, inner] = exec.args;
    if (lc(operator) !== lc(target)) return { ok: false, problem: `operator ${operator} is not the call target ${target}` };
    if (lc(target) === ZERO || SWAP_TARGETS.has(lc(target))) return { ok: false, problem: `exec target ${target} is not a Settler` };
    const nativeSale = lc(q.sell.address) === NATIVE && lc(token) === ZERO;
    if (lc(token) !== lc(q.sell.address) && !nativeSale) return { ok: false, problem: `exec lets ${token} be spent, not the token sold (${q.sell.address})` };
    if (amount !== sellAmount) return { ok: false, problem: `exec lets ${amount} be spent, not the ${sellAmount} sold` };
    let settle;
    try {
      settle = decodeFunctionData({ abi: SETTLER_ABI, data: inner });
    } catch {
      return { ok: false, problem: "the inner call is not a 0x Settler execute" };
    }
    const [{ recipient, buyToken, minAmountOut }] = settle.args;
    if (lc(buyToken) !== lc(q.buy.address)) return { ok: false, problem: `Settler checks ${buyToken} received, not the token bought (${q.buy.address})` };
    return { ok: true, provider: "0x", recipient, minOut: minAmountOut, detail: `AllowanceHolder → Settler ${target}`, settler: lc(target) };
  }

  if (SWAP_TARGETS.has(to)) {
    // LCX router or fee contract: the same decoder base-swap-lcx ran before serving it.
    const minOut = uint(q.buy.minAmountBaseUnits);
    if (minOut === null) return { ok: false, problem: "the quote has no minimum out in base units" };
    const toLcx = (t: string) => (lc(t) === NATIVE ? ZERO : t);
    const problem = lcxCalldataProblem(stripBuilderCode(q.transaction.data), {
      tokenIn: toLcx(q.sell.address),
      tokenOut: toLcx(q.buy.address),
      amountIn: sellAmount,
      recipient: taker,
      minOut,
      integrator: baseSwapFee()?.recipient ?? null,
      viaFeeContract: to !== "0x0000000000b1ae06c96ab73ff4360d7aeaab56f0",
    });
    if (problem) return { ok: false, problem };
    // lcxCalldataProblem passed: the calldata pays the taker and its floor is at least minOut.
    return { ok: true, provider: "lcx", recipient: taker, minOut, detail: "LCX Liberty DEX" };
  }
  return { ok: false, problem: `${q.transaction.to} is not a known swap contract` };
}

export interface Quote {
  router: string;
  sell: { symbol: string; address: string; amount: string; amountBaseUnits: string };
  buy: { symbol: string; address: string; amount: string | null; minAmount: string | null; amountBaseUnits?: string | null; minAmountBaseUnits?: string | null };
  /** The slippage the quote was asked at (bps); swapOn sets it. */
  slippageBps?: number;
  needsApproval: {
    token: string;
    spender: string;
    currentAllowance?: string;
    resetToZeroFirst?: boolean;
    resetTransaction?: { chainId: number; from: string; to: string; data: string; value: string };
    approveTransaction?: { chainId: number; from: string; to: string; data: string; value: string };
  } | null;
  fees?: { networkFeeEth?: string | null; [k: string]: unknown };
  insufficientBalance: boolean;
  transaction: { chainId: number; from: string; to: string; data: string; value: string; gas: string | null };
  [k: string]: unknown;
}

export interface Check {
  rule: string;
  ok: boolean;
  detail: string;
}

const majorKey = (majors: SwapChain["majors"], t: string) => {
  const q = t.trim();
  if (majors[q.toUpperCase()]) return q.toUpperCase();
  const hit = Object.entries(majors).find(([, v]) => v.address.toLowerCase() === q.toLowerCase());
  return hit ? hit[0] : null;
};

/** What safe-swap needs from a chain beyond the swap itself. */
export interface SafeSwapChain {
  chain: SwapChain;
  /** The swap quote on this chain (base-swap's swapOn for it). */
  swap: (params: Record<string, string>) => Promise<unknown>;
  /** Stablecoins pegged to USD: selling one gives the trade size in USD. */
  usdStables: Set<string>;
  /** Verdict on a non-major token, and what its owner can still do. */
  verdictOf: (
    address: string,
    tradeUsd: number | null,
  ) => Promise<{ verdict: Verdict; confidence: string; reasons: string[]; recommendedMaxSizeUsd: number | null; ownerView: OwnerView | null; source: string }>;
}

export const BASE_SAFE: SafeSwapChain = {
  chain: BASE_CHAIN,
  swap: (p) => baseSwap(p),
  usdStables: new Set(["USDC", "USDBC", "DAI"]),
  verdictOf: async (address, tradeUsd) => {
    const v = (await tokenVerdict({ address, ...(tradeUsd ? { amountUsd: String(tradeUsd) } : {}) })) as {
      verdict: Verdict;
      confidence: string;
      reasons: string[];
      recommendedMaxSizeUsd: number | null;
      detail?: { checks?: { ownerPowers?: OwnerView } };
    };
    return { verdict: v.verdict, confidence: v.confidence, reasons: v.reasons, recommendedMaxSizeUsd: v.recommendedMaxSizeUsd, ownerView: v.detail?.checks?.ownerPowers ?? null, source: "token-verdict" };
  },
};

function parseVerdict(v: string | undefined, fallback: Verdict): Verdict {
  const u = (v || "").trim().toUpperCase();
  // Every verdict satisfies AVOID, so accepting it would switch the check off.
  if (u === "AVOID") throw new Error("minVerdict is SAFE, CAUTION or UNKNOWN — not charged");
  return u === "SAFE" || u === "CAUTION" || u === "UNKNOWN" ? (u as Verdict) : fallback;
}

function positive(v: string | undefined, what: string): number | null {
  if (v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${what} must be a positive number`);
  return n;
}

/**
 * Check a quote's transaction before anyone signs it. chain: 8453 (Base, the default) or 42161 (Arbitrum).
 * slippageBps: what the caller asked for; the calldata's minimum out must be within it of the quoted output.
 * The calldata is decoded (decodeSwap): one that does not decode fails every rule that depends on it.
 */
export function guardTransaction(
  q: Quote,
  requestedAmount: string,
  taker: string,
  chain: { id: number; name: string; lcx?: boolean } = { id: 8453, name: "Base" },
  slippageBps: number = q.slippageBps ?? 100,
  /**
   * The Settlers 0x's registry lists on this chain (zeroExSettlers), null when it could not be read.
   * A 0x route passes only when its target is one of them; left out, a 0x route fails (never a pass).
   */
  settlers?: Set<string> | null,
): Check[] {
  const to = lc(q.transaction.to);
  // Where LCX was not found on-chain, only 0x's AllowanceHolder is a known target.
  const targets = chain.lcx === false ? new Set([ALLOWANCE_HOLDER]) : SWAP_TARGETS;
  const value = uint(q.transaction.value || "0");
  const sellingEth = lc(q.sell.address) === NATIVE;
  const x = Number(q.sell.amount);
  const y = Number(requestedAmount);
  const d = decodeSwap(q, taker);
  const quoted = uint(q.buy.amountBaseUnits);
  const quotedMin = uint(q.buy.minAmountBaseUnits);
  const floor = quoted === null ? null : slippageFloor(quoted, slippageBps);
  return [
    { rule: "known swap contract", ok: targets.has(to), detail: `transaction targets ${q.transaction.to}` },
    { rule: `${chain.name} mainnet`, ok: Number(q.transaction.chainId) === chain.id, detail: `chainId ${q.transaction.chainId}` },
    { rule: "sent from your wallet", ok: lc(q.transaction.from) === lc(taker), detail: `from ${q.transaction.from}` },
    {
      rule: "calldata is the swap asked for",
      ok: d.ok,
      detail: d.ok ? `${d.detail}: sells exactly ${q.sell.amountBaseUnits} of ${q.sell.address} for ${q.buy.address}` : d.problem,
    },
    ...(to === ALLOWANCE_HOLDER
      ? [
          {
            rule: "0x Settler listed in 0x's on-chain registry",
            ok: d.ok && !!d.settler && !!settlers && settlers.has(d.settler),
            detail: !d.ok
              ? "calldata not decoded"
              : !settlers
                ? "0x's Settler registry could not be read: not sending to an unconfirmed contract"
                : settlers.has(d.settler ?? "")
                  ? `Settler ${d.settler} is the registry's current or previous one`
                  : `Settler ${d.settler} is not in 0x's registry (${[...settlers].join(", ")})`,
          },
        ]
      : []),
    {
      // The decoded recipient: Settler's slippage recipient, or the LCX swap's recipient.
      rule: "pays out to your wallet",
      ok: d.ok && lc(d.recipient) === lc(taker),
      detail: d.ok ? (lc(d.recipient) === lc(taker) ? "your address is the recipient in the calldata" : `the calldata pays ${d.recipient}`) : "calldata not decoded",
    },
    {
      rule: `minimum out within ${slippageBps} bps of the quote`,
      ok: d.ok && d.minOut > 0n && floor !== null && d.minOut >= floor && (quotedMin === null || d.minOut >= quotedMin),
      detail: !d.ok
        ? "calldata not decoded"
        : floor === null
          ? "the quote has no output in base units"
          : `calldata minimum ${d.minOut} vs quoted ${quoted} (floor ${floor}${quotedMin === null ? "" : `, quoted minimum ${quotedMin}`})`,
    },
    {
      rule: "approval only for the swap contract and the token sold",
      ok:
        !q.needsApproval ||
        (q.needsApproval.spender.toLowerCase() === to &&
          q.needsApproval.token.toLowerCase() === q.sell.address.toLowerCase() &&
          (!q.needsApproval.resetTransaction ||
            (q.needsApproval.resetTransaction.to.toLowerCase() === q.sell.address.toLowerCase() &&
              q.needsApproval.resetTransaction.value === "0"))),
      detail: q.needsApproval
        ? q.needsApproval.resetToZeroFirst
          ? `reset approve(${q.needsApproval.spender}, 0) first, then approve ${q.needsApproval.spender} on ${q.needsApproval.token}`
          : `approve ${q.needsApproval.spender} on ${q.needsApproval.token}`
        : "no approval needed",
    },
    {
      rule: "ETH sent only when selling ETH",
      ok: value !== null && (sellingEth ? value === uint(q.sell.amountBaseUnits) : value === 0n),
      detail: `value ${q.transaction.value || "0"} wei`,
    },
    {
      rule: "sells exactly the amount asked",
      ok: Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= Math.max(1e-9, Math.abs(y) * 1e-9),
      detail: `quote sells ${q.sell.amount} ${q.sell.symbol}`,
    },
  ];
}

/** Owner powers that let a token be made unsellable after it is bought. */
export const SELL_SWITCH_FLAGS = [
  "slippage_modifiable",
  "personal_slippage_modifiable",
  "transfer_pausable",
  "is_blacklisted",
  "cannot_sell_all",
  "anti_whale_modifiable",
  "owner_change_balance",
  "hidden_owner",
  "can_take_back_ownership",
] as const;

export interface OwnerView {
  status?: string;
  reason?: string;
  saw?: { powers?: string[] };
}

const OPT_OUT = "(pass allowMutableSellControls=1 to accept)";

export function sellSwitchCheck(o: OwnerView | null): Check {
  const rule = "owner cannot switch selling off after you buy";
  if (!o || !o.status) return { rule, ok: false, detail: `owner powers could not be read, so this was not confirmed ${OPT_OUT}` };
  if (o.status === "not_applicable") return { rule, ok: true, detail: o.reason || "not applicable" };
  if (o.status === "unverified") return { rule, ok: false, detail: `not confirmed: ${o.reason || "owner data missing"} ${OPT_OUT}` };
  // Upstream reports an established token's issuer controls as clean context.
  if (o.status === "clean") return { rule, ok: true, detail: o.reason || "no mutable sell controls" };
  const all = o.saw?.powers || [];
  if (all.some((p) => p.split(" ")[0] === "not_open_source")) return { rule, ok: false, detail: `the contract's source is not verified, so its owner powers cannot be ruled out ${OPT_OUT}` };
  const flags = all.map((p) => p.split(" ")[0]).filter((f) => (SELL_SWITCH_FLAGS as readonly string[]).includes(f));
  if (!flags.length) return { rule, ok: true, detail: `owner controls remain, none can block a sell: ${all.join(", ") || "ownership not renounced"}` };
  return { rule, ok: false, detail: `owner can still: ${flags.join(", ")} ${OPT_OUT}` };
}

/**
 * What selling `amount` of `sell` would get in the chain's USD stablecoin right now, from the same
 * swap quote (no transaction is used). null when it cannot be quoted: the caller fails closed.
 */
async function usdValueOfSale(cfg: SafeSwapChain, sell: string, amount: string, taker: string): Promise<number | null> {
  const stable = [...cfg.usdStables].map((s) => majorKey(cfg.chain.majors, s)).find((k): k is string => !!k);
  if (!stable) return null;
  try {
    const q = (await cfg.swap({ sell, buy: stable, amount, taker, slippage: "100" })) as { buy?: { amount?: string } };
    const usd = Number(q?.buy?.amount);
    return Number.isFinite(usd) && usd >= 0 ? +usd.toFixed(2) : null;
  } catch {
    return null;
  }
}

/**
 * The plain swap (base-swap, the /swap page's quotes), held to the same transaction guard as
 * safe-swap: known target, this chain, from the taker, calldata decoded to exactly this sale,
 * payout to the taker, minimum out within slippage, approval only for the target, the 0x
 * Settler in 0x's registry. A route that fails is refused (not charged), never handed out.
 * No verdict or owner policy here: that is what safe-swap adds.
 */
export async function guardedSwapOn(chain: SwapChain, params: Record<string, string>) {
  // Tokenized stocks only through stock-safe-swap (eligibility, geo, reference price, corporate actions).
  await assertNoStockToken(chain.key, params.sell || "", params.buy || "");
  const raw = await swapOn(chain, params);
  const quote = raw as unknown as Quote;
  const taker = (params.taker || "").trim();
  const slippage = params.slippage ? Number(params.slippage) : 100;
  const settlers = lc(quote.transaction?.to) === ALLOWANCE_HOLDER ? await zeroExSettlers(chain.id, chain.client) : undefined;
  const checks = guardTransaction(quote, (params.amount || "").trim(), taker, chain, slippage, settlers);
  const bad = checks.filter((c) => !c.ok);
  if (bad.length) {
    const ours = settlers === null && bad.every((c) => c.rule.startsWith("0x Settler"));
    throw new Error(
      ours
        ? "0x's Settler registry could not be read, so the route cannot be confirmed — not charged, retry shortly"
        : `Refused: the route's transaction failed the guard (${bad.map((c) => `${c.rule}: ${c.detail}`).join("; ")}) — not charged`,
    );
  }
  return { ...raw, guard: checks.map((c) => c.rule) };
}

/** base-swap: the guarded plain swap on Base. */
export async function guardedBaseSwap(params: Record<string, string>) {
  return guardedSwapOn(BASE_CHAIN, params);
}

/** Network fee in the native coin from the transaction's own gas and the chain's gas price, when the router gave none (LCX often does not). */
async function networkFeeFromTx(chain: SwapChain, quote: Quote): Promise<number | null> {
  const t = quote.transaction;
  try {
    const client = chain.client();
    const [gas, price] = await Promise.all([
      t.gas && /^\d+$/.test(t.gas) && t.gas !== "0"
        ? BigInt(t.gas)
        : client.estimateGas({ account: t.from as `0x${string}`, to: t.to as `0x${string}`, data: t.data as `0x${string}`, value: BigInt(t.value || "0") }),
      client.getGasPrice(),
    ]);
    return Number(gas * price) / 1e18;
  } catch {
    return null;
  }
}

export async function safeSwap(params: Record<string, string>) {
  return safeSwapOn(BASE_SAFE, params);
}

/** safe-swap on one chain: verdict, policy, then the guarded swap. */
export async function safeSwapOn(cfg: SafeSwapChain, params: Record<string, string>) {
  const { chain } = cfg;
  const sell = (params.sell || "").trim();
  const buy = (params.buy || "").trim();
  const amount = (params.amount || "").trim();
  const taker = (params.taker || "").trim();
  if (!sell || !buy) throw new Error(`sell and buy are required: a symbol (${chain.examples}) or a ${chain.name} 0x… address`);
  if (!/^\d*\.?\d+$/.test(amount) || Number(amount) <= 0) throw new Error("amount must be a positive number of the sell token, e.g. 100");
  if (!/^0x[0-9a-fA-F]{40}$/.test(taker)) throw new Error("taker is required: the 0x… wallet that will sign and send the swap");
  // Tokenized stocks only through stock-safe-swap (eligibility, geo, reference price, corporate actions).
  await assertNoStockToken(chain.key, sell, buy);

  // The caller's policy. Defaults: refuse AVOID and UNKNOWN, no size cap beyond ours.
  const minVerdict = parseVerdict(params.minVerdict, "CAUTION");
  // On unless the caller opts out: refuse a token whose owner can still switch
  // selling off after the buy (raise the sell tax, pause, blacklist...).
  const blockMutableSellControls = !/^(1|true|yes)$/i.test((params.allowMutableSellControls || "").trim());
  const maxTradeUsd = positive(params.maxTradeUsd, "maxTradeUsd");
  const maxSlippageBps = positive(params.maxSlippageBps, "maxSlippageBps");
  const maxGasPct = positive(params.maxGasPct, "maxGasPct");
  if (maxGasPct !== null && maxGasPct > 100) throw new Error("maxGasPct is a percent of trade value: >0 and <=100 (e.g. 15)");
  // How much the swap may lose against independent market prices (DexScreener).
  // Default 10%: well above fees + normal impact, well below a drained-pool route.
  const maxMarketLossPct = params.maxMarketLossPct ? Number(params.maxMarketLossPct) : DEFAULT_MAX_MARKET_LOSS_PCT;
  if (!Number.isFinite(maxMarketLossPct) || maxMarketLossPct < 0.5 || maxMarketLossPct > 90) throw new Error("maxMarketLossPct is a percent: 0.5–90 (default 10)");
  const slippage = params.slippage ? Number(params.slippage) : 100;
  const allow = (params.allowTokens || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const checks: Check[] = [];
  const sellMajor = majorKey(chain.majors, sell);
  const buyMajor = majorKey(chain.majors, buy);
  // Trade size in USD. Selling a USD stablecoin: the amount. Selling anything else: what the same
  // sale would get in the chain's stablecoin, quoted now — needed when a cap could apply (the
  // caller's maxTradeUsd, or the size cap a verdict on a non-major buy may return).
  let tradeUsd: number | null = sellMajor && cfg.usdStables.has(sellMajor) ? Number(amount) : null;
  let tradeUsdPriced = false;
  if (tradeUsd === null && (maxTradeUsd !== null || maxGasPct !== null || !buyMajor)) {
    tradeUsd = await usdValueOfSale(cfg, sell, amount, taker);
    tradeUsdPriced = tradeUsd !== null;
  }

  // 1. Verdict on what is being bought.
  let verdict: { verdict: Verdict; confidence: string; reasons: string[]; recommendedMaxSizeUsd: number | null; source: string };
  let ownerView: OwnerView | null = null;
  if (buyMajor) {
    verdict = { verdict: "SAFE", confidence: "high", reasons: [`${buyMajor} is a${/^[AEIOU]/.test(chain.name) ? "n" : ""} ${chain.name} major (canonical contract).`], recommendedMaxSizeUsd: null, source: `${chain.key}-major` };
  } else {
    if (!/^0x[0-9a-fA-F]{40}$/.test(buy)) throw new Error(`buy: ${buy} is not a known symbol or a 0x… token address`);
    const { ownerView: ov, ...v } = await cfg.verdictOf(buy, tradeUsd);
    ownerView = ov;
    verdict = v;
  }
  checks.push({
    rule: `verdict at least ${minVerdict}`,
    ok: RANK[verdict.verdict] >= RANK[minVerdict],
    detail: `${verdict.verdict} (${verdict.confidence})`,
  });

  // 1b. Can the owner switch selling off after the buy? A verdict is a snapshot;
  // these powers are what can change it once the agent holds the token.
  if (blockMutableSellControls && !buyMajor) checks.push(sellSwitchCheck(ownerView));

  // 2. Policy.
  if (allow.length) {
    const okToken = (t: string, m: string | null) => allow.includes(t.toLowerCase()) || (m !== null && (allow.includes(m.toLowerCase()) || allow.includes(chain.majors[m].address.toLowerCase())));
    checks.push({ rule: "tokens on your allowlist", ok: okToken(sell, sellMajor) && okToken(buy, buyMajor), detail: `${sell} → ${buy}` });
  }
  if (maxSlippageBps !== null) {
    checks.push({ rule: `slippage at most ${maxSlippageBps} bps`, ok: slippage <= maxSlippageBps, detail: `${slippage} bps requested` });
  }
  if (maxTradeUsd !== null) {
    checks.push(
      tradeUsd === null
        ? { rule: `trade at most $${maxTradeUsd}`, ok: false, detail: `the sale of ${amount} ${sell} could not be priced in USD right now; retry, or sell ${[...cfg.usdStables].join(", ")}` }
        : { rule: `trade at most $${maxTradeUsd}`, ok: tradeUsd <= maxTradeUsd, detail: `$${tradeUsd}${tradeUsdPriced ? " (priced against the chain's stablecoin)" : ""}` },
    );
  }
  if (verdict.recommendedMaxSizeUsd !== null) {
    checks.push(
      tradeUsd === null
        ? { rule: "within the verdict's recommended max size", ok: false, detail: `the verdict caps this token at $${verdict.recommendedMaxSizeUsd}, and the sale of ${amount} ${sell} could not be priced in USD right now` }
        : {
            rule: "within the verdict's recommended max size",
            ok: tradeUsd <= verdict.recommendedMaxSizeUsd,
            detail: `$${tradeUsd}${tradeUsdPriced ? " (priced against the chain's stablecoin)" : ""} vs recommended max $${verdict.recommendedMaxSizeUsd}`,
          },
    );
  }

  const base = {
    chain: chain.key,
    sell,
    buy,
    amount,
    taker,
    policy: {
      minVerdict,
      blockMutableSellControls,
      maxTradeUsd,
      maxSlippageBps,
      maxGasPct,
      maxMarketLossPct,
      allowTokens: allow.length ? allow.filter((t) => t !== "__none__") : null,
      boundBy: params.policyBoundBy === "fleet" ? "fleet" : "caller",
    },
    verdict,
  };
  const failed = checks.filter((c) => !c.ok);
  if (failed.length) {
    // A STOP caused by data we could not read (GoPlus gave no verdict, or owner
    // powers were unreadable) is not billed: the gateway refunds refundable outputs.
    const sellSwitchUnread = blockMutableSellControls && !buyMajor && (!ownerView?.status || ownerView.status === "unverified");
    // A size we could not price is also our gap, when it is the only reason.
    const sizeUnpriced = tradeUsd === null && failed.every((c) => c.rule.startsWith("trade at most") || c.rule === "within the verdict's recommended max size");
    const dataGap = verdict.verdict === "UNKNOWN" || sizeUnpriced || (sellSwitchUnread && failed.some((c) => c.rule === "owner cannot switch selling off after you buy"));
    return {
      decision: "STOP" as const,
      reason: failed.map((c) => `${c.rule}: ${c.detail}`).join("; "),
      ...base,
      checks,
      transaction: null,
      checkedAt: new Date().toISOString(),
      ...(dataGap ? { charged: false, receipt: { refundable: true } } : {}),
    };
  }

  // 3. The swap, then a guard over its transaction. force is never passed: a honeypot stays refused.
  const quote = (await cfg.swap({ sell, buy, amount, taker, slippage: String(slippage) })) as unknown as Quote;
  // A 0x route: read which Settler 0x's registry lists on this chain (cached 10 min).
  const settlers = lc(quote.transaction?.to) === ALLOWANCE_HOLDER ? await zeroExSettlers(cfg.chain.id, cfg.chain.client) : undefined;
  const guard = guardTransaction(quote, amount, taker, chain, slippage, settlers);
  checks.push(...guard);
  const bad = guard.filter((c) => !c.ok);
  if (bad.length) {
    // Only the registry being unreadable failed: our outage, not an answer about the swap. Not billed.
    const registryGap = settlers === null && bad.every((c) => c.rule.startsWith("0x Settler"));
    return {
      decision: "STOP" as const,
      reason: `transaction guard: ${bad.map((c) => `${c.rule} (${c.detail})`).join("; ")}`,
      ...base,
      checks,
      transaction: null,
      checkedAt: new Date().toISOString(),
      ...(registryGap ? { charged: false, receipt: { refundable: true } } : {}),
    };
  }
  // The guard held the route to its own quote; this holds the quote to the market.
  const market = await priceImpactCheck({
    chainId: chain.key,
    weth: wrappedNativeAddress(chain),
    sell: { address: quote.sell.address, amount: quote.sell.amount },
    // The worst fill the route allows (its minimum), not the estimate (audit 2026-12-24).
    buy: { address: quote.buy.address, amount: quote.buy.minAmount ?? quote.buy.amount },
    maxLossPct: maxMarketLossPct,
    usdStables: Object.entries(chain.majors)
      .filter(([sym]) => cfg.usdStables.has(sym.toUpperCase()))
      .map(([, m]) => m.address),
  });
  checks.push(market);
  if (!market.ok) {
    return {
      decision: "STOP" as const,
      reason: `${market.rule}: ${market.detail}`,
      ...base,
      checks,
      transaction: null,
      checkedAt: new Date().toISOString(),
    };
  }

  // Optional gas-to-trade economic guard (critical on Ethereum L1 where a $5 swap can pay $4 in gas).
  if (maxGasPct !== null) {
    const gasEth = Number(quote.fees?.networkFeeEth ?? "") || (await networkFeeFromTx(chain, quote)) || 0;
    const weth = wrappedNativeAddress(chain);
    const gasRule = `network gas at most ${maxGasPct}% of trade`;
    const nativeUsd = gasEth > 0 && weth && tradeUsd ? (await dexUsdPrices(chain.key, [weth])).get(weth.toLowerCase()) : undefined;
    if (!nativeUsd || !tradeUsd) {
      // You set a limit we cannot check right now: that is a STOP (like maxTradeUsd), and our gap, so not billed.
      const missing = !tradeUsd ? "the trade could not be priced in USD" : !(gasEth > 0) ? "the route gave no gas estimate" : "the gas token could not be priced in USD";
      checks.push({ rule: gasRule, ok: false, detail: `${missing} right now; retry, or leave maxGasPct out` });
      return {
        decision: "STOP" as const,
        reason: `${gasRule}: ${missing} right now; retry, or leave maxGasPct out`,
        ...base,
        checks,
        transaction: null,
        checkedAt: new Date().toISOString(),
        charged: false,
        receipt: { refundable: true },
      };
    }
    const gasUsd = gasEth * nativeUsd;
    const gasPct = (gasUsd / tradeUsd) * 100;
    const ok = gasPct <= maxGasPct;
    const detail = `~$${gasUsd.toFixed(2)} gas (${gasPct.toFixed(1)}% of $${tradeUsd.toFixed(2)} trade)${quote.needsApproval ? ", the separate approval transaction not included" : ""}`;
    checks.push({ rule: gasRule, ok, detail });
    if (!ok) {
      return {
        decision: "STOP" as const,
        reason: `${gasRule}: ${detail}`,
        ...base,
        checks,
        transaction: null,
        checkedAt: new Date().toISOString(),
      };
    }
  }
  if (quote.insufficientBalance) {
    // The price is still worth showing; the transaction is not (it would revert).
    const { transaction: _unsendable, ...preview } = quote;
    void _unsendable;
    return {
      decision: "STOP" as const,
      reason: `wallet holds less than ${quote.sell.amount} ${quote.sell.symbol}`,
      ...base,
      checks,
      quotePreview: preview,
      transaction: null,
      checkedAt: new Date().toISOString(),
    };
  }

  // 4. Stateful EVM bundle simulation (eth_simulateV1: [resetApprove?, approve?, swap, postBuyTransferProbe?]).
  // Runs against live chain state when supported by the chain's RPC; degrades cleanly when unsupported.
  const bundleSim = await simulateSwapBundle({
    client: chain.client,
    quote,
    taker,
    buyMajor: Boolean(buyMajor),
  });
  if (bundleSim.ran) {
    const simRule = "live EVM bundle simulation (approve → swap → transfer probe)";
    checks.push({ rule: simRule, ok: bundleSim.ok, detail: bundleSim.detail });
    if (!bundleSim.ok) {
      return {
        decision: "STOP" as const,
        reason: `${simRule}: ${bundleSim.detail}`,
        ...base,
        checks,
        bundleSimulation: bundleSim,
        transaction: null,
        checkedAt: new Date().toISOString(),
      };
    }
  }

  const erc5792Batch = buildErc5792Batch(quote, taker);

  const mevProtection =
    chain.id === 1
      ? {
          privateBroadcastRecommended: true,
          recommendedRpcs: [...ETH_PRIVATE_BROADCAST_RPCS],
          slippageWarning:
            slippage > 50
              ? `Slippage is ${slippage} bps (${(slippage / 100).toFixed(2)}%) on Ethereum L1; broadcast via Flashbots Protect or MEV Blocker so public-mempool searchers cannot sandwich this trade.`
              : null,
        }
      : undefined;

  return {
    decision: "GO" as const,
    reason: bundleSim.ran ? "every check passed" : "every check that ran passed; the live bundle simulation did not run (see bundleSimulation)",
    ...base,
    checks,
    quote,
    transaction: quote.transaction,
    erc5792Batch,
    // Always present: ran=false says plainly that the approve → swap → transfer simulation is missing from this GO.
    bundleSimulation: bundleSim,
    ...(mevProtection ? { mevProtection } : {}),
    next: quote.needsApproval
      ? "Smart wallets (ERC-5792 wallet_sendCalls): send `erc5792Batch` to execute approval + swap atomically in one step. EOAs: send `quote.needsApproval.approveTransaction` first, then call safe-swap again for a fresh transaction."
      : chain.id === 1
        ? `Send \`transaction\` from the taker on Ethereum within about a minute — prefer a private RPC (${ETH_PRIVATE_BROADCAST_RPCS[0]}) to prevent public-mempool sandwiching.`
        : `Send \`transaction\` from the taker on ${chain.name} within about a minute.`,
    proof: "Paid responses carry an Ed25519 seller signature (x-sig-* headers); verify with /.well-known/402-signing-key.json to prove this check ran before the trade.",
    checkedAt: new Date().toISOString(),
  };
}
