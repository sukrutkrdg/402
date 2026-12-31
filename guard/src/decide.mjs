/**
 * The decision: may this request be signed?
 *
 * Pure: no network, no clock, no key. The caller passes prices, the time and what
 * was spent in the last 24 hours. Everything the policy does not name is refused.
 *
 * Returns { action: "allow" | "hold" | "refuse", reason, spend?, buys?, seller?, sign? }.
 * `sign` is rebuilt from the values that were checked, so nothing unchecked is signed.
 */
import { decodeFunctionData, encodeFunctionData, getAddress, isAddress, parseAbi } from "viem";
import { PRICE_SCALE } from "./policy.mjs";

const ERC20 = parseAbi([
  "function transfer(address to, uint256 amount)",
  "function approve(address spender, uint256 amount)",
]);
const APPROVE = parseAbi(["function approve(address spender, uint256 amount)"]);
const WETH = parseAbi(["function deposit()", "function withdraw(uint256 amount)"]);
const PERMIT2 = parseAbi(["function approve(address token, address spender, uint160 amount, uint48 expiration)"]);
// Uniswap SwapRouter02.
const ROUTER = parseAbi([
  "struct Single { address tokenIn; address tokenOut; uint24 fee; address recipient; uint256 amountIn; uint256 amountOutMinimum; uint160 sqrtPriceLimitX96; }",
  "struct Path { bytes path; address recipient; uint256 amountIn; uint256 amountOutMinimum; }",
  "struct SingleOut { address tokenIn; address tokenOut; uint24 fee; address recipient; uint256 amountOut; uint256 amountInMaximum; uint160 sqrtPriceLimitX96; }",
  "function exactInputSingle(Single params)",
  "function exactInput(Path params)",
  "function exactOutputSingle(SingleOut params)",
  "function unwrapWETH9(uint256 amountMinimum, address recipient)",
  "function multicall(bytes[] data)",
  "function multicall(uint256 deadline, bytes[] data)",
]);
// LCX Liberty DEX, the same addresses on Base, Ethereum, Arbitrum and Optimism. Both contracts
// measure what the recipient got and revert below minAmountOut. Read in the source on 2026-12-29,
// except swapSplitWithFee on the router: a module without published source runs it, so that was
// tested with simulated swaps through pools that pay nothing, and each one reverted.
// makerSwap, which the same module may run, is neither read nor tested, so it is left out.
export const LCX_ROUTER = "0x0000000000b1ae06c96ab73ff4360d7aeaab56f0";
export const LCX_FEE_ROUTER = "0xa21cc8129ac9ed88435c67b889f66c0279bf63ce";
const LCX_TYPES = [
  "struct Hop { uint8 family; address pool; address tokenIn; address tokenOut; uint256 aux; }",
  "struct Leg { uint256 amountIn; Hop[] hops; }",
];
const LCX_WITH_FEE = [
  ...LCX_TYPES,
  "struct Args { address tokenIn; address tokenOut; uint256 totalIn; uint256 minAmountOut; address recipient; uint256 deadline; address integrator; }",
  "function swapSplitWithFee(Args a, Leg[] legs) payable",
];
const LCX = parseAbi([...LCX_WITH_FEE, "function swapSplit(address tokenIn, address tokenOut, uint256 totalIn, uint256 minAmountOut, address recipient, uint256 deadline, Leg[] legs) payable"]);
const LCX_FEE = parseAbi([
  ...LCX_WITH_FEE,
  "struct Split { address venue; uint256 venueIn; uint256 venueMinOut; }",
  "function swapSplitViaPropAMM(Args a, Leg[] legs, address venue, uint256 coreNetOut) payable",
  "function swapSplitWithPropAMMSplit(Args a, Leg[] splitLegs, Leg[] fullLegs, Split s) payable",
]);
// 0x: AllowanceHolder lends `amount` of `token` to one call of a Settler, which reverts unless
// `recipient` got `minAmountOut`. The genuine Settlers come from 0x's on-chain registry (ctx.settlers).
export const ZEROEX = "0x0000000000001ff3684f28c67538d4d072c22734";
const HOLDER = parseAbi(["function exec(address operator, address token, uint256 amount, address target, bytes data) payable"]);
const SETTLER = parseAbi(["struct Slippage { address recipient; address buyToken; uint256 minAmountOut; }", "function execute(Slippage slippage, bytes[] actions, bytes32 zid) payable"]);
// LiFi's Diamond on Base finds the code for each call in a table its owner can change. The guard
// asks for that entry before every swap (ctx.lifiCode) and signs only for the code read on
// 2026-12-30: it reverts unless the diamond holds minAmountOut at the end, and sends it to receiver.
export const LIFI = "0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae";
export const LIFI_CODE = "0x02db8a1c2170aee6cd17715ecd1c567c9b296e2c";
const LIFI_ABI = parseAbi([
  "struct Swap { address callTo; address approveTo; address sendingAssetId; address receivingAssetId; uint256 fromAmount; bytes callData; bool requiresDeposit; }",
  ...["ERC20ToERC20", "ERC20ToNative", "NativeToERC20"].flatMap((kind) => [["Single", "Swap"], ["Multiple", "Swap[]"]].map(([n, swaps]) =>
    `function swapTokens${n}V3${kind}(bytes32 id, string integrator, string referrer, address receiver, uint256 minAmountOut, ${swaps} swaps) payable`)),
]);
const ZERO = "0x0000000000000000000000000000000000000000";
const EEEE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const COIN = { address: "native", symbol: "the chain's own coin", decimals: 18, trusted: true };
const TO_SENDER = "0x0000000000000000000000000000000000000001";
const TO_ROUTER = "0x0000000000000000000000000000000000000002";

