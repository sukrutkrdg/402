/**
 * EVM stateful multi-call bundle simulation (eth_simulateV1) & ERC-5792 atomic
 * Smart Wallet batch builder (wallet_sendCalls v2.0.0).
 *
 * WHY THIS MATTERS:
 *   1. Before this module, you could not `eth_call` a swap transaction before the
 *      user mined `approve()` on-chain (it would revert with insufficient allowance),
 *      and GoPlus has a blind window on brand-new 0-day tokens.
 *      `eth_simulateV1` (supported natively on Base, Ethereum and Arbitrum RPCs)
 *      executes `[resetApprove?, approve, swap, postBuyTransferProbe]` sequence
 *      inside ONE simulated block with state persisted from call to call:
 *        - Catches swaps that would revert on-chain right now.
 *        - Verifies from simulated Transfer logs that `taker` actually receives
 *          at least `minOut` of the bought token (catching hidden buy taxes).
 *        - On non-major ERC-20 buys, probes transferring 10% of `minOut` out of
 *          `taker` right after the buy (catching same-block buyer locks, stealth
 *          blacklists on purchase, and transfer taxes from 20%).
 *   2. Base Smart Wallets (Coinbase Smart Wallet, EIP-5792, EIP-7702) can execute
 *      `[resetApprove?, approve, swap]` atomically in ONE `wallet_sendCalls`
 *      request — one signature, zero dangling allowance if the swap reverts, and
 *      ERC-8021 Builder Code attribution via `capabilities.dataSuffix`.
 */

import { decodeEventLog, encodeFunctionData, erc20Abi, parseAbiItem, type Address, type Hex, type PublicClient } from "viem";
import { OUR_DATA_SUFFIX } from "./builder-suffix";

const NATIVE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const DEAD = "0x000000000000000000000000000000000000dead";
const TRANSFER_EVENT = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");

export interface SimQuoteShape {
  sell: { symbol: string; address: string; amountBaseUnits: string };
  buy: { symbol: string; address: string; minAmountBaseUnits?: string | null; amountBaseUnits?: string | null };
  needsApproval: {
    token: string;
    spender: string;
    resetToZeroFirst?: boolean;
    resetTransaction?: { to: string; data: string; value?: string };
    approveTransaction?: { to: string; data: string; value?: string };
  } | null;
  insufficientBalance?: boolean;
  transaction: { chainId: number; from: string; to: string; data: string; value: string; gas?: string | null };
}

export interface Erc5792Call {
  to: string;
  data: string;
  value: string;
}

export interface Erc5792Batch {
  version: "2.0.0";
  chainId: string;
  from: string;
  atomicRequired: true;
  calls: Erc5792Call[];
  capabilities: {
    dataSuffix: { value: string; optional: true };
    paymasterService?: { optional: true };
  };
}

const toHexQuantity = (decOrHex: string | bigint | number | undefined | null): string => {
  if (decOrHex === undefined || decOrHex === null || decOrHex === "") return "0x0";
  if (typeof decOrHex === "bigint") return `0x${decOrHex.toString(16)}`;
  if (typeof decOrHex === "number") return `0x${Math.max(0, Math.floor(decOrHex)).toString(16)}`;
  const s = String(decOrHex).trim();
  if (/^0x[0-9a-fA-F]+$/.test(s)) return s.toLowerCase();
  if (/^\d+$/.test(s)) return `0x${BigInt(s).toString(16)}`;
  return "0x0";
};

/**
 * Build an EIP-5792 `wallet_sendCalls` atomic batch (`[resetApprove?, approve?, swap]`)
 * ready for Base Smart Wallet / EIP-7702 / WalletConnect smart accounts.
 */
export function buildErc5792Batch(q: SimQuoteShape, taker: string, dataSuffix: string = OUR_DATA_SUFFIX): Erc5792Batch {
  const calls: Erc5792Call[] = [];
  if (q.needsApproval) {
    if (q.needsApproval.resetToZeroFirst) {
      const resetData =
        q.needsApproval.resetTransaction?.data ??
        encodeFunctionData({
          abi: erc20Abi,
          functionName: "approve",
          args: [q.needsApproval.spender as Address, 0n],
        });
      calls.push({
        to: q.needsApproval.token,
        data: resetData,
        value: "0x0",
      });
    }
    const sellAmt = /^\d+$/.test(q.sell.amountBaseUnits) ? BigInt(q.sell.amountBaseUnits) : 0n;
    const approveData = encodeFunctionData({
      abi: erc20Abi,
      functionName: "approve",
      args: [q.needsApproval.spender as Address, sellAmt],
    });
    calls.push({
      to: q.needsApproval.token,
      data: approveData,
      value: "0x0",
    });
  }

  calls.push({
    to: q.transaction.to,
    data: q.transaction.data,
    value: toHexQuantity(q.transaction.value),
  });

  const chainIdNum = Number(q.transaction.chainId);
  return {
    version: "2.0.0",
    chainId: toHexQuantity(chainIdNum),
    from: taker,
    atomicRequired: true,
    calls,
    capabilities: {
      dataSuffix: { value: dataSuffix, optional: true },
      ...(chainIdNum === 8453 ? { paymasterService: { optional: true } } : {}),
    },
  };
}

