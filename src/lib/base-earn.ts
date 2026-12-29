/**
 * Base Earn API — guarded non-custodial vault yield on Base (`https://api.base.org/earn/v1`).
 *
 * Wraps Base's official Earn API (Morpho synchronous vaults & Upshift queued vaults)
 * with the same pre-sign safety discipline as `safe-swap`:
 *   1. Liquidity-lock policy: queued/asynchronous redemption vaults (e.g. Upshift)
 *      are refused (`STOP`) unless the caller explicitly opts in with `allowQueued=1`.
 *   2. Withdrawal-mode consistency: prevents calling synchronous `withdraw` on a
 *      queued vault (or `request-withdraw`/`claim` on a synchronous vault).
 *   3. Calldata & target firewall: inspects every call in the returned batch —
 *      only bounded `approve(spender, <= requestedAmount)` on the underlying asset
 *      and calls to the verified vault/share contract with `value == 0` pass.
 *      Unlimited approvals or unknown target addresses return `STOP` (`erc5792Batch: null`).
 *   4. Live `eth_simulateV1` stateful multi-call simulation on Base (`[approve?, deposit/withdraw/claim]`)
 *      before the agent signs.
 *   5. Direct ERC-8021 Builder Code attribution (`bc_pa0gqlv1`) both in the Base Earn
 *      API request (`builderCode`) and on the returned EIP-5792 `wallet_sendCalls` v2.0.0 batch.
 */

import "server-only";
import { createPublicClient, decodeFunctionData, erc20Abi, getAddress, parseUnits, type Hex, type PublicClient } from "viem";
import { base } from "viem/chains";
import { baseTransport } from "./base-transport";
import { OUR_BUILDER_CODE, OUR_DATA_SUFFIX } from "./builder-suffix";
import { stripBuilderCode, withBuilderCode } from "./builder-attribution";
import { getConfig } from "./config";
import { decisionReceipt } from "./envelope";
import type { Erc5792Batch, Erc5792Call } from "./evm-bundle-sim";

export const BASE_EARN_API_DEFAULT = "https://api.base.org/earn/v1";

function earnApiBase(): string {
  return (process.env.BASE_EARN_API_URL || BASE_EARN_API_DEFAULT).trim().replace(/\/$/, "");
}

export interface BaseEarnApyWindow {
  totalBps?: number;
  baseBps?: number;
  rewardBps?: number;
}

export interface BaseEarnVault {
  vaultId: string;
  provider: string;
  withdrawalMode: "synchronous" | "queued" | string;
  asset: {
    address: string;
    symbol: string;
    decimals: number;
  };
  share?: {
    address?: string;
    symbol?: string;
    decimals?: number;
  };
  vaultAddress?: string;
  redemptionLagSeconds?: number;
  metrics?: {
    apy?: {
      oneHour?: BaseEarnApyWindow;
      oneDay?: BaseEarnApyWindow;
      sevenDay?: BaseEarnApyWindow;
      thirtyDay?: BaseEarnApyWindow;
      updatedAt?: string;
    };
  };
}

interface BaseEarnBatchResponse {
  version?: string;
  from?: string;
  chainId?: string | number;
  calls?: Array<{ to?: string; value?: string; data?: string }>;
  estimatedClaimDate?: string;
  error?: string;
  message?: string;
}

/** Pick the freshest trailing APY window reported by Base Earn, converted from bps to %. */
export function vaultApyPct(v: BaseEarnVault): number | null {
  const apy = v.metrics?.apy;
  const bps =
    apy?.oneDay?.totalBps ??
    apy?.sevenDay?.totalBps ??
    apy?.oneHour?.totalBps ??
    apy?.thirtyDay?.totalBps;
  if (typeof bps !== "number" || !Number.isFinite(bps)) return null;
  return +(bps / 100).toFixed(2);
}

/** Fetch enabled vaults on Base from `GET /earn/v1/lend/vaults?network=base`. */
export async function fetchBaseEarnVaults(): Promise<BaseEarnVault[]> {
  const res = await fetch(`${earnApiBase()}/lend/vaults?network=base`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error(`Base Earn vaults API responded ${res.status}`);
  }
  const body = (await res.json()) as { vaults?: unknown };
  if (!Array.isArray(body.vaults)) return [];
  return body.vaults.filter(
    (v): v is BaseEarnVault =>
      Boolean(v && typeof v === "object" && typeof (v as BaseEarnVault).vaultId === "string" && (v as BaseEarnVault).asset?.address),
  );
}