export class Stop extends Error {
  constructor(action, reason) {
    super(reason);
    this.action = action;
  }
}
export const refuse = (reason) => { throw new Stop("refuse", reason); };
export const hold = (reason) => { throw new Stop("hold", reason); };

const addr = (value, what) => {
  if (typeof value !== "string" || !isAddress(value, { strict: false })) refuse(`${what} is not an address`);
  return value.toLowerCase();
};
const uint = (value, what, bits = 256) => {
  let n;
  if (typeof value === "bigint") n = value;
  else if (typeof value === "number" && Number.isSafeInteger(value)) n = BigInt(value);
  else if (typeof value === "string" && /^(0x[0-9a-fA-F]+|[0-9]+)$/.test(value)) n = BigInt(value);
  else refuse(`${what} is not a whole number`);
  if (n < 0n || n >= 1n << BigInt(bits)) refuse(`${what} is out of range`);
  return n;
};

// Apps add a short label after the calldata of swaps and approvals. Contracts read arguments by offset and never see it.
const LABEL = 128;

/** Decode, then encode again: malformed bytes never reach a signature, nor more than `tail` extra ones. */
function read(abi, data, tail = 0) {
  let call;
  try {
    call = decodeFunctionData({ abi, data });
    const exact = encodeFunctionData({ abi, functionName: call.functionName, args: call.args });
    if (!data.toLowerCase().startsWith(exact) || data.length - exact.length > tail * 2) return null;
  } catch {
    return null;
  }
  return call;
}

/** The site an x402 payment is for, as the agent names it: { seller: "https://api.example.com/..." }. */
export function sellerSite(named) {
  if (named === undefined) return undefined;
  const link = named && typeof named === "object" && Object.keys(named).join() === "seller" ? named.seller : undefined;
  const url = typeof link === "string" && URL.canParse(link) ? new URL(link) : null;
  if (!url || !["https:", "http:"].includes(url.protocol)) refuse('name the seller as { "seller": "https://..." }');
  return url.host.replace(/\.(?=:|$)/, "");
}
export const needSeller = (policy, site) => {
  if (policy.x402.requireSeller && !site) refuse('the payment does not say which site it is for; add { "seller": "https://..." } as the last parameter');
};