export interface BundleSimResult {
  ran: boolean;
  ok: boolean;
  stepsSimulated: number;
  receivedBaseUnits?: string | null;
  postBuyTransferOk?: boolean | null;
  /** Share of the probe transfer that did not arrive, in percent. null when no transfer log was seen. */
  postBuyTransferTaxPct?: number | null;
  failedStep?: "reset_approval" | "approval" | "swap" | "post_buy_transfer";
  detail: string;
}

interface RpcSimLog {
  address?: string;
  topics?: string[];
  data?: string;
}

interface RpcSimCallResult {
  status?: string;
  returnData?: string;
  logs?: RpcSimLog[];
  error?: { code?: number; message?: string } | string;
}

/** A probe transfer losing this much or more fails the simulation (the launchpad tax gate's risk line). */
const PROBE_TAX_STOP_PCT = 20;

function isSimEnabledInEnv(): boolean {
  if (process.env.ENABLE_BUNDLE_SIM_IN_TESTS === "true") return true;
  if (process.env.DISABLE_BUNDLE_SIM === "1") return false;
  if (process.env.NODE_ENV === "test") return false;
  return true;
}

function sumReceivedInLogs(logs: RpcSimLog[] | undefined, tokenAddr: string, recipient: string): bigint | null {
  if (!Array.isArray(logs) || logs.length === 0) return null;
  const wantToken = tokenAddr.toLowerCase();
  const wantTo = recipient.toLowerCase();
  let total = 0n;
  let sawAny = false;
  for (const log of logs) {
    if ((log.address || "").toLowerCase() !== wantToken) continue;
    if (!Array.isArray(log.topics) || log.topics.length < 3 || !log.data) continue;
    try {
      const ev = decodeEventLog({
        abi: [TRANSFER_EVENT],
        data: log.data as Hex,
        topics: log.topics as [Hex, ...Hex[]],
      });
      if (ev.eventName === "Transfer" && String(ev.args.to).toLowerCase() === wantTo) {
        total += ev.args.value;
        sawAny = true;
      }
    } catch {
      /* ignore non-standard Transfer */
    }
  }
  return sawAny ? total : null;
}

/**
 * Execute a stateful multi-call `eth_simulateV1` simulation of the exact swap
 * bundle (`[resetApprove?, approve?, swap, postBuyTransferProbe?]`).
 *
 * Degrades gracefully (`ran: false, ok: true`) if the chain's RPC does not
 * implement `eth_simulateV1` or times out, while returning a hard `ok: false`
 * whenever the simulated approval, swap, output floor, or post-buy transfer
 * demonstrably fails on-chain.
 */