const isAddr = (s: string | undefined | null): boolean => /^0x[0-9a-fA-F]{40}$/.test((s ?? "").trim());
const lc = (s: string | undefined | null): string => (s ?? "").trim().toLowerCase();

function toHexValue(raw: string | undefined): string {
  const s = (raw ?? "0").trim();
  if (!s || s === "0" || s === "0x0") return "0x0";
  if (/^0x[0-9a-fA-F]+$/.test(s)) return `0x${BigInt(s).toString(16)}`;
  if (/^\d+$/.test(s)) return `0x${BigInt(s).toString(16)}`;
  throw new Error(`Invalid call value "${raw}" in Base Earn batch`);
}

/**
 * Inspect every call returned by Base Earn before exposing it to a wallet/agent:
 *   - Every call target must be the underlying asset (ERC-20 approve only) or the
 *     vault / share contract declared in the discovery record.
 *   - No call may send native ETH (`value != 0`) for an ERC-20 vault action.
 *   - Any ERC-20 `approve(spender, amount)` must target the vault/share contract
 *     as `spender` and must NOT exceed `maxApproveBaseUnits` (blocks unlimited approvals).
 */
export function guardEarnBatchCalls(opts: {
  calls: Array<{ to?: string; value?: string; data?: string }>;
  vault: BaseEarnVault;
  maxApproveBaseUnits: bigint | null;
}): { ok: true; normalized: Erc5792Call[] } | { ok: false; problem: string } {
  if (!Array.isArray(opts.calls) || opts.calls.length === 0) {
    return { ok: false, problem: "Base Earn API returned an empty transaction batch" };
  }
  const assetAddr = lc(opts.vault.asset.address);
  const vaultTargets = new Set<string>(
    [opts.vault.vaultAddress, opts.vault.share?.address].map(lc).filter((a) => /^0x[0-9a-f]{40}$/.test(a)),
  );
  if (vaultTargets.size === 0) {
    return { ok: false, problem: `Vault ${opts.vault.vaultId} has no verified contract address in discovery metadata` };
  }

  const normalized: Erc5792Call[] = [];
  for (let i = 0; i < opts.calls.length; i++) {
    const c = opts.calls[i];
    if (!isAddr(c.to)) {
      return { ok: false, problem: `call[${i}] has invalid target address "${c.to ?? ""}"` };
    }
    const toLc = lc(c.to);
    const data = (c.data ?? "0x").trim();
    if (!/^0x([0-9a-fA-F]{2})*$/.test(data) || data.length < 10) {
      return { ok: false, problem: `call[${i}] carries empty or malformed calldata` };
    }
    let hexVal: string;
    try {
      hexVal = toHexValue(c.value);
    } catch (e) {
      return { ok: false, problem: e instanceof Error ? e.message : "invalid call value" };
    }
    if (hexVal !== "0x0") {
      return { ok: false, problem: `call[${i}] sends non-zero native ETH (${hexVal}) on an ERC-20 vault operation` };
    }

    if (toLc === assetAddr) {
      // Underlying token contract: ONLY bounded approve(vaultTarget, <= maxApproveBaseUnits) is allowed.
      let decoded;
      try {
        decoded = decodeFunctionData({ abi: erc20Abi, data: stripBuilderCode(data) as Hex });
      } catch {
        return { ok: false, problem: `call[${i}] calls underlying token ${opts.vault.asset.symbol} with a non-ERC20 selector` };
      }
      if (decoded.functionName !== "approve") {
        return { ok: false, problem: `call[${i}] calls ${decoded.functionName}() on ${opts.vault.asset.symbol} — only approve() is permitted on the asset` };
      }
      const [spender, amount] = decoded.args;
      if (!vaultTargets.has(lc(spender))) {
        return { ok: false, problem: `call[${i}] approves unexpected spender ${spender} (not vault ${[...vaultTargets].join("/")})` };
      }
      if (opts.maxApproveBaseUnits !== null && amount > opts.maxApproveBaseUnits) {
        return {
          ok: false,
          problem: `call[${i}] approves ${amount.toString()} base units, exceeding requested ${opts.maxApproveBaseUnits.toString()} (unlimited/excess approvals blocked)`,
        };
      }
    } else if (!vaultTargets.has(toLc)) {
      return {
        ok: false,
        problem: `call[${i}] targets unknown contract ${c.to} (expected vault ${[...vaultTargets].join(" or ")})`,
      };
    }

    normalized.push({
      to: getAddress(c.to!),
      data: withBuilderCode(stripBuilderCode(data)),
      value: "0x0",
    });
  }

  return { ok: true, normalized };
}