/** Dollars, rounded up. */
export function valueUsd(amount, decimals, price) {
  const unit = 10n ** BigInt(decimals);
  return (amount * price + unit - 1n) / unit;
}
export const show = (v) => `$${(Number(v / (PRICE_SCALE / 10_000n)) / 10_000).toFixed(2)}`;

export function decide(request, ctx) {
  try {
    const { method, params } = request ?? {};
    if (!Array.isArray(params)) refuse("params must be a list");
    if (method === "eth_sendTransaction") return transaction(params, ctx);
    if (method === "eth_signTypedData_v4") return typedData(params, ctx);
    if (method === "personal_sign") return signIn(params, ctx);
    return refuse(`${String(method)} is never signed`);
  } catch (err) {
    if (err instanceof Stop) return { action: err.action, reason: err.message };
    return { action: "refuse", reason: "the request could not be read" };
  }
}

// ── money rules ────────────────────────────────────────────────────────────────

/** Addresses that only differ in the middle look the same in most wallets. */
function lookAlike(to, ctx) {
  const { policy, agent } = ctx;
  const known = [...policy.payees, ...policy.tokens.keys(), ...(policy.approvals?.spenders ?? []), agent];
  return known.some((k) => k !== to && k.slice(2, 6) === to.slice(2, 6) && k.slice(-4) === to.slice(-4));
}

function pay(to, usd, ctx) {
  const { policy, spent } = ctx;
  if (!policy.payees.has(to)) refuse(lookAlike(to, ctx) ? `${to} looks like an address you know, but is not` : `${to} is not a listed payee`);
  if (usd > policy.payments.maxUsd) hold(`${show(usd)} is over the ${show(policy.payments.maxUsd)} limit for one payment`);
  if (spent.payments + usd > policy.payments.dailyUsd) hold(`this would pass the ${show(policy.payments.dailyUsd)} limit for 24 hours`);
  return { bucket: "payments", usd };
}

function allowance(spender, token, amount, ctx) {
  const { policy } = ctx;
  if (!policy.approvals?.spenders.has(spender)) refuse(`${spender} may not get an approval`);
  const usd = valueUsd(amount, token.decimals, priceOf(token, ctx));
  if (usd > policy.approvals.maxUsd) refuse(`the approval is over the ${show(policy.approvals.maxUsd)} cap`);
}

const listed = (address, ctx) => ctx.policy.tokens.get(address) ?? refuse(`${address} is not a listed token`);

// ── transactions ───────────────────────────────────────────────────────────────

const TX_FIELDS = ["from", "to", "data", "input", "value", "gas", "gasPrice", "maxFeePerGas", "maxPriorityFeePerGas", "nonce", "chainId", "type"];

function transaction(params, ctx) {
  const { policy, agent } = ctx;
  const tx = params[0];
  if (params.length !== 1 || !tx || typeof tx !== "object") refuse("expected one transaction");
  for (const key of Object.keys(tx)) if (!TX_FIELDS.includes(key)) refuse(`the transaction field "${key}" is not allowed`);
  if (addr(tx.from ?? agent, "from") !== agent) refuse("from is not this wallet");
  if (tx.to === undefined || tx.to === null) refuse("contract deployment is not allowed");
  const to = addr(tx.to, "to");
  if (tx.chainId !== undefined && uint(tx.chainId, "chainId") !== BigInt(policy.chainId)) refuse("wrong chain");
  if (tx.data !== undefined && tx.input !== undefined && tx.data !== tx.input) refuse("data and input differ");
  const data = tx.data ?? tx.input ?? "0x";
  if (typeof data !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(data)) refuse("data is not hex");
  const value = uint(tx.value ?? 0, "value");

  // Whatever gas numbers are given, the guard signs with its own cap (see guard.mjs).
  const gas = tx.gas === undefined ? null : uint(tx.gas, "gas");
  const fee = tx.maxFeePerGas ?? tx.gasPrice;
  const maxFeePerGas = fee === undefined ? null : uint(fee, "gas price");
  if (maxFeePerGas !== null && valueUsd((gas ?? 21_000n) * maxFeePerGas, 18, ctx.nativePrice) > policy.maxGasUsd) refuse(`the gas fee is over ${show(policy.maxGasUsd)}`);

  const result = call(to, data.toLowerCase(), value, ctx);
  return { action: "allow", ...result, sign: { kind: "transaction", to: getAddress(to), data: data.toLowerCase(), value, gas, maxFeePerGas } };
}

