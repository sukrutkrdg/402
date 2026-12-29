/** Ties the decision to the outside world: prices, the 24-hour record, the owner, the key. */
import { createPublicClient, createWalletClient, http, parseAbi } from "viem";
import { decide, valueUsd } from "./decide.mjs";
import { PRICE_SCALE } from "./policy.mjs";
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

export function createGuard({ policy, account, store, rpcUrl, dryRun = false, creditToken, clock = () => Math.floor(Date.now() / 1000), verdict = tokenVerdict }) {
  const chain = { id: policy.chainId, name: `chain ${policy.chainId}`, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [rpcUrl ?? "http://127.0.0.1:0"] } } };
  const reader = rpcUrl ? createPublicClient({ chain, transport: http(rpcUrl) }) : null;
  const agent = account.address.toLowerCase();
  let queue = Promise.resolve();
  let sent = 0;

  async function price(p, now) {
    if (p.fixed) return p.fixed;
    if (!reader) throw new Error("a price feed needs an RPC address");
    const [decimals, round] = await Promise.all([
      reader.readContract({ address: p.feed, abi: FEED, functionName: "decimals" }),
      reader.readContract({ address: p.feed, abi: FEED, functionName: "latestRoundData" }),
    ]);
    if (round[1] <= 0n || now - Number(round[3]) > FEED_MAX_AGE) throw new Error("the price feed is stale");
    return (round[1] * PRICE_SCALE) / 10n ** BigInt(decimals);
  }

  async function sign(plan, nativePrice) {
    if (plan.kind === "message") return account.signMessage({ message: plan.text });
    if (plan.kind === "typedData") return account.signTypedData({ domain: plan.domain, types: plan.types, primaryType: plan.primaryType, message: plan.message });
    if (dryRun) return `0x${(++sent).toString(16).padStart(64, "0")}`;
    const fees = await reader.estimateFeesPerGas();
    const maxFeePerGas = plan.maxFeePerGas ?? fees.maxFeePerGas;
    const maxPriorityFeePerGas = fees.maxPriorityFeePerGas < maxFeePerGas ? fees.maxPriorityFeePerGas : maxFeePerGas;
    const tx = { account, to: plan.to, data: plan.data, value: plan.value };
    const gas = plan.gas ?? ((await reader.estimateGas(tx)) * 12n) / 10n;
    if (valueUsd(gas * maxFeePerGas, 18, nativePrice) > policy.maxGasUsd) throw new Error("the gas fee is over the limit");
    return createWalletClient({ account, chain, transport: http(rpcUrl) }).sendTransaction({ ...tx, gas, maxFeePerGas, maxPriorityFeePerGas });
  }

  async function handle(request) {
    const now = clock();
    const prices = new Map();
    let nativePrice;
    try {
      const tokens = [...policy.tokens.values()];
      const all = await Promise.all([price(policy.nativePrice, now), ...tokens.map((t) => price(t.price, now))]);
      nativePrice = all[0];
      tokens.forEach((t, i) => prices.set(t.address, all[i + 1]));
    } catch (err) {
      return { action: "refuse", reason: `prices could not be read: ${err.shortMessage ?? err.message}` };
    }

    const approved = store.isApproved(request, now);
    let d = decide(request, { policy: approved ? withoutLimits(policy) : policy, agent, prices, nativePrice, spent: store.spent(now), now });

    if (d.action === "allow" && policy.tokenCheck) {
      for (const token of d.buys ?? []) {
        const v = await verdict(token, { url: policy.tokenCheck.url, creditToken });
        if (v === "AVOID") d = { action: "refuse", reason: `402.com.tr says AVOID for ${token}` };
        else if (v !== "SAFE" && !approved) d = { action: "hold", reason: v === "unknown" ? `no signed verdict for ${token}` : `402.com.tr says ${v} for ${token}` };
        if (d.action !== "allow") break;
      }
    }
    if (d.action === "hold") {
      try {
        return { action: "hold", reason: d.reason, approvalId: store.hold(request, d.reason, now) };
      } catch (err) {
        return { action: "refuse", reason: err.message };
      }
    }
    if (d.action !== "allow") return { action: "refuse", reason: d.reason };

    // Counted before signing: a crash may waste some of the limit, never extend it.
    if (d.spend) store.record(d.spend, now);
    if (approved) store.use(request);
    try {
      return { action: "allow", reason: d.reason, result: await sign(d.sign, nativePrice) };
    } catch (err) {
      return { action: "refuse", reason: `allowed, but not sent: ${err.shortMessage ?? err.message}` };
    }
  }

  return {
    address: account.address,
    chainId: policy.chainId,
    /** One at a time, so two requests cannot both fit under the same limit. */
    request(request) {
      const run = queue.then(() => handle(request));
      queue = run.catch(() => {});
      return run;
    },
  };
}
