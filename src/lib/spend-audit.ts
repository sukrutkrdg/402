/**
 * Spend Permission Auditor — the agent-era wallet safety check for Base Account.
 *
 * Base Account "Spend Permissions" (SpendPermissionManager 0xf852…67Ad) are the
 * primitive that lets a user grant an app/agent scoped, recurring spend authority
 * (token + allowance + period). It's how autonomous agents actually move money on
 * Base — and, like ERC-20 approvals, an over-broad grant is a drain vector.
 *
 * This reads a wallet's SpendPermissionApproved / SpendPermissionRevoked history
 * (CDP-indexed onchain events), reconstructs the CURRENTLY-active permissions,
 * flags the risky ones (unlimited allowance, no expiry, rapid re-spend period),
 * and builds ready-to-sign `SpendPermissionManager.revoke(spendPermission)`
 * calldata (with ERC-8021 Builder Code attribution) plus an atomic EIP-5792
 * `wallet_sendCalls` batch (`revokeRiskyBatch`) so a Base Account / agent can
 * kill the risky permissions in one signature. A revoke is offered only when the
 * rebuilt permission hashes to the one in the event; the rest are listed as omitted.
 */

import "server-only";
import { encodeFunctionData, getAddress, hashTypedData, type Address, type Hex } from "viem";
import { cdpSql } from "./covalent";
import { withBuilderCode } from "./builder-attribution";
import { OUR_DATA_SUFFIX } from "./builder-suffix";
import type { Erc5792Batch, Erc5792Call } from "./evm-bundle-sim";

const MANAGER = "0xf85210b21cc50302f477ba56686d2019dc9b67ad";
export const SPEND_PERMISSION_MANAGER = "0xf85210B21cC50302F477BA56686d2019dC9b67Ad" as const;
const UINT160_MAX = (1n << 160n) - 1n;
const UINT48_MAX = (1n << 48n) - 1n;
const UINT256_MAX = (1n << 256n) - 1n;
// An allowance within a factor of the type ceiling is effectively unlimited.
const NEAR_UNLIMITED = UINT160_MAX - (UINT160_MAX >> 8n);

export const SPEND_PERMISSION_REVOKE_ABI = [
  {
    type: "function",
    name: "revoke",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "spendPermission",
        type: "tuple",
        components: [
          { name: "account", type: "address" },
          { name: "spender", type: "address" },
          { name: "token", type: "address" },
          { name: "allowance", type: "uint160" },
          { name: "period", type: "uint48" },
          { name: "start", type: "uint48" },
          { name: "end", type: "uint48" },
          { name: "salt", type: "uint256" },
          { name: "extraData", type: "bytes" },
        ],
      },
    ],
    outputs: [],
  },
] as const;

type SpendPermissionStruct = {
  account: Address; spender: Address; token: Address; allowance: bigint; period: number; start: number; end: number; salt: bigint; extraData: Hex;
};
/** The id SpendPermissionManager.getHash gives this permission. */
export function spendPermissionHash(message: SpendPermissionStruct): Hex {
  return hashTypedData({
    domain: { name: "Spend Permission Manager", version: "1", chainId: 8453, verifyingContract: SPEND_PERMISSION_MANAGER },
    types: { SpendPermission: SPEND_PERMISSION_REVOKE_ABI[0].inputs[0].components },
    primaryType: "SpendPermission",
    message,
  });
}

interface EvtRow {
  event_signature?: string | null;
  parameters?: unknown;
  block_timestamp?: string | null;
  transaction_hash?: string | null;
}

export interface ParsedSpendPermission {
  hash: string;
  account: string;
  spender: string;
  token: string;
  allowance: string;
  period: string;
  start: string;
  end: string;
  salt: string | null;
  extraData: Hex | null;
}

const isAddr = (a: string) => /^0x[0-9a-fA-F]{40}$/.test(a);
const lc = (v: unknown) => String(v ?? "").toLowerCase();

function parseUintField(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) return s;
  if (/^0x[0-9a-fA-F]+$/.test(s)) {
    try {
      return BigInt(s).toString();
    } catch {
      return null;
    }
  }
  return null;
}