export async function simulateSwapBundle(opts: {
  client: () => PublicClient;
  quote: SimQuoteShape;
  taker: string;
  buyMajor: boolean;
  forceRun?: boolean;
}): Promise<BundleSimResult> {
  if (!opts.forceRun && !isSimEnabledInEnv()) {
    return { ran: false, ok: true, stepsSimulated: 0, detail: "skipped in offline unit-test environment" };
  }
  const { quote: q, taker } = opts;
  if (q.insufficientBalance) {
    return { ran: false, ok: true, stepsSimulated: 0, detail: "skipped: taker has insufficient sell-token balance" };
  }

  const labels: Array<"reset_approval" | "approval" | "swap" | "post_buy_transfer"> = [];
  const calls: Array<{ from: string; to: string; data: string; value?: string }> = [];

  if (q.needsApproval) {
    if (q.needsApproval.resetToZeroFirst) {
      const resetData =
        q.needsApproval.resetTransaction?.data ??
        encodeFunctionData({
          abi: erc20Abi,
          functionName: "approve",
          args: [q.needsApproval.spender as Address, 0n],
        });
      labels.push("reset_approval");
      calls.push({ from: taker, to: q.needsApproval.token, data: resetData, value: "0x0" });
    }
    const sellAmt = /^\d+$/.test(q.sell.amountBaseUnits) ? BigInt(q.sell.amountBaseUnits) : 0n;
    const approveData =
      q.needsApproval.approveTransaction?.data ??
      encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [q.needsApproval.spender as Address, sellAmt],
      });
    labels.push("approval");
    calls.push({ from: taker, to: q.needsApproval.token, data: approveData, value: "0x0" });
  }

  labels.push("swap");
  calls.push({
    from: taker,
    to: q.transaction.to,
    data: q.transaction.data,
    value: toHexQuantity(q.transaction.value),
  });

  const buyAddrLc = q.buy.address.toLowerCase();
  const minOut =
    q.buy.minAmountBaseUnits && /^\d+$/.test(q.buy.minAmountBaseUnits)
      ? BigInt(q.buy.minAmountBaseUnits)
      : q.buy.amountBaseUnits && /^\d+$/.test(q.buy.amountBaseUnits)
        ? BigInt(q.buy.amountBaseUnits)
        : 0n;
  const probeAmount = !opts.buyMajor && buyAddrLc !== NATIVE && minOut > 0n ? (minOut >= 10n ? minOut / 10n : 1n) : 0n;

  if (probeAmount > 0n) {
    labels.push("post_buy_transfer");
    calls.push({
      from: taker,
      to: q.buy.address,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "transfer",
        args: [DEAD as Address, probeAmount],
      }),
      value: "0x0",
    });
  }

  let rawBlocks: Array<{ calls?: RpcSimCallResult[] }> | null = null;
  try {
    const client = opts.client();
    rawBlocks = (await client.request({
      method: "eth_simulateV1" as never,
      params: [
        {
          blockStateCalls: [{ calls }],
          validation: false,
          traceTransfers: true,
        },
        "latest",
      ] as never,
    })) as Array<{ calls?: RpcSimCallResult[] }>;
  } catch (err) {
    const msg = (err instanceof Error ? err.message : String(err)).slice(0, 160);
    return {
      ran: false,
      ok: true,
      stepsSimulated: 0,
      detail: `eth_simulateV1 unavailable on RPC (${msg})`,
    };
  }

  const callResults = Array.isArray(rawBlocks) ? rawBlocks[0]?.calls : undefined;
  if (!Array.isArray(callResults) || callResults.length !== calls.length) {
    return {
      ran: false,
      ok: true,
      stepsSimulated: 0,
      detail: "eth_simulateV1 returned an unexpected response shape",
    };
  }

  for (let i = 0; i < callResults.length; i++) {
    const r = callResults[i];
    const step = labels[i];
    const failed = r.status === "0x0" || Boolean(r.error);
    if (failed) {
      const errMsg = typeof r.error === "string" ? r.error : r.error?.message || "execution reverted";
      return {
        ran: true,
        ok: false,
        stepsSimulated: callResults.length,
        failedStep: step,
        postBuyTransferOk: step === "post_buy_transfer" ? false : null,
        detail:
          step === "post_buy_transfer"
            ? `newly bought ${q.buy.symbol} reverted when transferring out in the same block (${errMsg}) — likely buyer-lock honeypot`
            : `${step} reverted in live state-fork simulation (${errMsg})`,
      };
    }
  }

  const swapIdx = labels.indexOf("swap");
  const swapLogs = swapIdx >= 0 ? callResults[swapIdx]?.logs : undefined;
  const received = buyAddrLc !== NATIVE ? sumReceivedInLogs(swapLogs, buyAddrLc, taker) : null;

  if (received !== null && minOut > 0n && received < minOut) {
    return {
      ran: true,
      ok: false,
      stepsSimulated: callResults.length,
      receivedBaseUnits: received.toString(),
      failedStep: "swap",
      detail: `simulated swap delivered ${received.toString()} base units of ${q.buy.symbol} to taker, below required minimum ${minOut.toString()} (hidden buy tax or fee-on-transfer)`,
    };
  }

  // Every ERC-20 logs a Transfer when it moves. A non-major that logs none to the taker
  // has not shown that it delivered anything.
  if (received === null && !opts.buyMajor && buyAddrLc !== NATIVE) {
    return {
      ran: true,
      ok: false,
      stepsSimulated: callResults.length,
      receivedBaseUnits: null,
      failedStep: "swap",
      detail: `simulated swap succeeded but no ${q.buy.symbol} transfer to the taker was logged, so delivery is unproven`,
    };
  }

  let postBuyTransferOk: boolean | null = null;
  let taxPct: number | null = null;
  const probeIdx = labels.indexOf("post_buy_transfer");
  if (probeIdx >= 0 && probeAmount > 0n) {
    const deadReceived = sumReceivedInLogs(callResults[probeIdx]?.logs, buyAddrLc, DEAD);
    if (deadReceived !== null) taxPct = deadReceived >= probeAmount ? 0 : Number(((probeAmount - deadReceived) * 10_000n) / probeAmount) / 100;
    // No log at all (some tokens refuse or burn a transfer to the dead address silently) proves nothing either way.
    postBuyTransferOk = deadReceived === null ? null : true;
    if (taxPct !== null && taxPct >= PROBE_TAX_STOP_PCT) {
      return {
        ran: true,
        ok: false,
        stepsSimulated: callResults.length,
        receivedBaseUnits: received?.toString() ?? null,
        postBuyTransferOk: false,
        postBuyTransferTaxPct: taxPct,
        failedStep: "post_buy_transfer",
        detail: `post-buy transfer lost ${taxPct}% to a transfer tax (sent ${probeAmount.toString()}, recipient got ${deadReceived!.toString()})`,
      };
    }
  }

  return {
    ran: true,
    ok: true,
    stepsSimulated: callResults.length,
    receivedBaseUnits: received?.toString() ?? null,
    postBuyTransferOk,
    postBuyTransferTaxPct: taxPct,
    detail:
      `all ${callResults.length} steps (${labels.join(" → ")}) succeeded on live chain state` +
      (taxPct ? `; a transfer of the bought token loses ${taxPct}% to a transfer tax` : "") +
      (probeIdx >= 0 && taxPct === null ? "; the transfer probe logged no arrival, so transferability is not proven" : ""),
  };
}
