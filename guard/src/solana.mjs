/**
 * Solana. The agent may hand over one payment, which is read instruction by instruction.
 * For a swap it only says what it wants: the guard asks Jupiter itself and checks the
 * transaction that comes back, so a tricked agent never chooses the bytes of a swap.
 */
import {
  createKeyPairFromBytes, getAddressEncoder, getAddressFromPublicKey, getBase58Decoder, getBase58Encoder, getBase64EncodedWireTransaction,
  getBase64Encoder, getCompiledTransactionMessageDecoder, getCompiledTransactionMessageEncoder, getProgramDerivedAddress, getTransactionDecoder, signBytes,
} from "@solana/kit";
import { hold, needSeller, refuse, sellerSite, show, Stop, valueUsd } from "./decide.mjs";

const SYSTEM = "11111111111111111111111111111111";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const ATA = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const BUDGET = "ComputeBudget111111111111111111111111111111";
const MEMO = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const JUPITER = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const WSOL = "So11111111111111111111111111111111111111112";
const MAINNET = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const MAX_UNITS = 1_400_000n;
const JUP_API = "https://lite-api.jup.ag/swap/v1";
// Jupiter's two "sell exactly this much" instructions, and where they keep the accounts we check.
const ROUTES = {
  e517cb977ae3ad2a: { signer: 1, source: 2, destination: 3, override: 4 },
  c1209b3341d69c81: { signer: 2, source: 3, destination: 6 },
};
const u64 = (b, at) => Buffer.from(b).readBigUInt64LE(at);

export async function ataOf(owner, mint, program = TOKEN) {
  const e = getAddressEncoder();
  const [ata] = await getProgramDerivedAddress({ programAddress: ATA, seeds: [e.encode(owner), e.encode(program), e.encode(mint)] });
  return ata;
}

/** A key file as written by solana-keygen (a list of 64 numbers) or exported by a wallet (base58). */
export function solanaKey(text) {
  const bytes = text.trim().startsWith("[") ? Uint8Array.from(JSON.parse(text)) : new Uint8Array(getBase58Encoder().encode(text.trim()));
  if (bytes.length !== 64) throw new Error("GUARD_KEY_FILE does not hold a Solana key");
  return bytes;
}

/** Bytes to instructions with plain addresses. A hidden (lookup table) account reads as null. */
function open(base64, { tables }) {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(base64));
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  if (msg.version !== "legacy" && msg.version !== 0) refuse("this transaction version cannot be read");
  if (!Buffer.from(getCompiledTransactionMessageEncoder().encode(msg)).equals(Buffer.from(tx.messageBytes))) refuse("the transaction has extra bytes");
  if (!tables && msg.addressTableLookups?.length) refuse("a payment must show all its accounts");
  const keys = msg.staticAccounts;
  const steps = msg.instructions.map((ix) => ({
    program: keys[ix.programAddressIndex] ?? null,
    accounts: (ix.accountIndices ?? []).map((i) => keys[i] ?? null),
    data: Buffer.from(ix.data ?? []),
  }));
  return { tx, steps, payer: keys[0], signers: keys.slice(0, msg.header.numSignerAccounts) };
}