function call(to, data, value, ctx) {
  const { policy } = ctx;
  if (data === "0x") {
    if (value === 0n) refuse("an empty transaction does nothing");
    return { reason: "payment to a listed payee", spend: pay(to, valueUsd(value, 18, ctx.nativePrice), ctx) };
  }
  if (policy.swaps && to === policy.swaps.router) return uniswapCall(data, value, ctx);
  if (policy.swaps?.lcx && (to === LCX_ROUTER || to === LCX_FEE_ROUTER)) return lcxCall(to, data, value, ctx);
  if (policy.swaps?.zeroEx && to === ZEROEX) return zeroExCall(data, value, ctx);
  if (policy.swaps?.lifi && to === LIFI) return lifiCall(data, value, ctx);

  if (to === policy.wrappedNative) {
    const wrap = read(WETH, data);
    if (wrap?.functionName === "deposit") return value > 0n ? { reason: "wrap" } : refuse("nothing to wrap");
    if (value > 0n) refuse("this call must not carry ETH");
    if (wrap?.functionName === "withdraw") return { reason: "unwrap" };
  }
  if (value > 0n) refuse("this call must not carry ETH");

  if (to === policy.permit2) {
    const p = read(PERMIT2, data) ?? refuse("this Permit2 call is not allowed");
    const [token, spender, amount, expiration] = p.args;
    if (amount > 0n) {
      allowance(spender.toLowerCase(), listed(token.toLowerCase(), ctx), amount, ctx);
      if (BigInt(expiration) > BigInt(ctx.now + policy.maxSignatureSeconds)) refuse("the approval stays open too long");
    }
    return { reason: "Permit2 approval" };
  }

  const token = policy.tokens.get(to) ?? refuse(`${to} is not a contract the policy allows`);
  const c = read(ERC20, data) ?? read(APPROVE, data, LABEL) ?? refuse(`this call to ${token.symbol} is not allowed`);
  const [who, amount] = [c.args[0].toLowerCase(), c.args[1]];
  if (c.functionName === "transfer") return { reason: "payment to a listed payee", spend: pay(who, valueUsd(amount, token.decimals, priceOf(token, ctx)), ctx) };
  if (amount === 0n) return { reason: "approval removed" }; // removing one is always safe
  allowance(who, token, amount, ctx);
  return { reason: "approval to a listed spender" };
}

// ── swaps ──────────────────────────────────────────────────────────────────────

/** A stock may have no price right now; then nothing that needs one is signed. */
const priceOf = (token, ctx) => (token === COIN ? ctx.nativePrice : ctx.prices.get(token.address)) ?? refuse(ctx.noPrice?.get(token.address) ?? `there is no price for ${token.symbol}`);

function withinLimits(usd, buys, ctx) {
  const { policy, spent } = ctx;
  if (usd > policy.swaps.maxUsd) hold(`${show(usd)} is over the ${show(policy.swaps.maxUsd)} limit for one swap`);
  if (spent.swaps + usd > policy.swaps.dailyUsd) hold(`this would pass the ${show(policy.swaps.dailyUsd)} swap limit for 24 hours`);
  return { reason: "swap back to this wallet", spend: { bucket: "swaps", usd }, buys };
}

