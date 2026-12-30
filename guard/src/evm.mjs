/** Ethereum and every chain that works like it. */
import { createPublicClient, createWalletClient, http, parseAbi } from "viem";
import { decide, LIFI, valueUsd, ZEROEX } from "./decide.mjs";

// 0x records each Settler it deploys here; token 2 is the one swaps are sent to.
const REGISTRY = "0x00000000000004533Fe15556B1E086BB1A72cEae";
const REGISTRY_ABI = parseAbi(["function ownerOf(uint256) view returns (address)", "function prev(uint128) view returns (address)"]);
const LOUPE_ABI = parseAbi(["function facetAddress(bytes4) view returns (address)"]);

export function evmChain({ policy, account, rpcUrl, dryRun }) {
  const chain = { id: policy.chainId, name: `chain ${policy.chainId}`, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [rpcUrl ?? "http://127.0.0.1:0"] } } };
  const reader = rpcUrl ? createPublicClient({ chain, transport: http(rpcUrl) }) : null;
  const agent = account.address.toLowerCase();
  let sent = 0;

  async function settlers() {
    if (!reader) return new Set();
    const read = (functionName) => reader.readContract({ address: REGISTRY, abi: REGISTRY_ABI, functionName, args: [2n] }).catch(() => null);
    return new Set((await Promise.all([read("ownerOf"), read("prev")])).filter((a) => a && !/^0x0+$/.test(a)).map((a) => a.toLowerCase()));
  }

  /** The contract that LiFi's Diamond runs for this call right now. */
  async function lifiCode(tx) {
    const selector = String(tx.data ?? tx.input).slice(0, 10);
    if (!reader || !/^0x[0-9a-fA-F]{8}$/.test(selector)) return undefined;
    const code = await reader.readContract({ address: LIFI, abi: LOUPE_ABI, functionName: "facetAddress", args: [selector] }).catch(() => undefined);
    return code?.toLowerCase();
  }

  return {
    address: account.address,
    signing: new Set(["eth_sendTransaction", "eth_signTypedData_v4", "personal_sign", "eth_sign", "eth_signTransaction", "eth_sendRawTransaction", "wallet_sendCalls"]),
    reads: new Set(["eth_blockNumber", "eth_call", "eth_estimateGas", "eth_feeHistory", "eth_gasPrice", "eth_getBalance", "eth_getBlockByNumber", "eth_getCode", "eth_getLogs", "eth_getTransactionByHash", "eth_getTransactionCount", "eth_getTransactionReceipt", "eth_maxPriorityFeePerGas"]),
    async check() {
      if (reader && (await reader.getChainId()) !== policy.chainId) throw new Error(`GUARD_RPC_URL is not on chain ${policy.chainId}`);
    },
    async decide(request, ctx) {
      const tx = request.params?.[0];
      const to = typeof tx?.to === "string" ? tx.to.toLowerCase() : null;
      return decide(request, {
        ...ctx,
        agent,
        settlers: policy.swaps?.zeroEx && to === ZEROEX ? await settlers() : undefined,
        lifiCode: policy.swaps?.lifi && to === LIFI ? await lifiCode(tx) : undefined,
      });
    },
    async sign(plan, nativePrice) {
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
    },
  };
}