export async function solanaChain({ policy, keyBytes, rpcUrl, dryRun, fetcher = fetch }) {
  const pair = await createKeyPairFromBytes(keyBytes);
  const agent = await getAddressFromPublicKey(pair.publicKey);
  const programOf = (mint) => (policy.tokens.get(mint)?.token2022 ? TOKEN_2022 : TOKEN);
  // Token accounts have their own addresses, so the ones that matter are worked out up front.
  const accounts = new Map();
  for (const owner of [agent, ...policy.payees]) for (const mint of policy.tokens.keys()) accounts.set(await ataOf(owner, mint, programOf(mint)), { owner, mint });
  const wsolAccount = await ataOf(agent, WSOL);
  let sent = 0;

  async function rpc(method, params) {
    if (!rpcUrl) throw new Error("this needs an RPC address");
    const res = await fetcher(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(20_000) });
    const body = await res.json();
    if (body.error) throw new Error(body.error.message);
    return body.result;
  }

  /** Budget, memo and account set-up steps: fine anywhere. True when `ix` was one of them. */
  function harmless(ix, fee) {
    const [d, a] = [ix.data, ix.accounts];
    if (ix.program === BUDGET) {
      if (d[0] === 2 && d.length === 5) fee.units = BigInt(d.readUInt32LE(1));
      else if (d[0] === 3 && d.length === 9) fee.price = u64(d, 1);
      else if (!([1, 4].includes(d[0]) && d.length === 5)) refuse("an unknown compute budget step");
      return true;
    }
    if (ix.program === ATA) {
      if (d.length > 1 || d[0] > 1 || a.length !== 6) refuse("an unknown token account step");
      if (a[2] !== agent && !policy.payees.has(a[2])) refuse("it would open a token account for someone not listed");
      return true;
    }
    return false;
  }
  function feeWithin({ payer, signers }, fee, ctx) {
    if (payer !== agent) return;
    const lamports = 5000n * BigInt(signers.length) + (fee.price * fee.units + 999_999n) / 1_000_000n;
    if (valueUsd(lamports, 9, ctx.nativePrice) > ctx.policy.maxGasUsd) refuse(`the network fee is over ${show(ctx.policy.maxGasUsd)}`);
  }
  function within(bucket, usd, ctx, what) {
    const limit = ctx.policy[bucket];
    if (usd > limit.maxUsd) hold(`${show(usd)} is over the ${show(limit.maxUsd)} limit for one ${what}`);
    if (ctx.spent[bucket] + usd > limit.dailyUsd) hold(`this would pass the ${show(limit.dailyUsd)} ${what} limit for 24 hours`);
    return { bucket, usd };
  }

  function payment(method, params, ctx) {
    if (![1, 2].includes(params.length) || typeof params[0] !== "string") refuse("expected one transaction in base64");
    const site = sellerSite(params[1]);
    const t = open(params[0], { tables: false });
    if (!t.signers.includes(agent)) refuse("this wallet is not asked to sign");
    if (method === "signAndSendTransaction" && t.signers.length !== 1) refuse("others must sign too, so it cannot be sent from here");
    const fee = { units: MAX_UNITS, price: 0n };
    let spend;
    let seller;
    for (const ix of t.steps) {
      const [d, a] = [ix.data, ix.accounts];
      if (harmless(ix, fee)) continue;
      if (ix.program === MEMO && d.length <= 128 && a.every((x) => x === agent)) continue;
      if ((ix.program === TOKEN || ix.program === TOKEN_2022) && d.length === 1 && d[0] === 5 && a.length === 2 && a[1] === agent) continue; // taking back an approval
      if (spend) refuse("one payment per transaction");
      if (ix.program === SYSTEM && d.length === 12 && d.readUInt32LE(0) === 2 && a.length === 2) {
        if (a[0] !== agent) refuse("the SOL does not come from this wallet");
        if (!policy.payees.has(a[1])) refuse(`${a[1]} is not a listed payee`);
        spend = within("payments", valueUsd(u64(d, 4), 9, ctx.nativePrice), ctx, "payment");
      } else if ((ix.program === TOKEN || ix.program === TOKEN_2022) && d.length === 10 && d[0] === 12 && a.length === 4) {
        const [source, mint, destination, owner] = a;
        const token = policy.tokens.get(mint) ?? refuse(`${mint} is not a listed token`);
        const from = accounts.get(source);
        if (ix.program !== programOf(mint) || d[9] !== token.decimals || owner !== agent || from?.owner !== agent || from.mint !== mint) refuse("the tokens do not come from this wallet's own account");
        const to = accounts.get(destination);
        const usd = valueUsd(u64(d, 1), token.decimals, ctx.prices.get(mint));
        if (to && to.mint === mint && policy.payees.has(to.owner)) spend = within("payments", usd, ctx, "payment");
        // In an x402 payment the service's side pays the network fee. A plain transfer to a stranger is not one.
        else if (policy.x402?.token === mint && t.payer !== agent) {
          needSeller(policy, site);
          spend = within("x402", usd, ctx, "x402 payment");
          if (site) seller = { site, wallet: destination }; // the token account: it is fixed for one wallet and one token
        } else refuse("the tokens do not go to a listed payee");
      } else refuse("the transaction has a step that is not allowed");
    }
    feeWithin(t, fee, ctx);
    return { action: "allow", reason: spend ? "payment within the policy" : "no money moves", spend, seller, sign: { tx: t.tx, send: method === "signAndSendTransaction" } };
  }

  async function swap(params, ctx) {
    const { sell, buy, amount } = params[0] ?? {};
    if (!policy.swaps) refuse("swaps are not allowed");
    if (params.length !== 1 || Object.keys(params[0]).some((k) => !["sell", "buy", "amount"].includes(k))) refuse("a swap takes sell, buy and amount only");
    const find = (q) => [...policy.tokens.values()].find((t) => t.address === q || t.symbol === q) ?? refuse(`${String(q).slice(0, 60)} is not a listed token`);
    const [from, to] = [find(sell), find(buy)];
    if (from === to) refuse("the swap ends in the token it starts with");
    const m = /^(\d{1,15})(?:\.(\d+))?$/.exec(String(amount)) ?? refuse("amount must be a plain number of tokens, such as 10 or 0.5");
    if ((m[2] ?? "").length > from.decimals) refuse(`${from.symbol} has only ${from.decimals} decimal places`);
    const units = BigInt(m[1] + (m[2] ?? "").padEnd(from.decimals, "0"));
    if (units === 0n) refuse("the swap has no input amount");
    const spend = within("swaps", valueUsd(units, from.decimals, ctx.prices.get(from.address)), ctx, "swap");

    // Half of the allowance goes to the swap, half stays for the price feed being a little behind.
    const bps = policy.swaps.slippageBps;
    const ask = bps / 2n;
    const quote = await (await fetcher(`${JUP_API}/quote?inputMint=${from.address}&outputMint=${to.address}&amount=${units}&slippageBps=${ask}`, { signal: AbortSignal.timeout(10_000) })).json();
    if (!quote?.outAmount) refuse("Jupiter has no route for this swap");
    const out = BigInt(quote.outAmount);
    const floor = (out * (10_000n - ask)) / 10_000n;
    const inUsd = units * ctx.prices.get(from.address) * 10n ** BigInt(to.decimals);
    if (floor * ctx.prices.get(to.address) * 10n ** BigInt(from.decimals) * 10_000n < inUsd * (10_000n - bps)) refuse(`the swap may return more than ${Number(bps) / 100}% below the market price`);
    const built = await (await fetcher(`${JUP_API}/swap`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ quoteResponse: quote, userPublicKey: agent, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true, prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: 2_000_000, priorityLevel: "high" } } }),
      signal: AbortSignal.timeout(15_000),
    })).json();
    if (typeof built?.swapTransaction !== "string") refuse("Jupiter could not build this swap");

    const t = open(built.swapTransaction, { tables: true });
    if (t.payer !== agent || t.signers.length !== 1) refuse("the swap needs another signer");
    const [source, destination] = await Promise.all([from, to].map((x) => ataOf(agent, x.address, programOf(x.address))));
    const fee = { units: MAX_UNITS, price: 0n };
    let wrapped = 0n;
    let route = null;
    for (const ix of t.steps) {
      const [d, a] = [ix.data, ix.accounts];
      if (harmless(ix, fee)) continue;
      if (ix.program === SYSTEM && d.length === 12 && d.readUInt32LE(0) === 2 && a[0] === agent && a[1] === wsolAccount) wrapped += u64(d, 4);
      else if (ix.program === TOKEN && d.length === 1 && d[0] === 17) continue; // count the wrapped SOL
      else if (ix.program === TOKEN && d.length === 1 && d[0] === 9 && a[0] === wsolAccount && a[1] === agent && a[2] === agent) continue; // unwrap
      else if (ix.program === JUPITER && !route && ROUTES[d.toString("hex", 0, 8)] && d.length > 27) route = ix;
      else refuse("Jupiter's transaction has a step that is not allowed");
    }
    if (!route) refuse("Jupiter's transaction has no swap in it");
    if (wrapped !== (from.address === WSOL ? units : 0n)) refuse("Jupiter's transaction wraps a different amount of SOL");
    const at = ROUTES[route.data.toString("hex", 0, 8)];
    const other = at.override === undefined ? JUPITER : route.accounts[at.override]; // Jupiter's own address means "none"
    if (route.accounts[at.signer] !== agent || route.accounts[at.source] !== source) refuse("the swap does not sell from this wallet's own account");
    if (route.accounts[at.destination] !== destination || (other !== JUPITER && other !== destination)) refuse("the output goes to another account");
    // Both layouts end with: amount in (8 bytes), quoted out (8), slippage (2), platform fee (1).
    const end = route.data.length - 19;
    if (u64(route.data, end) !== units || u64(route.data, end + 8) < out || BigInt(route.data.readUInt16LE(end + 16)) > ask || route.data[end + 18] !== 0) refuse("Jupiter's transaction does not match its quote");
    feeWithin(t, fee, ctx);
    return { action: "allow", reason: `swap ${amount} ${from.symbol} to ${to.symbol}`, spend, buys: to.trusted ? [] : [to.address], sign: { tx: t.tx, send: true } };
  }

  return {
    address: agent,
    signing: new Set(["signTransaction", "signAndSendTransaction", "guard_swap", "signMessage", "signAllTransactions", "sendTransaction"]),
    reads: new Set(["getAccountInfo", "getBalance", "getBlockHeight", "getLatestBlockhash", "getMinimumBalanceForRentExemption", "getMultipleAccounts", "getRecentPrioritizationFees", "getSignatureStatuses", "getSignaturesForAddress", "getSlot", "getTokenAccountBalance", "getTokenAccountsByOwner", "getTransaction", "simulateTransaction"]),
    async check() {
      if (rpcUrl && (await rpc("getGenesisHash", [])) !== MAINNET) throw new Error("GUARD_RPC_URL is not on Solana mainnet");
    },
    async decide({ method, params }, ctx) {
      try {
        if (!Array.isArray(params)) refuse("params must be a list");
        if (method === "guard_swap") return await swap(params, ctx);
        if (method === "signTransaction" || method === "signAndSendTransaction") return payment(method, params, ctx);
        return refuse(`${method} is never signed`);
      } catch (err) {
        if (err instanceof Stop) return { action: err.action, reason: err.message };
        return { action: "refuse", reason: "the request could not be read" };
      }
    },
    async sign({ tx, send }) {
      if (dryRun) return send ? `dry-run-${++sent}` : getBase64EncodedWireTransaction(tx); // not signed
      const signature = await signBytes(pair.privateKey, tx.messageBytes);
      const signed = getBase64EncodedWireTransaction({ ...tx, signatures: { ...tx.signatures, [agent]: signature } });
      if (!send) return signed;
      await rpc("sendTransaction", [signed, { encoding: "base64" }]);
      return getBase58Decoder().decode(signature);
    },
  };
}