/** One swap whose contract enforces recipient and minimum itself. */
function guardedSwap({ tokenIn, tokenOut, amountIn, minOut, recipient }, value, ctx) {
  if (recipient.toLowerCase() !== ctx.agent) refuse("the output goes to another address");
  if (tokenIn === tokenOut) refuse("the swap ends in the token it starts with");
  if (amountIn === 0n) refuse("the swap has no input amount");
  if (value !== (tokenIn === COIN ? amountIn : 0n)) refuse("the coins sent do not match the swap");
  checkPrice({ tokenIn, tokenOut, maxIn: amountIn, minOut }, ctx);
  return withinLimits(valueUsd(amountIn, tokenIn.decimals, priceOf(tokenIn, ctx)), tokenOut.trusted ? [] : [tokenOut.address], ctx);
}

function lcxCall(to, data, value, ctx) {
  const c = read(to === LCX_ROUTER ? LCX : LCX_FEE, data, LABEL) ?? refuse("this LCX call cannot be read");
  const [tokenIn, tokenOut, amountIn, minOut, recipient] = c.functionName === "swapSplit" ? c.args : [c.args[0].tokenIn, c.args[0].tokenOut, c.args[0].totalIn, c.args[0].minAmountOut, c.args[0].recipient];
  const token = (a) => (a === ZERO ? COIN : listed(a.toLowerCase(), ctx));
  return guardedSwap({ tokenIn: token(tokenIn), tokenOut: token(tokenOut), amountIn, minOut, recipient }, value, ctx);
}

function zeroExCall(data, value, ctx) {
  const c = read(HOLDER, data, LABEL) ?? refuse("this 0x call cannot be read");
  const [operator, sold, amount, target, inner] = c.args;
  if (operator !== target || !ctx.settlers?.has(target.toLowerCase())) refuse("the call does not go to a current 0x Settler");
  const s = read(SETTLER, inner) ?? refuse("the 0x Settler call cannot be read");
  const { recipient, buyToken, minAmountOut } = s.args[0];
  const token = (a, coin) => (coin.includes(a.toLowerCase()) ? COIN : listed(a.toLowerCase(), ctx));
  return guardedSwap({ tokenIn: token(sold, [ZERO, EEEE]), tokenOut: token(buyToken, [EEEE]), amountIn: amount, minOut: minAmountOut, recipient }, value, ctx);
}

function lifiCall(data, value, ctx) {
  if (ctx.lifiCode !== LIFI_CODE) refuse("LiFi's swap code could not be confirmed, or it changed since this version of the guard");
  const c = read(LIFI_ABI, data, LABEL) ?? refuse("this LiFi call cannot be read");
  const [, , , recipient, minOut] = c.args;
  const steps = [c.args[5]].flat();
  if (steps.length === 0) refuse("the swap has no steps");
  const sold = steps[0].sendingAssetId.toLowerCase();
  let tokenIn = COIN;
  let amountIn = value;
  if (c.functionName.includes("NativeToERC20")) {
    if (sold !== ZERO || steps[0].fromAmount !== value) refuse("the coins sent do not match the swap");
  } else {
    // Every step marked requiresDeposit takes tokens from this wallet, not only the first one.
    const taken = steps.filter((s) => s.requiresDeposit || c.functionName.includes("Single"));
    if (taken.some((s) => s.sendingAssetId.toLowerCase() !== sold)) refuse("the swap takes a second token from this wallet");
    tokenIn = listed(sold, ctx);
    amountIn = taken.reduce((sum, s) => sum + s.fromAmount, 0n);
  }
  const tokenOut = c.functionName.endsWith("ToNative") ? COIN : listed(steps.at(-1).receivingAssetId.toLowerCase(), ctx);
  return guardedSwap({ tokenIn, tokenOut, amountIn, minOut, recipient }, value, ctx);
}