function normalizeExtraData(raw: unknown): Hex | null {
  if (raw === undefined || raw === null) return "0x";
  const s = String(raw).trim();
  if (s === "" || s === "0x" || s === "0X" || s === "[]" || s === "''" || s === '""') return "0x";
  if (/^0x([0-9a-fA-F]{2})*$/.test(s)) return s.toLowerCase() as Hex;
  if (/^([0-9a-fA-F]{2})+$/.test(s)) return `0x${s.toLowerCase()}` as Hex;
  return null;
}

/**
 * The event carries `(bytes32 hash, SpendPermission spendPermission)`. CDP SQL may
 * flatten the struct differently across indexer versions: nested object, flat
 * fields, or (current indexer) a single tuple STRING of the form
 * "{0xAccount 0xSpender 0xToken allowance period start end salt [extraData]}"
 * in struct order. Pull each field — including `salt` and `extraData` — so we
 * can reconstruct the exact struct `SpendPermissionManager.revoke` hashes onchain.
 */
export function readPerm(parameters: unknown): ParsedSpendPermission | null {
  const p = (parameters ?? {}) as Record<string, unknown>;
  const hash = String(p.hash ?? p.permissionHash ?? "");
  const raw = p.spendPermission ?? p.spend_permission ?? p;
  if (typeof raw === "string") {
    // Tuple-string form; struct order: account spender token allowance period start end salt extraData
    const parts = raw.replace(/^\{|\}$/g, "").trim().split(/\s+/);
    const [account, spender, token, allowance, period, start, end, saltRaw, extraRaw] = parts;
    if (!isAddr(lc(account ?? "")) || !isAddr(lc(spender ?? "")) || !isAddr(lc(token ?? ""))) return null;
    const salt = parts.length >= 8 ? parseUintField(saltRaw) : null;
    const extraData = parts.length >= 8 ? normalizeExtraData(extraRaw) : null;
    return {
      hash,
      account: lc(account),
      spender: lc(spender),
      token: lc(token),
      allowance: allowance ?? "0",
      period: period ?? "0",
      start: start ?? "0",
      end: end ?? "0",
      salt,
      extraData,
    };
  }
  const sp = raw as Record<string, unknown>;
  const account = lc(sp.account);
  const spender = lc(sp.spender);
  const token = lc(sp.token);
  if (!isAddr(account) || !isAddr(spender) || !isAddr(token)) return null;
  const hasSalt = sp.salt !== undefined && sp.salt !== null && String(sp.salt).trim() !== "";
  const salt = hasSalt ? parseUintField(sp.salt) : null;
  const extraData = hasSalt ? normalizeExtraData(sp.extraData ?? sp.extra_data) : null;
  return {
    hash,
    account,
    spender,
    token,
    allowance: String(sp.allowance ?? "0"),
    period: String(sp.period ?? "0"),
    start: String(sp.start ?? "0"),
    end: String(sp.end ?? "0"),
    salt,
    extraData,
  };
}

/**
 * Build deterministic `SpendPermissionManager.revoke(spendPermission)` calldata
 * with ERC-8021 Builder Code attribution. Returns null unless the struct we rebuilt
 * hashes to the permission hash in the event: a wrong or guessed field would revoke
 * nothing while looking like it did. The hash is the contract's own getHash (EIP-712),
 * compared against SpendPermissionManager on Base 2026-12-29.
 */
