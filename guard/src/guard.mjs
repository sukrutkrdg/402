/** Ties the decision to the outside world: prices, the 24-hour record, the owner, the chain. */
import { createPublicClient, http, parseAbi } from "viem";
import { evmChain } from "./evm.mjs";
import { PRICE_SCALE } from "./policy.mjs";
import { marketClosed, NOT_PAUSED } from "./stocks.mjs";
import { tokenVerdict } from "./token-check.mjs";

const FEED = parseAbi([
  "function decimals() view returns (uint8)",
  "function latestRoundData() view returns (uint80, int256 answer, uint256, uint256 updatedAt, uint80)",
]);
const FEED_MAX_AGE = 26 * 3600; // Chainlink dollar feeds update at least daily
const NO_LIMIT = 1n << 240n;
const LIMITED = ["payments", "x402", "swaps"];

/** The owner said yes to this request: amounts may pass the limits, every other rule still holds. */
const withoutLimits = (policy) => ({
  ...policy,
  ...Object.fromEntries(LIMITED.map((k) => [k, policy[k] && { ...policy[k], maxUsd: NO_LIMIT, dailyUsd: NO_LIMIT }])),
});

/**
 * `chain` knows how to read, decide and sign on one network: evmChain() here, or
 * solanaChain() from solana.mjs. Without it, `account` is used on an EVM chain.
 */
export function createGuard({ policy, account, chain, store, rpcUrl, priceRpcUrl, dryRun = false, creditToken, clock = () => Math.floor(Date.now() / 1000), verdict = tokenVerdict }) {
  const network = chain ?? evmChain({ policy, account, rpcUrl, dryRun });
  const pricesHere = !policy.solana && policy.priceChainId === policy.chainId;
  const feedUrl = priceRpcUrl ?? (pricesHere ? rpcUrl : undefined);
  const feeds = feedUrl ? createPublicClient({ transport: http(feedUrl) }) : null;
  let queue = Promise.resolve();

  async function price(p, now) {
    if (p.fixed) return p.fixed;
    if (!feeds) throw new Error("a price feed needs an RPC address");
    const [decimals, round] = await Promise.all([
      feeds.readContract({ address: p.feed, abi: FEED, functionName: "decimals" }),
      feeds.readContract({ address: p.feed, abi: FEED, functionName: "latestRoundData" }),
    ]);
    if (round[1] <= 0n || now - Number(round[3]) > FEED_MAX_AGE) throw new Error("the price feed is stale");
    return (round[1] * PRICE_SCALE) / 10n ** BigInt(decimals);
  }

  /**
   * A stock's reference price is worth nothing while the market is shut, or while the issuer
   * has stopped mint or burn for a split or dividend: the feed stands still, the token trades on.
   */
  async function stockPrice(t, now) {
    const shut = marketClosed(now);
    if (shut) throw new Error(shut);
    if (!feeds) throw new Error("a price feed needs an RPC address");
    const [p, ...paused] = await Promise.all([price(t.price, now), ...[0, 1, 2].map((what) => feeds.readContract({ address: t.address, abi: NOT_PAUSED, functionName: "isPaused", args: [what] }))]);
    if (paused.some((x) => x !== false)) throw new Error("the issuer has paused it");
    return p;
  }

  async function handle(request) {
    const now = clock();
    const prices = new Map();
    const noPrice = new Map();
    let nativePrice;
    try {
      const tokens = [...policy.tokens.values()].filter((t) => !t.stock);
      const all = await Promise.all([price(policy.nativePrice, now), ...tokens.map((t) => price(t.price, now))]);
      nativePrice = all[0];
      tokens.forEach((t, i) => prices.set(t.address, all[i + 1]));
    } catch (err) {
      return { action: "refuse", reason: `prices could not be read: ${err.shortMessage ?? err.message}` };
    }
    // Only the stocks this request names, and a missing price stops only what needs it.
    const text = JSON.stringify(request, (_key, v) => (typeof v === "bigint" ? v.toString() : v))?.toLowerCase() ?? "";
    await Promise.all([...policy.tokens.values()].filter((t) => t.stock && text.includes(t.address.slice(2))).map(async (t) => {
      try {
        prices.set(t.address, await stockPrice(t, now));
      } catch (err) {
        noPrice.set(t.address, `no price for ${t.symbol} right now: ${err.shortMessage ?? err.message}`);
      }
    }));

    const approved = store.isApproved(request, now);
    let d = await network.decide(request, { policy: approved ? withoutLimits(policy) : policy, prices, noPrice, nativePrice, spent: store.spent(now), now });

    if (d.action === "allow" && policy.tokenCheck) {
      for (const token of d.buys ?? []) {
        const v = await verdict(token, { url: policy.tokenCheck.url, param: policy.solana ? "mint" : "address", creditToken });
        if (v === "AVOID") d = { action: "refuse", reason: `402.com.tr says AVOID for ${token}` };
        else if (v !== "SAFE" && !approved) d = { action: "hold", reason: v === "unknown" ? `no signed verdict for ${token}` : `402.com.tr says ${v} for ${token}` };
        if (d.action !== "allow") break;
      }
    }
    // A site that suddenly wants its money elsewhere may have been taken over. The owner approves the new
    // wallet, not one payment: x402 payments are made anew on every try, and on Solana they expire in a minute.
    let ask = request;
    let newWallet = null;
    if (d.action === "allow" && d.seller) {
      const { site, wallet } = d.seller;
      const before = store.sellerWallets(policy.chainId, site);
      if (before.length && !before.includes(wallet)) {
        newWallet = { method: "guard_newSellerWallet", params: [{ network: policy.chainId, seller: site, wallet }] };
        if (!store.isApproved(newWallet, now)) {
          ask = newWallet;
          d = { action: "hold", reason: `${site} was paid at ${before.at(-1)} before and now wants the money at ${wallet}` };
        }
      }
    }
    if (d.action === "hold") {
      try {
        return { action: "hold", reason: d.reason, approvalId: store.hold(ask, d.reason, now) };
      } catch (err) {
        return { action: "refuse", reason: err.message };
      }
    }
    if (d.action !== "allow") return { action: "refuse", reason: d.reason };

    // Counted before signing: a crash may waste some of the limit, never extend it.
    if (d.spend) store.record(d.spend, now);
    if (d.seller) store.rememberSeller(policy.chainId, d.seller);
    if (newWallet) store.use(newWallet);
    if (approved) store.use(request);
    try {
      return { action: "allow", reason: d.reason, result: await network.sign(d.sign, nativePrice) };
    } catch (err) {
      return { action: "refuse", reason: `allowed, but not sent: ${err.shortMessage ?? err.message}` };
    }
  }

  return {
    address: network.address,
    chainId: policy.chainId,
    signing: network.signing,
    reads: network.reads,
    /** Throws when an RPC address belongs to another network than the policy says. */
    async check() {
      await network.check();
      if (feeds && (await feeds.getChainId()) !== policy.priceChainId) throw new Error(`the price RPC is not on chain ${policy.priceChainId}`);
    },
    /** One at a time, so two requests cannot both fit under the same limit. */
    request(request) {
      const run = queue.then(() => handle(request));
      queue = run.catch(() => {});
      return run;
    },
  };
}