function uniswapCall(data, value, ctx) {
  const { policy, agent } = ctx;
  const top = read(ROUTER, data, LABEL) ?? refuse("this router call cannot be read");
  let steps = [top];
  if (top.functionName === "multicall") {
    const inner = top.args.length === 2 ? top.args[1] : top.args[0];
    steps = inner.map((d) => read(ROUTER, d) ?? refuse("a call inside the batch cannot be read"));
    if (steps.some((s) => s.functionName === "multicall")) refuse("a batch inside a batch is not allowed");
  }
  if (steps.length === 0) refuse("the batch is empty");

  let usd = 0n;
  let nativeUsed = 0n;
  const buys = new Set();
  for (let i = 0; i < steps.length; i++) {
    const s = trade(steps[i], ctx);
    let floor = s.minOut;
    if (s.recipient === TO_ROUTER || s.recipient === policy.swaps.router) {
      // Output may stop in the router only if the very next call unwraps all of it to this wallet.
      const next = steps[++i];
      if (next?.functionName !== "unwrapWETH9" || s.tokenOut.address !== policy.wrappedNative) refuse("the swap leaves its output in the router");
      if (next.args[1].toLowerCase() !== agent) refuse("the output goes to another address");
      floor = next.args[0];
    } else if (s.recipient !== agent && s.recipient !== TO_SENDER) refuse("the output goes to another address");
    checkPrice({ ...s, minOut: floor }, ctx);
    usd += valueUsd(s.maxIn, s.tokenIn.decimals, priceOf(s.tokenIn, ctx));
    if (value > 0n) {
      if (s.tokenIn.address !== policy.wrappedNative || !s.exactIn || s.limited) refuse("ETH sent with this swap could stay in the router");
      nativeUsed += s.maxIn;
    }
    if (!s.tokenOut.trusted) buys.add(s.tokenOut.address);
  }
  if (nativeUsed !== value) refuse("ETH sent with this swap could stay in the router");
  return withinLimits(usd, [...buys], ctx);
}

function trade(step, ctx) {
  const p = step.args?.[0];
  if (step.functionName === "exactInputSingle" || step.functionName === "exactOutputSingle") {
    const exactIn = step.functionName === "exactInputSingle";
    return finish(p.tokenIn, p.tokenOut, p.recipient, exactIn ? p.amountIn : p.amountInMaximum, exactIn ? p.amountOutMinimum : p.amountOut, exactIn, p.sqrtPriceLimitX96 !== 0n, ctx);
  }
  if (step.functionName === "exactInput") {
    // token (20 bytes), then fee (3) + token (20) for every hop
    const hex = p.path.slice(2);
    if (hex.length < 86 || (hex.length - 40) % 46 !== 0) refuse("the swap path is malformed");
    const hops = [];
    for (let i = 0; i < hex.length; i += 46) hops.push(`0x${hex.slice(i, i + 40)}`.toLowerCase());
    for (const h of hops) listed(h, ctx);
    return finish(hops[0], hops.at(-1), p.recipient, p.amountIn, p.amountOutMinimum, true, false, ctx);
  }
  return refuse(`${step.functionName} is not allowed on its own`);
}

function finish(tokenIn, tokenOut, recipient, maxIn, minOut, exactIn, limited, ctx) {
  const i = listed(tokenIn.toLowerCase(), ctx);
  const o = listed(tokenOut.toLowerCase(), ctx);
  if (i === o) refuse("the swap ends in the token it starts with");
  // On this router an input of 0 means "whatever the router holds".
  if (maxIn === 0n) refuse("the swap has no input amount");
  return { tokenIn: i, tokenOut: o, recipient: recipient.toLowerCase(), maxIn, minOut, exactIn, limited };
}

function checkPrice(s, ctx) {
  const inUsd = s.maxIn * priceOf(s.tokenIn, ctx) * 10n ** BigInt(s.tokenOut.decimals);
  const outUsd = s.minOut * priceOf(s.tokenOut, ctx) * 10n ** BigInt(s.tokenIn.decimals);
  if (outUsd * 10_000n < inUsd * (10_000n - ctx.policy.swaps.slippageBps)) refuse(`the swap may return more than ${Number(ctx.policy.swaps.slippageBps) / 100}% below the market price`);
}