export function buildSpendPermissionRevokeCall(
  perm: ParsedSpendPermission,
): { to: Address; data: Hex; value: "0x0"; chainId: 8453 } | null {
  if (perm.salt === null || perm.extraData === null) return null;
  try {
    const allowance = BigInt(perm.allowance);
    const period = BigInt(perm.period);
    const start = BigInt(perm.start);
    const end = BigInt(perm.end);
    const salt = BigInt(perm.salt);
    if (allowance < 0n || allowance > UINT160_MAX) return null;
    if (period < 0n || period > UINT48_MAX) return null;
    if (start < 0n || start > UINT48_MAX) return null;
    if (end < 0n || end > UINT48_MAX) return null;
    if (salt < 0n || salt > UINT256_MAX) return null;

    const spendPermission = {
      account: getAddress(perm.account),
      spender: getAddress(perm.spender),
      token: getAddress(perm.token),
      allowance,
      period: Number(period),
      start: Number(start),
      end: Number(end),
      salt,
      extraData: perm.extraData,
    };
    if (spendPermissionHash(spendPermission) !== perm.hash.toLowerCase()) return null;
    const encoded = encodeFunctionData({ abi: SPEND_PERMISSION_REVOKE_ABI, functionName: "revoke", args: [spendPermission] });
    return {
      to: SPEND_PERMISSION_MANAGER,
      data: withBuilderCode(encoded) as Hex,
      value: "0x0",
      chainId: 8453,
    };
  } catch {
    return null;
  }
}

const NATIVE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"; // ERC-7528 native sentinel