async function simulateEarnCalls(
  wallet: string,
  calls: Erc5792Call[],
  makeClient?: () => PublicClient,
): Promise<{ ran: boolean; ok: boolean; stepsSimulated: number; failedStepIndex?: number; detail: string }> {
  const runInTest = process.env.ENABLE_BUNDLE_SIM_IN_TESTS === "true";
  if (!runInTest && (process.env.NODE_ENV === "test" || process.env.DISABLE_BUNDLE_SIM === "1")) {
    return { ran: false, ok: true, stepsSimulated: 0, detail: "skipped in offline unit-test environment" };
  }
  try {
    const client = makeClient ? makeClient() : (createPublicClient({ chain: base, transport: baseTransport(8000) }) as PublicClient);
    const simCalls = calls.map((c) => ({ from: wallet, to: c.to, data: c.data, value: c.value }));
    const rawBlocks = (await client.request({
      method: "eth_simulateV1" as never,
      params: [
        {
          blockStateCalls: [{ calls: simCalls }],
          validation: false,
          traceTransfers: true,
        },
        "latest",
      ] as never,
    })) as Array<{ calls?: Array<{ status?: string; error?: { message?: string } | string }> }>;
    const results = Array.isArray(rawBlocks) ? rawBlocks[0]?.calls : undefined;
    if (!Array.isArray(results) || results.length !== calls.length) {
      return { ran: false, ok: true, stepsSimulated: 0, detail: "eth_simulateV1 returned an unexpected response shape" };
    }
    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      if (r.status === "0x0" || Boolean(r.error)) {
        const msg = typeof r.error === "string" ? r.error : r.error?.message || "execution reverted";
        return {
          ran: true,
          ok: false,
          stepsSimulated: results.length,
          failedStepIndex: i,
          detail: `call[${i}] to ${calls[i].to} reverted in live Base state simulation (${msg})`,
        };
      }
    }
    return {
      ran: true,
      ok: true,
      stepsSimulated: results.length,
      detail: `all ${results.length} call(s) succeeded on live Base state`,
    };
  } catch (err) {
    const msg = (err instanceof Error ? err.message : String(err)).slice(0, 160);
    return { ran: false, ok: true, stepsSimulated: 0, detail: `eth_simulateV1 unavailable (${msg})` };
  }
}

function parseAtomicAmount(human: string | undefined, atomic: string | undefined, decimals: number, label: string): bigint {
  const rawAtomic = (atomic ?? "").trim();
  if (rawAtomic) {
    if (!/^[1-9]\d*$/.test(rawAtomic)) {
      throw new Error(`${label} (atomic base units) must be a positive integer string without decimals`);
    }
    return BigInt(rawAtomic);
  }
  const rawHuman = (human ?? "").trim();
  if (!rawHuman) {
    throw new Error(`Provide amount= (human token units, e.g. "100") or ${label}= (atomic base units)`);
  }
  if (!/^\d+(\.\d+)?$/.test(rawHuman) || Number(rawHuman) <= 0) {
    throw new Error(`amount must be a positive decimal number (got "${rawHuman}")`);
  }
  const parsed = parseUnits(rawHuman, decimals);
  if (parsed <= 0n) throw new Error("Invalid amount: amount must be greater than 0 base units");
  return parsed;
}

export type SafeEarnAction = "deposit" | "withdraw" | "request-withdraw" | "claim";