// ── typed signatures ───────────────────────────────────────────────────────────

const f = (list) => list.split(",").map((x) => { const [type, name] = x.trim().split(" "); return { name, type }; });
const DETAILS = f("address token, uint160 amount, uint48 expiration, uint48 nonce");
const SHAPES = {
  Permit: { Permit: f("address owner, address spender, uint256 value, uint256 nonce, uint256 deadline") },
  TransferWithAuthorization: { TransferWithAuthorization: f("address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce") },
  PermitSingle: { PermitSingle: f("PermitDetails details, address spender, uint256 sigDeadline"), PermitDetails: DETAILS },
  PermitBatch: { PermitBatch: f("PermitDetails[] details, address spender, uint256 sigDeadline"), PermitDetails: DETAILS },
};
const DOMAIN = { name: "string", version: "string", chainId: "uint256", verifyingContract: "address" };

/** Copies a message field by field; a missing, extra or ill-typed field is refused. */
function clean(type, value, types) {
  if (type.endsWith("[]")) {
    if (!Array.isArray(value) || value.length === 0 || value.length > 20) refuse("bad list in the message");
    return value.map((v) => clean(type.slice(0, -2), v, types));
  }
  if (types[type]) {
    if (!value || typeof value !== "object" || Array.isArray(value)) refuse("the message does not match its type");
    const names = types[type].map((x) => x.name);
    if (Object.keys(value).length !== names.length || names.some((n) => !Object.hasOwn(value, n))) refuse("the message does not match its type");
    return Object.fromEntries(types[type].map((x) => [x.name, clean(x.type, value[x.name], types)]));
  }
  if (type === "address") return addr(value, "an address in the message");
  if (type === "bytes32") return typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value) ? value.toLowerCase() : refuse("the message does not match its type");
  return uint(value, "a number in the message", Number(type.slice(4)));
}

function typedData(params, ctx) {
  const { policy, agent, now } = ctx;
  if (![2, 3].includes(params.length) || addr(params[0], "signer") !== agent) refuse("the signer is not this wallet");
  const site = sellerSite(params[2]);
  const td = typeof params[1] === "string" ? JSON.parse(params[1]) : params[1];
  const primaryType = td?.primaryType;
  const types = Object.hasOwn(SHAPES, primaryType) ? SHAPES[primaryType] : refuse(`signatures of type ${String(primaryType).slice(0, 60)} are not allowed`);

  const declared = { ...td.types };
  const domainType = declared.EIP712Domain;
  delete declared.EIP712Domain;
  const flat = (fields) => JSON.stringify((Array.isArray(fields) ? fields : []).map((x) => [x?.name, x?.type]));
  if (Object.keys(declared).length !== Object.keys(types).length || Object.keys(types).some((t) => flat(declared[t]) !== flat(types[t]))) refuse(`this is not a standard ${primaryType}`);

  const domain = {};
  for (const [key, v] of Object.entries(td.domain ?? {})) {
    if (!Object.hasOwn(DOMAIN, key)) refuse(`the domain field "${key}" is not allowed`);
    if (key === "chainId") domain.chainId = uint(v, "chainId");
    else if (key === "verifyingContract") domain.verifyingContract = addr(v, "verifyingContract");
    else domain[key] = typeof v === "string" ? v : refuse("the domain is malformed");
  }
  if (domainType && flat(domainType) !== flat(Object.keys(DOMAIN).filter((k) => k in domain).map((k) => ({ name: k, type: DOMAIN[k] })))) refuse("the domain does not match its type");
  if (domain.chainId !== BigInt(policy.chainId)) refuse("the signature is for another chain");
  const contract = domain.verifyingContract ?? refuse("the signature names no contract");

  const m = clean(primaryType, td.message, types);
  const soon = (t) => {
    if (t <= BigInt(now)) refuse("the signature has already expired");
    if (t > BigInt(now + policy.maxSignatureSeconds)) refuse(`the signature stays valid longer than ${policy.maxSignatureSeconds} seconds`);
  };
  let spend;
  let seller;
  if (primaryType === "Permit") {
    const token = listed(contract, ctx);
    if (m.owner !== agent) refuse("the owner is not this wallet");
    soon(m.deadline);
    allowance(m.spender, token, m.value, ctx);
  } else if (primaryType === "TransferWithAuthorization") {
    const token = listed(contract, ctx);
    if (m.from !== agent) refuse("the payer is not this wallet");
    soon(m.validBefore);
    const usd = valueUsd(m.value, token.decimals, priceOf(token, ctx));
    if (policy.x402 && contract === policy.x402.token && !policy.payees.has(m.to)) {
      needSeller(policy, site);
      spend = payService(m.to, usd, ctx);
      if (site) seller = { site, wallet: m.to };
    } else spend = pay(m.to, usd, ctx);
  } else {
    if (contract !== policy.permit2) refuse("this is not the Permit2 contract");
    soon(m.sigDeadline);
    for (const d of Array.isArray(m.details) ? m.details : [m.details]) {
      soon(d.expiration);
      allowance(m.spender, listed(d.token, ctx), d.amount, ctx);
    }
  }
  return { action: "allow", reason: `standard ${primaryType}`, spend, seller, sign: { kind: "typedData", domain, types, primaryType, message: m } };
}