export async function spendAudit(params: Record<string, string>) {
  const wallet = (params.wallet || params.address || params.account || "").trim();
  if (!isAddr(wallet)) throw new Error("Provide a wallet address (wallet=)");
  const w = wallet.toLowerCase();
  const checksumWallet = getAddress(wallet);

  // Filter to THIS wallet's events IN SQL. The account lives inside the
  // (non-indexed) SpendPermission tuple string, so match the address
  // case-insensitively within it — the manager is a network-wide singleton and
  // an unfiltered scan (LIMIT 5000, ASC) would drop this wallet's recent grants
  // once the contract passes 5000 events/year, silently reporting "none".
  // `w` is validated `0x`+40-hex, so the interpolation is injection-safe.
  const needle = w.slice(2);
  const rows = await cdpSql<EvtRow>(
    `SELECT event_signature, parameters, block_timestamp, transaction_hash
     FROM base.events
     WHERE address = '${MANAGER}'
       AND (event_signature LIKE 'SpendPermissionApproved%' OR event_signature LIKE 'SpendPermissionRevoked%')
       AND positionCaseInsensitive(toString(parameters['spendPermission']), '${needle}') > 0
       AND block_timestamp > now() - INTERVAL 365 DAY
     ORDER BY block_timestamp ASC
     LIMIT 5000`,
  );
  if (rows === null) throw new Error("Spend permission data unavailable (data provider) — try again shortly");
  // A single account hitting 5000 events in a year is implausible; if it happens
  // the replay is incomplete, so fail loud rather than under-report active grants.
  if (rows.length >= 5000) throw new Error("Too many spend-permission events to reconstruct reliably — narrow the window");

  // Replay approvals/revocations for THIS account; a later revoke of the same
  // permission hash cancels an earlier approval.
  const active = new Map<string, { perm: ParsedSpendPermission; at: string | null; tx: string | null }>();
  for (const r of rows) {
    const perm = readPerm(r.parameters);
    if (!perm || perm.account !== w) continue;
    const revoked = /Revoked/i.test(r.event_signature ?? "");
    const key = perm.hash || `${perm.spender}:${perm.token}:${perm.period}:${perm.start}:${perm.salt ?? ""}`;
    if (revoked) active.delete(key);
    else active.set(key, { perm, at: r.block_timestamp ?? null, tx: r.transaction_hash ?? null });
  }

  const now = Math.floor(Date.now() / 1000);
  const permissions = [...active.values()].map(({ perm, at }) => {
    const allowance = BigInt(perm.allowance || "0");
    const end = Number(perm.end || "0");
    const period = Number(perm.period || "0");
    const unlimited = allowance >= NEAR_UNLIMITED;
    // 0 and uint48-max both appear in the wild as "never expires"; >5y ≈ perpetual too.
    const noExpiry = end === 0 || end > now + 60 * 60 * 24 * 365 * 5;
    const expired = !noExpiry && end < now;
    // A SHORT period is the drain vector: the spender can re-pull the full
    // allowance every period (period=1s + $5 allowance = $432k/day authority).
    const shortPeriod = period > 0 && period <= 3600 && allowance > 0n && !expired;
    const flags: string[] = [];
    if (unlimited) flags.push("UNLIMITED allowance per period");
    if (noExpiry) flags.push("no/near-infinite expiry");
    if (shortPeriod) flags.push(`short ${period}s period — allowance re-spendable ${Math.round(86400 / period).toLocaleString("en-US")}×/day`);
    if (period >= 60 * 60 * 24 * 30) flags.push(`long ${Math.round(period / 86400)}-day period`);
    const risk = expired ? "expired" : (unlimited || shortPeriod) && noExpiry ? "high" : unlimited || noExpiry || shortPeriod ? "medium" : "low";
    const revokeTransaction = expired ? null : buildSpendPermissionRevokeCall(perm);
    return {
      ...(perm.hash ? { permissionHash: perm.hash } : {}),
      spender: perm.spender,
      token: perm.token === NATIVE ? "ETH (native)" : perm.token,
      allowancePerPeriod: unlimited ? "unlimited" : allowance.toString(),
      periodSeconds: period,
      endsAt: noExpiry ? "never" : new Date(end * 1000).toISOString(),
      grantedAt: at,
      expired,
      risk,
      flags,
      revokeTransaction,
    };
  });

  const rank: Record<string, number> = { high: 0, medium: 1, low: 2 };
  const activeNow = permissions.filter((p) => !p.expired).sort((a, b) => (rank[a.risk] ?? 9) - (rank[b.risk] ?? 9));
  const high = activeNow.filter((p) => p.risk === "high");
  const verdict = high.length ? "action_required" : activeNow.some((p) => p.risk === "medium") ? "review" : activeNow.length ? "ok" : "none";

  const risky = activeNow.filter((p) => p.risk === "high" || p.risk === "medium");
  const omitted = risky.filter((p) => p.revokeTransaction === null);
  const riskyRevokeCalls: Erc5792Call[] = risky
    .filter((p) => p.revokeTransaction !== null)
    .map((p) => ({
      to: p.revokeTransaction!.to,
      data: p.revokeTransaction!.data,
      value: p.revokeTransaction!.value,
    }));

  const revokeRiskyBatch: Erc5792Batch | null =
    riskyRevokeCalls.length > 0
      ? {
          version: "2.0.0",
          chainId: "0x2105",
          from: checksumWallet,
          atomicRequired: true,
          calls: riskyRevokeCalls,
          capabilities: {
            dataSuffix: { value: OUR_DATA_SUFFIX, optional: true },
          },
        }
      : null;

  return {
    wallet,
    activeCount: activeNow.length,
    highRiskCount: high.length,
    verdict, // action_required | review | ok | none
    permissions: activeNow,
    revokeRiskyBatch,
    ...(omitted.length
      ? { revokeOmitted: omitted.map((p) => ({ permissionHash: p.permissionHash ?? null, spender: p.spender, token: p.token, risk: p.risk, reason: "could not be rebuilt exactly from the event — revoke it in the Base Account app" })) }
      : {}),
    recommendation: (omitted.length ? `⚠️ ${omitted.length} risky permission(s) are NOT in revokeRiskyBatch (see revokeOmitted): revoke them in the Base Account app. ` : "") + (
      high.length
        ? `⚠️ ${high.length} spend permission(s) grant effectively unbounded, non-expiring authority (unlimited allowance and/or rapid re-spend period) — submit revokeRiskyBatch via wallet_sendCalls (or sign each permission's revokeTransaction) to revoke immediately.`
        : activeNow.length
          ? `${activeNow.length} active spend permission(s). Confirm each spender is one you intend to keep funding; use revokeTransaction or revokeRiskyBatch to kill any unwanted grant.`
          : "No active Base Account spend permissions found for this wallet."),
    note: "Reconstructs a wallet's active Base Account spend permissions (SpendPermissionManager) from onchain approve/revoke events, flags unlimited/non-expiring grants, and returns ready-to-sign SpendPermissionManager.revoke() calldata plus a one-signature EIP-5792 wallet_sendCalls batch. Not financial advice.",
    checkedAt: new Date().toISOString(),
  };
}
