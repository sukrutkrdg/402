/**
 * Base Earn API — guarded non-custodial vault deposits and withdrawals on Base
 * (`https://api.base.org/earn/v1`), with the pre-sign discipline of `safe-swap`.
 *
 * The API returns ready-made calls. Every one is decoded and must be exactly what was
 * asked, or the answer is STOP with nothing to sign:
 *   - deposit: approve(vault, exact amount), then deposit(exact amount, your wallet);
 *   - withdraw: approve(Morpho adapter, bounded shares), then one Bundler3 call that
 *     withdraws the exact amount from this vault to your wallet. The share bound comes
 *     from the vault's own price, read on chain, plus maxSlippageBps.
 *
 * Queued-exit vaults (Upshift) are refused: the API shows their calls only to a wallet
 * that already holds the balance, so we have never been able to check them.
 */

import "server-only";
import { createPublicClient, decodeFunctionData, erc20Abi, getAddress, parseAbi, parseUnits, type Hex, type PublicClient } from "viem";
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
  redemptionLagSeconds?: number | string;
  depositsPaused?: boolean;
  withdrawalsPaused?: boolean;
  metrics?: {
    tvlUsd?: string;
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
  error?: string;
  errorMessage?: string;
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

/** Fetch every enabled vault on Base (`GET /earn/v1/lend/vaults?network=base`), all pages. */
export async function fetchBaseEarnVaults(): Promise<BaseEarnVault[]> {
  const vaults: unknown[] = [];
  let token = "";
  for (let page = 0; page < 10; page++) {
    const res = await fetch(`${earnApiBase()}/lend/vaults?network=base${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`Base Earn vaults API responded ${res.status}`);
    const body = (await res.json()) as { vaults?: unknown; nextPageToken?: string };
    if (!Array.isArray(body.vaults)) break;
    vaults.push(...body.vaults);
    if (!body.nextPageToken || body.nextPageToken === token) break;
    token = body.nextPageToken;
  }
  return vaults.filter((v): v is BaseEarnVault =>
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

/** Morpho's Bundler3 and its general adapter on Base (adapter.BUNDLER3() read on chain 2026-12-29). */
export const MORPHO_BUNDLER3 = "0x6BFd8137e702540E7A42B74178A4a49Ba43920C4";
export const MORPHO_ADAPTER = "0xb98c948CFA24072e58935BC004a8A7b376AE746A";

const DEPOSIT_ABI = parseAbi(["function deposit(uint256 assets, address receiver)"]);
const BUNDLER_ABI = parseAbi([
  "struct Call { address to; bytes data; uint256 value; bool skipRevert; bytes32 callbackHash; }",
  "function multicall(Call[] bundle) payable",
]);
const ADAPTER_ABI = parseAbi(["function erc4626Withdraw(address vault, uint256 assets, uint256 minSharePriceE27, address receiver, address owner)"]);
const VAULT_ABI = parseAbi(["function previewWithdraw(uint256 assets) view returns (uint256)", "function asset() view returns (address)"]);

/** The most shares a withdrawal may burn: the vault's own price plus the slippage, rounded up. */
export function maxSharesFor(previewShares: bigint, maxSlippageBps: number): bigint {
  // The API divides by (1 - slippage). One extra bp covers interest between its read and ours.
  return (previewShares * 10_000n * 10_001n) / (BigInt(10_000 - maxSlippageBps) * 10_000n) + 1n;
}

/**
 * Decode every call Base Earn returned. The batch must be an optional bounded approval
 * followed by exactly one action, for this wallet, this vault and this amount, with no
 * ETH. Anything else is a problem, and nothing is returned to sign.
 */
export function guardEarnBatchCalls(opts: {
  calls: Array<{ to?: string; value?: string; data?: string }>;
  vault: BaseEarnVault;
  wallet: string;
  action: "deposit" | "withdraw";
  assets: bigint;
  /** Withdraw only: the most shares the adapter may be approved for. */
  maxShares?: bigint;
}): { ok: true; normalized: Erc5792Call[] } | { ok: false; problem: string } {
  const bad = (problem: string) => ({ ok: false as const, problem });
  if (!Array.isArray(opts.calls) || opts.calls.length === 0) return bad("Base Earn API returned an empty transaction batch");
  const vaultAddr = lc(opts.vault.vaultAddress ?? opts.vault.share?.address);
  if (!isAddr(vaultAddr)) return bad(`Vault ${opts.vault.vaultId} has no contract address in its metadata`);
  const deposit = opts.action === "deposit";
  const approve = deposit
    ? { token: lc(opts.vault.asset.address), spender: vaultAddr, max: opts.assets }
    : { token: vaultAddr, spender: lc(MORPHO_ADAPTER), max: opts.maxShares ?? 0n };
  const target = deposit ? vaultAddr : lc(MORPHO_BUNDLER3);
  const wallet = lc(opts.wallet);

  const normalized: Erc5792Call[] = [];
  for (let i = 0; i < opts.calls.length; i++) {
    const c = opts.calls[i];
    const last = i === opts.calls.length - 1;
    if (!isAddr(c.to)) return bad(`call[${i}] has invalid target address "${c.to ?? ""}"`);
    const raw = (c.data ?? "0x").trim();
    if (!/^0x([0-9a-fA-F]{2})*$/.test(raw) || raw.length < 10) return bad(`call[${i}] carries empty or malformed calldata`);
    let value: string;
    try {
      value = toHexValue(c.value);
    } catch (e) {
      return bad((e as Error).message);
    }
    if (value !== "0x0") return bad(`call[${i}] sends non-zero native ETH (${value}) on an ERC-20 vault operation`);
    const data = stripBuilderCode(raw) as Hex;

    if (!last) {
      if (lc(c.to) !== approve.token) return bad(`call[${i}] targets unknown contract ${c.to} (expected an approval on ${approve.token})`);
      let spender: string, amount: bigint;
      try {
        const d = decodeFunctionData({ abi: erc20Abi, data });
        if (d.functionName !== "approve") return bad(`call[${i}] calls ${d.functionName}() — only approve() is permitted here`);
        [spender, amount] = d.args;
      } catch {
        return bad(`call[${i}] on ${c.to} is not an ERC-20 approve()`);
      }
      if (lc(spender) !== approve.spender) return bad(`call[${i}] approves unexpected spender ${spender}`);
      if (amount > approve.max) return bad(`call[${i}] approves ${amount} base units, exceeding requested ${approve.max} (unlimited/excess approvals blocked)`);
    } else {
      if (lc(c.to) !== target) return bad(`call[${i}] targets unknown contract ${c.to} (expected ${target})`);
      try {
        if (deposit) {
          const [assets, receiver] = decodeFunctionData({ abi: DEPOSIT_ABI, data }).args;
          if (assets !== opts.assets) return bad(`the deposit is for ${assets} base units, not the ${opts.assets} requested`);
          if (lc(receiver) !== wallet) return bad(`the vault shares would go to ${receiver}, not your wallet`);
        } else {
          const [bundle] = decodeFunctionData({ abi: BUNDLER_ABI, data }).args;
          const inner = bundle[0];
          if (bundle.length !== 1 || lc(inner.to) !== lc(MORPHO_ADAPTER)) return bad("the withdrawal bundle does something other than one withdrawal");
          if (inner.value !== 0n || inner.skipRevert || BigInt(inner.callbackHash) !== 0n) return bad("the withdrawal bundle carries ETH, a skipped failure or a callback");
          const [vault, assets, minPriceE27, receiver, owner] = decodeFunctionData({ abi: ADAPTER_ABI, data: inner.data }).args;
          if (lc(vault) !== vaultAddr) return bad(`the withdrawal is from vault ${vault}, not ${vaultAddr}`);
          if (assets !== opts.assets) return bad(`the withdrawal is for ${assets} base units, not the ${opts.assets} requested`);
          // An older, larger allowance could let it burn more than we approve, so the price floor is checked too.
          if (minPriceE27 === 0n || (assets * 10n ** 27n) / minPriceE27 > approve.max) return bad("the withdrawal accepts a worse share price than your maxSlippageBps");
          if (lc(receiver) !== wallet || lc(owner) !== wallet) return bad(`the withdrawal would pay ${receiver} from ${owner}, not your wallet`);
        }
      } catch {
        return bad(`call[${i}] is not a ${opts.action} we can decode`);
      }
    }
    normalized.push({ to: getAddress(c.to!), data: withBuilderCode(data), value: "0x0" });
  }
  return { ok: true, normalized };
}

/** What the vault itself says: its asset, and the shares this withdrawal costs. Throws when unreadable. */
async function readVault(vault: string, assets: bigint): Promise<{ asset: string; shares: bigint }> {
  const client = createPublicClient({ chain: base, transport: baseTransport(8000) });
  const address = getAddress(vault);
  try {
    const [asset, shares] = await Promise.all([
      client.readContract({ address, abi: VAULT_ABI, functionName: "asset" }),
      client.readContract({ address, abi: VAULT_ABI, functionName: "previewWithdraw", args: [assets] }),
    ]);
    return { asset, shares };
  } catch {
    throw new Error("Vault contract read unavailable on Base — not charged, retry shortly");
  }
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

export type SafeEarnAction = "deposit" | "withdraw";

/** A vault smaller than this is never picked for the caller; naming it with vaultId= still works. */
export const MIN_AUTO_TVL_USD = 100_000;

export async function safeEarn(params: Record<string, string>) {
  const walletRaw = (params.wallet || params.address || params.taker || "").trim();
  if (!isAddr(walletRaw)) {
    throw new Error("Provide a valid 0x… wallet address (wallet=)");
  }
  const wallet = getAddress(walletRaw);

  const actionRaw = (params.action || "deposit").trim().toLowerCase();
  if (actionRaw !== "deposit" && actionRaw !== "withdraw") {
    throw new Error('action must be "deposit" or "withdraw"');
  }
  const action: SafeEarnAction = actionRaw;
  const assetFilter = (params.asset || params.token || "USDC").trim();
  const wantsAsset = (v: BaseEarnVault) => (isAddr(assetFilter) ? lc(v.asset.address) === lc(assetFilter) : lc(v.asset.symbol) === lc(assetFilter));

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
    const candidates = vaults.filter(
      (v) => wantsAsset(v) && v.withdrawalMode === "synchronous" && !v.depositsPaused && Number(v.metrics?.tvlUsd ?? 0) >= MIN_AUTO_TVL_USD,
    );
    if (candidates.length === 0) {
      // An error, not a paid STOP: with no vault there is no answer to sell.
      throw new Error(
        vaults.some(wantsAsset)
          ? `Vault unavailable: no ${assetFilter} vault on Base Earn is open for deposits with an immediate exit and at least $${MIN_AUTO_TVL_USD.toLocaleString("en-US")} in it right now — not charged. Pass vaultId= to use a smaller one.`
          : `No Base Earn vault found for asset "${assetFilter}"`,
      );
    }
    selected = [...candidates].sort((a, b) => (vaultApyPct(b) ?? -1) - (vaultApyPct(a) ?? -1))[0];
  }

  if (selected.withdrawalMode !== "synchronous") {
    return stopResponse({
      wallet,
      action,
      vault: selected,
      reason: `Vault ${selected.vaultId} (${selected.provider}) uses withdrawalMode="${selected.withdrawalMode}": leaving takes two steps and a waiting period, and its calls cannot be checked before you hold the balance. Use the Base Earn app for this vault, or omit vaultId to pick one with an immediate exit.`,
      policyRule: "liquidity_lock_guard",
    });
  }
  if (action === "deposit" ? selected.depositsPaused : selected.withdrawalsPaused) {
    return stopResponse({ wallet, action, vault: selected, reason: `Vault ${selected.vaultId} has paused ${action}s.`, policyRule: "vault_paused" });
  }

  const builderCode = getConfig().appBuilderCode || OUR_BUILDER_CODE;
  const assets = parseAtomicAmount(params.amount, params.assets, selected.asset.decimals ?? 6, "assets");
  const maxSlippageBps = params.maxSlippageBps ? Number(params.maxSlippageBps) : 50;
  if (!Number.isInteger(maxSlippageBps) || maxSlippageBps < 0 || maxSlippageBps > 500) {
    throw new Error("maxSlippageBps must be an integer between 0 and 500 (max 5% slippage cap)");
  }
  const vaultAddr = selected.vaultAddress ?? selected.share?.address ?? "";
  if (!isAddr(vaultAddr)) throw new Error(`Vault ${selected.vaultId} has no contract address — not charged`);
  const onchain = await readVault(vaultAddr, assets);
  if (lc(onchain.asset) !== lc(selected.asset.address)) {
    return stopResponse({
      wallet,
      action,
      vault: selected,
      reason: `Vault contract ${vaultAddr} holds ${onchain.asset}, not the ${selected.asset.symbol} listed for it.`,
      policyRule: "calldata_guard",
    });
  }
  const endpointPath = `/lend/${action}`;
  const payload = { address: wallet, vaultId: selected.vaultId, assets: assets.toString(), ...(action === "withdraw" ? { maxSlippageBps } : {}), builderCode };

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
    const msg = batchBody.errorMessage || batchBody.message || batchBody.error || `HTTP ${batchRes.status}`;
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
    wallet,
    action,
    assets,
    maxShares: maxSharesFor(onchain.shares, maxSlippageBps),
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
      tvlUsd: selected.metrics?.tvlUsd ?? null,
      asset: selected.asset,
      share: selected.share ?? null,
      vaultAddress: selected.vaultAddress ?? selected.share?.address ?? null,
    },
    bundleSimulation,
    ...(Number(selected.metrics?.tvlUsd ?? 0) < MIN_AUTO_TVL_USD
      ? { smallVault: `This vault holds only $${selected.metrics?.tvlUsd ?? "?"}. Your deposit may be most of it.` }
      : {}),
    ...(bundleSimulation.ran ? {} : { warning: "The batch was decoded and checked but NOT simulated this call, so it may still revert." }),
    callCount: guarded.normalized.length,
    calls: guarded.normalized,
    erc5792Batch,
    steps: [
      `Smart Wallets (Base Account / EIP-5792): submit erc5792Batch via wallet_sendCalls for atomic 1-signature execution.`,
      `Standard EOAs: sign and broadcast each entry of calls[] sequentially (${guarded.normalized.length} step${guarded.normalized.length === 1 ? "" : "s"}).`,
    ],
    receipt: {
      checked: `${action}:${selected.vaultId}`,
      endpoint: "safe-earn",
      decision: "GO",
      ...decisionReceipt({ endpoint: "safe-earn", params: { wallet, action, vaultId: selected.vaultId }, degraded: false }),
    },
    note: "Guarded non-custodial Base Earn vault batch: every call is decoded and must match your wallet, vault and amount, approvals are bounded, and the batch is simulated via eth_simulateV1 when available. Attaches ERC-8021 Builder Code attribution. We never hold funds or keys. Not financial advice.",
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
          tvlUsd: opts.vault.metrics?.tvlUsd ?? null,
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