function payService(to, usd, ctx) {
  const { policy, spent } = ctx;
  if (lookAlike(to, ctx)) refuse(`${to} looks like an address you know, but is not`);
  if (usd > policy.x402.maxUsd) hold(`${show(usd)} is over the ${show(policy.x402.maxUsd)} limit for one x402 payment`);
  if (spent.x402 + usd > policy.x402.dailyUsd) hold(`this would pass the ${show(policy.x402.dailyUsd)} x402 limit for 24 hours`);
  return { bucket: "x402", usd };
}

// ── sign-in (EIP-4361) ─────────────────────────────────────────────────────────

const SIWE = /^([a-z0-9.-]+(?::\d+)?) wants you to sign in with your Ethereum account:\n(0x[0-9a-fA-F]{40})\n\n(?:([^\n]+)\n)?\nURI: ([^\n]+)\nVersion: 1\nChain ID: (\d+)\nNonce: ([a-zA-Z0-9]{8,})\nIssued At: ([^\n]+)(?:\nExpiration Time: ([^\n]+))?$/;

function signIn(params, ctx) {
  const { policy, agent, now } = ctx;
  if (!policy.signIn) refuse("message signing is not allowed");
  if (params.length !== 2 || addr(params[1], "signer") !== agent) refuse("the signer is not this wallet");
  let text = params[0];
  if (typeof text !== "string") refuse("the message is not text");
  if (/^0x([0-9a-fA-F]{2})*$/.test(text)) text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(text.slice(2), "hex"));
  const [, domain, address, , uri, chain, , issued, expires] = SIWE.exec(text) ?? refuse("only a standard sign-in message can be signed");
  if (!policy.signIn.domains.has(domain)) refuse(`${domain} is not a listed site`);
  if (address.toLowerCase() !== agent) refuse("the message is for another wallet");
  const url = URL.canParse(uri) ? new URL(uri) : refuse("the message has a bad URI");
  if (url.protocol !== "https:" || url.host !== domain || url.username || url.password) refuse("the message points to another site");
  if (Number(chain) !== policy.chainId) refuse("the message is for another chain");
  const age = now - Date.parse(issued) / 1000;
  if (!(Math.abs(age) <= 600)) refuse("the message was not issued just now");
  if (expires === undefined ? policy.signIn.requireExpiry : !(Date.parse(expires) / 1000 > now)) refuse("the message has no valid expiry time");
  return { action: "allow", reason: `sign in to ${domain}`, sign: { kind: "message", text } };
}