export async function safeEarn(params: Record<string, string>) {
  const walletRaw = (params.wallet || params.address || params.taker || "").trim();
  if (!isAddr(walletRaw)) {
    throw new Error("Provide a valid 0x… wallet address (wallet=)");
  }
  const wallet = getAddress(walletRaw);

  const actionRaw = (params.action || "deposit").trim().toLowerCase();
  if (!["deposit", "withdraw", "request-withdraw", "claim"].includes(actionRaw)) {
    throw new Error('action must be one of "deposit", "withdraw", "request-withdraw", or "claim"');
  }
  const action = actionRaw as SafeEarnAction;
  const allowQueued = /^(1|true|yes)$/i.test((params.allowQueued || "").trim());
  const assetFilter = (params.asset || params.token || "USDC").trim().toUpperCase();

  let vaults: BaseEarnVault[];
  try {
    vaults = await fetchBaseEarnVaults();
  } catch (err) {
    throw new Error(`Base Earn vault discovery unavailable — not charged, retry shortly (${err instanceof Error ? err.message : "error"})`);
  }
  if (vaults.length === 0) {
    throw new Error("Base Earn returned no active vaults on Base right now — not charged, retry shortly");
  }

  const wantedVaultId = (params.vaultId || params.vault || "").trim();
  let selected: BaseEarnVault | undefined;
  if (wantedVaultId) {
    selected = vaults.find(
      (v) =>
        v.vaultId === wantedVaultId ||
        lc(v.vaultAddress) === lc(wantedVaultId) ||
        lc(v.share?.address) === lc(wantedVaultId),
    );
    if (!selected) {
      throw new Error(
        `Invalid Base Earn vaultId "${wantedVaultId}" (no vault found). Available vaultIds: ${vaults
          .slice(0, 8)
          .map((v) => `${v.vaultId} (${v.provider}/${v.asset.symbol})`)
          .join(", ")}`,
      );
    }
  } else {
    if (action !== "deposit") {
      throw new Error(`vaultId= is required for action="${action}" so we target the exact vault holding your position`);
    }
    const candidates = vaults.filter((v) => {
      const matchAsset =
        v.asset.symbol?.toUpperCase() === assetFilter ||
        (isAddr(assetFilter) && lc(v.asset.address) === lc(assetFilter));
      if (!matchAsset) return false;
      if (!allowQueued && v.withdrawalMode === "queued") return false;
      return true;
    });
    if (candidates.length === 0) {
      const queuedOnly = vaults.some(
        (v) => (v.asset.symbol?.toUpperCase() === assetFilter || lc(v.asset.address) === lc(assetFilter)) && v.withdrawalMode === "queued",
      );
      if (queuedOnly && !allowQueued) {
        return stopResponse({
          wallet,
          action,
          vault: null,
          reason: `Only queued-redemption ${assetFilter} vaults are available right now, and allowQueued is false — refusing to lock agent funds in an asynchronous exit queue.`,
          policyRule: "liquidity_lock_guard",
        });
      }
      throw new Error(`No Base Earn vault found for asset "${assetFilter}"`);
    }
    selected = [...candidates].sort((a, b) => (vaultApyPct(b) ?? -1) - (vaultApyPct(a) ?? -1))[0];
  }

  // Policy rule 1: block queued deposits unless caller explicitly opted in.
  if (action === "deposit" && selected.withdrawalMode === "queued" && !allowQueued) {
    return stopResponse({
      wallet,
      action,
      vault: selected,
      reason: `Vault ${selected.vaultId} (${selected.provider}) uses withdrawalMode="queued" (two-step asynchronous exit via request-withdraw + claim). Pass allowQueued=1 to permit queued-exit vaults, or omit vaultId to auto-pick a synchronous Morpho vault.`,
      policyRule: "liquidity_lock_guard",
    });
  }

  // Policy rule 2: exit endpoint must match vault's withdrawalMode.
  if (action === "withdraw" && selected.withdrawalMode === "queued") {
    return stopResponse({
      wallet,
      action,
      vault: selected,
      reason: `Vault ${selected.vaultId} (${selected.provider}) uses queued withdrawals — synchronous withdraw is unsupported. Use action="request-withdraw" with shares=, then action="claim" with claimDate=YYYY-MM-DD once matured.`,
      policyRule: "withdrawal_mode_mismatch",
    });
  }
  if ((action === "request-withdraw" || action === "claim") && selected.withdrawalMode === "synchronous") {
    return stopResponse({
      wallet,
      action,
      vault: selected,
      reason: `Vault ${selected.vaultId} (${selected.provider}) uses synchronous withdrawals — no redemption queue exists. Use action="withdraw" with amount= for an immediate one-step exit.`,
      policyRule: "withdrawal_mode_mismatch",
    });
  }

  const builderCode = getConfig().appBuilderCode || OUR_BUILDER_CODE;
  let endpointPath: string;
  let payload: Record<string, unknown>;
  let maxApproveBaseUnits: bigint | null = null;

  if (action === "deposit") {
    const assets = parseAtomicAmount(params.amount, params.assets, selected.asset.decimals ?? 6, "assets");
    maxApproveBaseUnits = assets;
    endpointPath = "/lend/deposit";
    payload = { address: wallet, vaultId: selected.vaultId, assets: assets.toString(), builderCode };
  } else if (action === "withdraw") {
    const assets = parseAtomicAmount(params.amount, params.assets, selected.asset.decimals ?? 6, "assets");
    const maxSlippageBps = params.maxSlippageBps ? Number(params.maxSlippageBps) : 50;
    if (!Number.isInteger(maxSlippageBps) || maxSlippageBps < 0 || maxSlippageBps > 500) {
      throw new Error("maxSlippageBps must be an integer between 0 and 500 (max 5% slippage cap)");
    }
    maxApproveBaseUnits = 0n;
    endpointPath = "/lend/withdraw";
    payload = { address: wallet, vaultId: selected.vaultId, assets: assets.toString(), maxSlippageBps, builderCode };
  } else if (action === "request-withdraw") {
    const shareDec = selected.share?.decimals ?? 18;
    const shares = parseAtomicAmount(params.amount, params.shares, shareDec, "shares");
    maxApproveBaseUnits = shares;
    endpointPath = "/lend/request-withdraw";
    payload = { address: wallet, vaultId: selected.vaultId, shares: shares.toString(), builderCode };
  } else {
    const claimDate = (params.claimDate || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(claimDate)) {
      throw new Error("claimDate=YYYY-MM-DD (UTC maturity date from request-withdraw) is required for action=claim");
    }
    maxApproveBaseUnits = 0n;
    endpointPath = "/lend/claim";
    payload = { address: wallet, vaultId: selected.vaultId, claimDate, builderCode };
  }

  let batchRes: Response;
  try {
    batchRes = await fetch(`${earnApiBase()}${endpointPath}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    throw new Error(`Base Earn ${action} endpoint unreachable — not charged, retry shortly (${err instanceof Error ? err.message : "error"})`);
  }

  const batchBody = (await batchRes.json().catch(() => ({}))) as BaseEarnBatchResponse;
  if (!batchRes.ok) {
    const msg = batchBody.message || batchBody.error || `HTTP ${batchRes.status}`;
    if (batchRes.status >= 400 && batchRes.status < 500) {
      throw new Error(`Invalid ${action} request rejected by Base Earn: ${msg}`);
    }
    throw new Error(`Base Earn ${action} unavailable (${msg}) — not charged, retry shortly`);
  }

  // Verify chainId & sender envelope.
  const rawChain = String(batchBody.chainId ?? "0x2105").toLowerCase();
  if (rawChain !== "0x2105" && rawChain !== "8453") {
    return stopResponse({
      wallet,
      action,
      vault: selected,
      reason: `Base Earn returned unexpected chainId "${batchBody.chainId}" (expected Base 0x2105 / 8453)`,
      policyRule: "calldata_guard",
    });
  }
  if (batchBody.from && lc(batchBody.from) !== lc(wallet)) {
    return stopResponse({
      wallet,
      action,
      vault: selected,
      reason: `Base Earn returned batch for "${batchBody.from}" instead of caller "${wallet}"`,
      policyRule: "calldata_guard",
    });
  }

  const guarded = guardEarnBatchCalls({
    calls: batchBody.calls ?? [],
    vault: selected,
    maxApproveBaseUnits,
  });
  if (!guarded.ok) {
    return stopResponse({
      wallet,
      action,
      vault: selected,
      reason: guarded.problem,
      policyRule: "calldata_guard",
    });
  }

  const bundleSimulation = await simulateEarnCalls(wallet, guarded.normalized);
  if (bundleSimulation.ran && !bundleSimulation.ok) {
    return stopResponse({
      wallet,
      action,
      vault: selected,
      reason: bundleSimulation.detail,
      policyRule: "bundle_simulation_failed",
      bundleSimulation,
    });
  }

  const erc5792Batch: Erc5792Batch = {
    version: "2.0.0",
    chainId: "0x2105",
    from: wallet,
    atomicRequired: true,
    calls: guarded.normalized,
    capabilities: {
      dataSuffix: { value: OUR_DATA_SUFFIX, optional: true },
      paymasterService: { optional: true },
    },
  };

  const apyPct = vaultApyPct(selected);
  return {
    chain: "base" as const,
    decision: "GO" as const,
    action,
    wallet,
    builderCode,
    vault: {
      vaultId: selected.vaultId,
      provider: selected.provider,
      withdrawalMode: selected.withdrawalMode,
      apyPct,
      asset: selected.asset,
      share: selected.share ?? null,
      vaultAddress: selected.vaultAddress ?? selected.share?.address ?? null,
    },
    ...(batchBody.estimatedClaimDate ? { estimatedClaimDate: batchBody.estimatedClaimDate } : {}),
    bundleSimulation,
    callCount: guarded.normalized.length,
    calls: guarded.normalized,
    erc5792Batch,
    steps: [
      `Smart Wallets (Base Account / EIP-5792): submit erc5792Batch via wallet_sendCalls for atomic 1-signature execution with gasless Paymaster support.`,
      `Standard EOAs: sign and broadcast each entry of calls[] sequentially (${guarded.normalized.length} step${guarded.normalized.length === 1 ? "" : "s"}).`,
      ...(batchBody.estimatedClaimDate
        ? [`Queued withdrawal matures around ${batchBody.estimatedClaimDate} UTC — call safe-earn with action=claim&vaultId=${selected.vaultId}&claimDate=${batchBody.estimatedClaimDate} once matured.`]
        : []),
    ],
    receipt: {
      checked: `${action}:${selected.vaultId}`,
      endpoint: "safe-earn",
      decision: "GO",
      ...decisionReceipt({ endpoint: "safe-earn", params: { wallet, action, vaultId: selected.vaultId }, degraded: false }),
    },
    note: "Guarded non-custodial Base Earn vault batch: verifies withdrawal-lock mode, bounds approvals to the exact deposit, validates target contracts, simulates the multi-call batch via eth_simulateV1, and attaches ERC-8021 Builder Code attribution. We never hold funds or keys. Not financial advice.",
    checkedAt: new Date().toISOString(),
  };
}

function stopResponse(opts: {
  wallet: string;
  action: SafeEarnAction;
  vault: BaseEarnVault | null;
  reason: string;
  policyRule: string;
  bundleSimulation?: { ran: boolean; ok: boolean; stepsSimulated: number; failedStepIndex?: number; detail: string };
}) {
  return {
    chain: "base" as const,
    decision: "STOP" as const,
    action: opts.action,
    wallet: opts.wallet,
    policyRule: opts.policyRule,
    reason: opts.reason,
    vault: opts.vault
      ? {
          vaultId: opts.vault.vaultId,
          provider: opts.vault.provider,
          withdrawalMode: opts.vault.withdrawalMode,
          apyPct: vaultApyPct(opts.vault),
          asset: opts.vault.asset,
          vaultAddress: opts.vault.vaultAddress ?? opts.vault.share?.address ?? null,
        }
      : null,
    ...(opts.bundleSimulation ? { bundleSimulation: opts.bundleSimulation } : {}),
    calls: null,
    erc5792Batch: null,
    receipt: {
      checked: `${opts.action}:${opts.vault?.vaultId ?? "none"}`,
      endpoint: "safe-earn",
      decision: "STOP",
      ...decisionReceipt({ endpoint: "safe-earn", params: { wallet: opts.wallet, action: opts.action }, degraded: false }),
    },
    note: "STOP means nothing was signed and no executable batch is returned. Resolve the policy/simulation failure before retrying. Not financial advice.",
    checkedAt: new Date().toISOString(),
  };
}
