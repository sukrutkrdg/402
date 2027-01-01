/**
 * Fleet — spend control for agent swarms on prepaid credit.
 *
 * Someone running twenty agents off one $20 pack has two bad choices today:
 * hand every agent the one token (any of them can drain it, and none can be
 * stopped without stopping all), or buy twenty packs. A fleet adds a third:
 * the holder of a credit token issues CHILD tokens, each with its own daily
 * cap, optional hourly cap, optional per-call maximum, optional service
 * allowlist and an on/off switch, all spending from the parent's one balance.
 * The hourly cap is what stops a stuck loop: without it, an agent retrying in
 * a tight loop can burn its whole day's cap in minutes.
 *
 * A child is the same `ck_…` shape as any credit token, so an agent sends it as
 * `x-credit-token` exactly as before. It carries no balance: nothing is minted
 * when it is created, and every cent it spends comes off the parent and lands
 * in `credits:spent` like any other credit call — the liability ledger cannot
 * tell the difference and does not need to.
 *
 * Only hashes are stored. The child secret is returned once, at creation; the
 * child's public id is its hash handle, which is what list/pause/delete use.
 *
 * KV layout (handles are creditHandle(): sha256(token)[0..24]):
 *   fleet:child:<childHandle>                hash  parent, label, cap, hcap, max, allow, status, created
 *   fleet:children:<parentHandle>            set   child handles
 *   fleet:spend:<childHandle>:<YYYY-MM-DD>   int   mills charged that UTC day (2-day TTL)
 *   fleet:spend:<childHandle>:h:<YYYY-MM-DDTHH>  int  mills charged that UTC clock hour (2-hour TTL)
 *
 * Every write here is a script, so it runs on the primary and checks ownership
 * in the same step as the change: a stale replica can never make a pause late
 * or let someone else's parent token touch a child.
 */

import "server-only";
import { randomBytes } from "node:crypto";
import { kvConfigured, kvEval, kvSMembers } from "./kv";
import {
  creditHandle,
  isCreditTokenShape,
  isLiveCreditBalance,
  debitCreditMills,
  refundCreditMills,
  debitChildMills,
  refundChildMills,
  type ChildRefusal,
} from "./credits";
import { getService } from "./services";
import { DEFAULT_MAX_MARKET_LOSS_PCT } from "./swap-services";

/** A child lives as long as a balance does; the parent's own balance TTL is 180 days. */
const CHILD_TTL = 60 * 60 * 24 * 180;
/** Spend counters only need to outlive their UTC day (plus a refund landing just after midnight). */
const SPEND_TTL = 60 * 60 * 48;
/** The same for the hour counter: its own hour plus a refund landing just after it. */
const HOUR_SPEND_TTL = 60 * 60 * 2;
export const MAX_CHILDREN = 50;
/** $1,000 a day per child, in mills. Far above any pack we sell; it exists to reject nonsense. */
export const MAX_DAILY_CAP_MILLS = 1_000_000;
const MAX_LABEL = 60;
const MAX_ALLOW = 50;

const recordKey = (childHandle: string) => `fleet:child:${childHandle}`;
const indexKey = (parentHandle: string) => `fleet:children:${parentHandle}`;
const utcDay = (now = new Date()) => now.toISOString().slice(0, 10);
export const spendKey = (childHandle: string, day = utcDay()) => `fleet:spend:${childHandle}:${day}`;
const utcHour = (now = new Date()) => now.toISOString().slice(0, 13);
export const hourSpendKey = (childHandle: string, hour = utcHour()) => `fleet:spend:${childHandle}:h:${hour}`;

export class FleetError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
    this.name = "FleetError";
  }
}

export interface ChildView {
  id: string;
  label: string;
  status: "active" | "paused";
  dailyCapUsd: number;
  hourlyCapUsd: number | null;
  perCallMaxUsd: number | null;
  allow: string[] | null;
  createdAt: string;
  spentTodayUsd: number;
  spentThisHourUsd: number;
}

const usd = (mills: number) => +(mills / 1000).toFixed(3);

/**
 * Resolve the token presented to a management endpoint into a parent handle.
 * It must be a live balance we minted. A child token has no balance of its own,
 * so it fails that test — and gets told why, rather than a generic "unknown".
 */
export async function authenticateParent(token: string): Promise<string> {
  const t = (token || "").trim();
  if (!kvConfigured()) throw new FleetError("Fleet unavailable: durable storage not configured", 503);
  if (!isCreditTokenShape(t)) throw new FleetError("Send your parent credit token in the `x-credit-token` header.", 401);
  if (await childParent(creditHandle(t))) {
    throw new FleetError("This is a fleet child token. Children cannot create or manage other tokens — use the parent token.", 403);
  }
  if (!(await isLiveCreditBalance(t))) throw new FleetError("Unknown or expired credit token.", 401);
  return creditHandle(t);
}

/** The parent handle a child points at, or null when the handle is not a child. Primary read. */
async function childParent(childHandle: string): Promise<string | null> {
  const r = await kvEval<string | null>("return redis.call('HGET', KEYS[1], 'parent')", [recordKey(childHandle)], []);
  return typeof r === "string" && r ? r : null;
}

export interface ChildInput {
  label?: unknown;
  dailyCapUsd?: unknown;
  hourlyCapUsd?: unknown;
  perCallMaxUsd?: unknown;
  allow?: unknown;
}

const blank = (v: unknown) => v === undefined || v === null || v === "";

/** dailyCapUsd → mills. Required, 0.001 to MAX_DAILY_CAP_MILLS. */
const numeric = (v: unknown) => typeof v === "number" || (typeof v === "string" && /^\s*\d*\.?\d+\s*$/.test(v));

function parseDailyCap(v: unknown): number {
  const cap = numeric(v) ? Number(v) : NaN;
  const capMills = Math.round(cap * 1000);
  if (blank(v) || !Number.isFinite(cap) || capMills < 1 || capMills > MAX_DAILY_CAP_MILLS) {
    throw new FleetError(`dailyCapUsd is required: a number from 0.001 to ${MAX_DAILY_CAP_MILLS / 1000}.`, 400);
  }
  return capMills;
}

/** An optional USD limit → mills, 0 when absent. */
function parseOptionalMills(v: unknown, name: string): number {
  if (blank(v)) return 0;
  const n = numeric(v) ? Number(v) : NaN;
  const mills = Math.round(n * 1000);
  if (!Number.isFinite(n) || mills < 1) throw new FleetError(`${name} must be at least 0.001 (or left out for no limit).`, 400);
  return mills;
}

/**
 * The three limits must nest: per-call ≤ hourly ≤ daily. A per-call maximum
 * above the hourly cap, or an hourly cap above the daily one, would be a limit
 * that can never bite — almost certainly a typo, so it is refused, not stored.
 */
function checkNesting(capMills: number, hcapMills: number, maxMills: number) {
  if (hcapMills > capMills) throw new FleetError("hourlyCapUsd must be no more than dailyCapUsd.", 400);
  if (maxMills > capMills) throw new FleetError("perCallMaxUsd must be at least 0.001 and no more than dailyCapUsd.", 400);
  if (hcapMills && maxMills > hcapMills) throw new FleetError("perCallMaxUsd must be no more than hourlyCapUsd.", 400);
}

/** Validate a create request into stored form. Throws FleetError(400) with the reason. */
export function parseChildInput(body: ChildInput): { label: string; capMills: number; hcapMills: number; maxMills: number; allow: string[] } {
  const label = typeof body.label === "string" ? body.label.trim() : "";
  if (!label || label.length > MAX_LABEL) throw new FleetError(`label is required (1–${MAX_LABEL} characters).`, 400);
  if (/[\u0000-\u001f]/.test(label)) throw new FleetError("label contains control characters.", 400);

  const capMills = parseDailyCap(body.dailyCapUsd);
  const hcapMills = parseOptionalMills(body.hourlyCapUsd, "hourlyCapUsd");
  const maxMills = parseOptionalMills(body.perCallMaxUsd, "perCallMaxUsd");
  checkNesting(capMills, hcapMills, maxMills);

  let allow: string[] = [];
  if (body.allow !== undefined && body.allow !== null) {
    if (!Array.isArray(body.allow) || body.allow.length > MAX_ALLOW || body.allow.some((s) => typeof s !== "string")) {
      throw new FleetError(`allow must be an array of up to ${MAX_ALLOW} service ids.`, 400);
    }
    allow = [...new Set((body.allow as string[]).map((s) => s.trim()).filter(Boolean))];
    const unknown = allow.filter((id) => !getService(id) || id === "buy-credits");
    if (unknown.length) throw new FleetError(`Not a paid service id: ${unknown.join(", ")}`, 400);
  }
  return { label, capMills, hcapMills, maxMills, allow };
}

const CREATE_LUA = `
if redis.call('EXISTS', KEYS[1]) == 1 then return -1 end
if redis.call('SCARD', KEYS[2]) >= tonumber(ARGV[7]) then return -2 end
redis.call('HSET', KEYS[1], 'parent', ARGV[1], 'label', ARGV[2], 'cap', ARGV[3], 'max', ARGV[4], 'allow', ARGV[5], 'status', 'active', 'created', ARGV[6], 'hcap', ARGV[10])
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[8]))
redis.call('SADD', KEYS[2], ARGV[9])
redis.call('EXPIRE', KEYS[2], tonumber(ARGV[8]))
return 1
`;

/** Issue a child token. The secret is in the return value and nowhere else. */
export async function createChild(parentHandle: string, input: ChildInput) {
  const { label, capMills, hcapMills, maxMills, allow } = parseChildInput(input);
  const token = `ck_${randomBytes(18).toString("hex")}`;
  const id = creditHandle(token);
  const createdAt = new Date().toISOString();
  const r = await kvEval<number>(
    CREATE_LUA,
    [recordKey(id), indexKey(parentHandle)],
    [parentHandle, label, capMills, maxMills, allow.length ? `,${allow.join(",")},` : "", createdAt, MAX_CHILDREN, CHILD_TTL, id, hcapMills],
  );
  if (r === null) throw new FleetError("Fleet unavailable: storage did not confirm the write — nothing was created, retry shortly.", 503);
  if (Number(r) === -2) throw new FleetError(`A parent can have at most ${MAX_CHILDREN} children. Delete one first.`, 409);
  if (Number(r) !== 1) throw new FleetError("Could not create the child token, retry.", 503);
  return {
    childToken: token,
    child: {
      id,
      label,
      status: "active" as const,
      dailyCapUsd: usd(capMills),
      hourlyCapUsd: hcapMills ? usd(hcapMills) : null,
      perCallMaxUsd: maxMills ? usd(maxMills) : null,
      allow: allow.length ? allow : null,
      createdAt,
      spentTodayUsd: 0,
      spentThisHourUsd: 0,
    } satisfies ChildView,
    security:
      "Shown once — only its hash is stored. The child spends from YOUR balance, within its own limits. Pause or delete it with your parent token; it stops on its next call.",
  };
}

/** KEYS: index, then (record, today's spend, this hour's spend) per child. ARGV: parent, then child ids in the same order. */
const LIST_LUA = `
local out = {}
for n = 2, #ARGV do
  local base = 3 * (n - 2) + 1
  local h = redis.call('HMGET', KEYS[base + 1], 'parent', 'label', 'cap', 'max', 'allow', 'status', 'created', 'hcap')
  if not h[1] then
    redis.call('SREM', KEYS[1], ARGV[n])
  elseif h[1] == ARGV[1] then
    table.insert(out, {n - 1, h[2] or '', h[3] or '0', h[4] or '0', h[5] or '', h[6] or '', h[7] or '', redis.call('GET', KEYS[base + 2]) or '0', h[8] or '0', redis.call('GET', KEYS[base + 3]) or '0'})
  end
end
return out
`;

/** The parent's children with today's spend. Children whose record expired are dropped from the index. */
export async function listChildren(parentHandle: string): Promise<ChildView[]> {
  const ids = (await kvSMembers(indexKey(parentHandle))).filter((s) => /^[0-9a-f]{24}$/.test(s)).slice(0, MAX_CHILDREN * 2);
  if (!ids.length) return [];
  const keys = [indexKey(parentHandle), ...ids.flatMap((id) => [recordKey(id), spendKey(id), hourSpendKey(id)])];
  const rows = await kvEval<Array<[number, string, string, string, string, string, string, string, string, string]>>(LIST_LUA, keys, [parentHandle, ...ids]);
  if (!Array.isArray(rows)) throw new FleetError("Fleet unavailable: could not read children, retry shortly.", 503);
  const views: ChildView[] = rows.map((row) => {
    const [n, label, cap, max, allow, status, created, spent, hcap, hspent] = row;
    return {
      id: ids[Number(n) - 1],
      label: String(label),
      status: status === "paused" ? "paused" : "active",
      dailyCapUsd: usd(Number(cap)),
      hourlyCapUsd: Number(hcap) > 0 ? usd(Number(hcap)) : null,
      perCallMaxUsd: Number(max) > 0 ? usd(Number(max)) : null,
      allow: allow ? String(allow).split(",").filter(Boolean) : null,
      createdAt: String(created),
      spentTodayUsd: usd(Number(spent)),
      spentThisHourUsd: usd(Number(hspent)),
    };
  });
  return views.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

const STATUS_LUA = `
if redis.call('HGET', KEYS[1], 'parent') ~= ARGV[1] then return 0 end
redis.call('HSET', KEYS[1], 'status', ARGV[2])
return 1
`;

/** The kill switch. Effective on the child's very next call: the debit script reads status on the primary. */
export async function setChildStatus(parentHandle: string, childId: string, status: "active" | "paused"): Promise<void> {
  if (!/^[0-9a-f]{24}$/.test(childId)) throw new FleetError("No such child.", 404);
  const r = await kvEval<number>(STATUS_LUA, [recordKey(childId)], [parentHandle, status]);
  if (r === null) throw new FleetError("Fleet unavailable: storage did not confirm the change — retry.", 503);
  if (Number(r) !== 1) throw new FleetError("No such child.", 404);
}

/** KEYS: record. ARGV: parent, cap, hcap, max. Writes only if the record is still this parent's. */
// Compare-and-set: ARGV[5..7] are the limits read before validation. If another
// PATCH changed them in between, return 2 so the caller retries instead of
// silently overwriting that change.
const LIMITS_LUA = `
local h = redis.call('HMGET', KEYS[1], 'parent', 'cap', 'hcap', 'max')
if h[1] ~= ARGV[1] then return 0 end
if (h[2] or '0') ~= ARGV[5] or (h[3] or '0') ~= ARGV[6] or (h[4] or '0') ~= ARGV[7] then return 2 end
redis.call('HSET', KEYS[1], 'cap', ARGV[2], 'hcap', ARGV[3], 'max', ARGV[4])
return 1
`;

const READ_LIMITS_LUA = `
local h = redis.call('HMGET', KEYS[1], 'parent', 'cap', 'hcap', 'max')
if h[1] ~= ARGV[1] then return 0 end
return {h[2] or '0', h[3] or '0', h[4] or '0'}
`;

export interface LimitsPatch {
  dailyCapUsd?: unknown;
  hourlyCapUsd?: unknown;
  perCallMaxUsd?: unknown;
}

/** Does this PATCH body try to change any limit? */
export const hasLimitsPatch = (b: Record<string, unknown>) => "dailyCapUsd" in b || "hourlyCapUsd" in b || "perCallMaxUsd" in b;

/**
 * Change a child's limits in place — same token, same id, today's spend kept.
 * A field left out keeps its value; hourlyCapUsd or perCallMaxUsd set to null
 * removes that limit. The result must still nest (per-call ≤ hourly ≤ daily).
 * Lowering a cap below what was already spent simply refuses the next call;
 * nothing is clawed back. Effective on the child's next call.
 */
export async function setChildLimits(parentHandle: string, childId: string, patch: LimitsPatch) {
  if (!/^[0-9a-f]{24}$/.test(childId)) throw new FleetError("No such child.", 404);
  const cur = await kvEval<[string, string, string] | number | null>(READ_LIMITS_LUA, [recordKey(childId)], [parentHandle]);
  if (cur === null || cur === undefined) throw new FleetError("Fleet unavailable: could not read the child, retry shortly.", 503);
  if (!Array.isArray(cur)) throw new FleetError("No such child.", 404);
  if ("dailyCapUsd" in patch && patch.dailyCapUsd === null) throw new FleetError("dailyCapUsd cannot be removed; every child has a daily cap.", 400);

  const capMills = "dailyCapUsd" in patch ? parseDailyCap(patch.dailyCapUsd) : Number(cur[0]);
  const hcapMills = "hourlyCapUsd" in patch ? parseOptionalMills(patch.hourlyCapUsd, "hourlyCapUsd") : Number(cur[1]);
  const maxMills = "perCallMaxUsd" in patch ? parseOptionalMills(patch.perCallMaxUsd, "perCallMaxUsd") : Number(cur[2]);
  checkNesting(capMills, hcapMills, maxMills);

  const r = await kvEval<number>(LIMITS_LUA, [recordKey(childId)], [parentHandle, capMills, hcapMills, maxMills, cur[0], cur[1], cur[2]]);
  if (r === null) throw new FleetError("Fleet unavailable: storage did not confirm the change — retry.", 503);
  if (Number(r) === 2) throw new FleetError("The child's limits changed while this request was applied; nothing was written. Read them again and retry.", 409);
  if (Number(r) !== 1) throw new FleetError("No such child.", 404);
  return {
    dailyCapUsd: usd(capMills),
    hourlyCapUsd: hcapMills ? usd(hcapMills) : null,
    perCallMaxUsd: maxMills ? usd(maxMills) : null,
  };
}

const DELETE_LUA = `
if redis.call('HGET', KEYS[1], 'parent') ~= ARGV[1] then return 0 end
redis.call('DEL', KEYS[1])
redis.call('SREM', KEYS[2], ARGV[2])
return 1
`;

/** Revoke a child for good. Its token stops working on the next call. */
export async function deleteChild(parentHandle: string, childId: string): Promise<void> {
  if (!/^[0-9a-f]{24}$/.test(childId)) throw new FleetError("No such child.", 404);
  const r = await kvEval<number>(DELETE_LUA, [recordKey(childId), indexKey(parentHandle)], [parentHandle, childId]);
  if (r === null) throw new FleetError("Fleet unavailable: storage did not confirm the delete — retry.", 503);
  if (Number(r) !== 1) throw new FleetError("No such child.", 404);
}

const SUMMARY_LUA = `
local h = redis.call('HMGET', KEYS[1], 'parent', 'label', 'cap', 'max', 'status', 'hcap')
if not h[1] then return false end
return {h[2] or '', h[3] or '0', h[4] or '0', h[5] or '', redis.call('GET', KEYS[2]) or '0', h[6] or '0', redis.call('GET', KEYS[3]) or '0'}
`;

/**
 * What a child token may know about itself: its own label, limits and today's
 * spend. Not the parent's balance — a child is handed out to an agent, and how
 * much its owner holds is not that agent's business. Null when not a child.
 */
export async function childSummary(token: string) {
  const t = (token || "").trim();
  if (!kvConfigured() || !isCreditTokenShape(t)) return null;
  const id = creditHandle(t);
  const r = await kvEval<[string, string, string, string, string, string, string] | null>(SUMMARY_LUA, [recordKey(id), spendKey(id), hourSpendKey(id)], []);
  if (!Array.isArray(r)) return null;
  const [label, cap, max, status, spent, hcap = "0", hspent = "0"] = r;
  return {
    id,
    label: String(label),
    status: status === "paused" ? ("paused" as const) : ("active" as const),
    dailyCapUsd: usd(Number(cap)),
    perCallMaxUsd: Number(max) > 0 ? usd(Number(max)) : null,
    spentTodayUsd: usd(Number(spent)),
    capLeftTodayUsd: usd(Math.max(0, Number(cap) - Number(spent))),
    hourlyCapUsd: Number(hcap) > 0 ? usd(Number(hcap)) : null,
    spentThisHourUsd: usd(Number(hspent)),
    capLeftThisHourUsd: Number(hcap) > 0 ? usd(Math.max(0, Number(hcap) - Number(hspent))) : null,
  };
}

// ─── The paid gateway's entry point ─────────────────────────────────────────

export interface FleetSpend {
  spentTodayMills: number;
  capMills: number;
  spentThisHourMills: number;
  /** 0 when the child has no hourly cap. */
  hourlyCapMills: number;
}

export type Charge =
  | { ok: true; remainingMills: number; refund: () => Promise<void>; fleet?: FleetSpend }
  | { ok: false; reason: "no_kv" | "bad_token" | "insufficient"; balanceMills: number }
  | ({ ok: false; reason: ChildRefusal } & FleetSpend);

/**
 * Charge a credit token — parent or child — for one call to `serviceId`.
 *
 * A parent pays exactly as before, in one script. Only when that script says
 * the token has no balance of its own do we ask whether it is a child, so an
 * ordinary credit call costs no extra round trip. The `refund` returned undoes
 * this exact charge, on whichever balance (and cap) it landed.
 */
export async function chargeCreditToken(token: string, serviceId: string, mills: number): Promise<Charge> {
  const t = (token || "").trim();
  const debit = await debitCreditMills(t, mills);
  if (debit.ok) return { ok: true, remainingMills: debit.remainingMills, refund: () => refundCreditMills(t, mills) };
  if (debit.reason !== "bad_token" || !isCreditTokenShape(t)) {
    return { ok: false, reason: debit.reason ?? "bad_token", balanceMills: debit.balanceMills ?? 0 };
  }

  const childId = creditHandle(t);
  const parentHandle = await childParent(childId);
  if (!parentHandle) return { ok: false, reason: "bad_token", balanceMills: 0 };
  // Fixed now, not at refund time: a call that straddles midnight is refunded
  // against the day it was counted on.
  const sk = spendKey(childId);
  const hk = hourSpendKey(childId);
  const c = await debitChildMills({
    parentHandle,
    recordKey: recordKey(childId),
    spendKey: sk,
    hourSpendKey: hk,
    serviceId,
    mills,
    spendTtlSeconds: SPEND_TTL,
    hourSpendTtlSeconds: HOUR_SPEND_TTL,
  });
  const fleet: FleetSpend = { spentTodayMills: c.spentTodayMills, capMills: c.capMills, spentThisHourMills: c.spentThisHourMills, hourlyCapMills: c.hourlyCapMills };
  if (!c.ok) {
    if (c.reason === "no_kv") return { ok: false, reason: "no_kv", balanceMills: 0 };
    return { ok: false, reason: c.reason as ChildRefusal, ...fleet };
  }
  return {
    ok: true,
    remainingMills: c.remainingMills,
    refund: () => refundChildMills({ parentHandle, spendKey: sk, hourSpendKey: hk, mills }),
    fleet,
  };
}

/** What a refused child is told. Every one of these is a policy the parent set, so none is "pay more". */
export function childRefusalMessage(
  reason: ChildRefusal,
  spentTodayMills: number,
  capMills: number,
  hour: { spentThisHourMills: number; hourlyCapMills: number } = { spentThisHourMills: 0, hourlyCapMills: 0 },
): { status: number; error: string } {
  switch (reason) {
    case "paused":
      return { status: 403, error: "This fleet token is paused by its owner. Nothing was charged." };
    case "revoked":
      return { status: 403, error: "This fleet token was deleted by its owner. Nothing was charged." };
    case "not_allowed":
      return { status: 403, error: "This fleet token is not allowed to call this service. Nothing was charged." };
    case "over_call_max":
      return { status: 403, error: "This call costs more than this fleet token's per-call maximum. Nothing was charged." };
    case "daily_cap":
      return {
        status: 403,
        error: `Daily cap reached: $${usd(spentTodayMills)} of $${usd(capMills)} spent today (UTC); this call would exceed it. Nothing was charged. Resets at 00:00 UTC.`,
      };
    case "hourly_cap":
      return {
        status: 403,
        error: `Hourly cap reached: $${usd(hour.spentThisHourMills)} of $${usd(hour.hourlyCapMills)} spent this hour (UTC); this call would exceed it. Nothing was charged. Resets at the top of the next hour.`,
      };
    case "parent_empty":
      return { status: 402, error: "The balance this fleet token spends from is too low for this call. Nothing was charged." };
    case "parent_gone":
      return { status: 402, error: "The balance this fleet token spends from has expired or was moved by recovery. Nothing was charged." };
  }
}

/** KEYS: child record, today's spend, this hour's spend, parent balance, parent remainder. Read only. */
const PRECHECK_LUA = `
local h = redis.call('HMGET', KEYS[1], 'status', 'allow', 'max', 'cap', 'hcap')
return {h[1] or '', h[2] or '', h[3] or '0', h[4] or '0', h[5] or '0', redis.call('GET', KEYS[2]) or '0', redis.call('GET', KEYS[3]) or '0', redis.call('GET', KEYS[4]) or '', redis.call('GET', KEYS[5]) or '0'}
`;

export type RunPrecheck = { ok: true } | { ok: false; status: number; error: string };

/**
 * Could this child token pay for all of these calls? Null when it is not a child.
 *
 * A child has no balance, so a workflow that looked at the token's own balance
 * refused every one. This reads what each call will be held to, so a run that
 * cannot finish is refused before its first step is charged. It decides nothing
 * else: every step is still charged, and refused, by the debit script. The
 * parent's balance is never stated, only that it is too low.
 */
export async function childRunPrecheck(token: string, calls: Array<{ service: string; mills: number }>): Promise<RunPrecheck | null> {
  const t = (token || "").trim();
  if (!kvConfigured() || !isCreditTokenShape(t)) return null;
  const id = creditHandle(t);
  const parentHandle = await childParent(id);
  if (!parentHandle) return null;
  const bal = `credit:${parentHandle}`;
  const r = await kvEval<string[]>(PRECHECK_LUA, [recordKey(id), spendKey(id), hourSpendKey(id), bal, `${bal}:mills`], []);
  if (!Array.isArray(r)) return { ok: false, status: 503, error: "This fleet token's limits could not be read. Nothing was charged; retry shortly." };
  const [status, allow, max, cap, hcap, spent, hspent, cents, rest] = r.map(String);
  const no = (reason: ChildRefusal): RunPrecheck => ({ ok: false, ...childRefusalMessage(reason, Number(spent), Number(cap)) });
  if (!status) return no("revoked");
  if (status !== "active") return no("paused");
  for (const c of calls) {
    if (allow && !allow.includes(`,${c.service},`)) return { ok: false, status: 403, error: `This fleet token is not allowed to call ${c.service}. Nothing was charged.` };
    if (Number(max) > 0 && c.mills > Number(max)) return { ok: false, status: 403, error: `${c.service} costs more than this fleet token's per-call maximum. Nothing was charged.` };
  }
  const total = calls.reduce((sum, c) => sum + c.mills, 0);
  const left = (limit: string, used: string) => Math.max(0, Number(limit) - Number(used));
  const over = (room: number, when: string): RunPrecheck => ({
    ok: false,
    status: 403,
    error: `This workflow costs $${usd(total)} and this fleet token can spend $${usd(room)} more ${when} (UTC). Nothing was charged.`,
  });
  if (total > left(cap, spent)) return over(left(cap, spent), "today");
  if (Number(hcap) > 0 && total > left(hcap, hspent)) return over(left(hcap, hspent), "this hour");
  if (cents === "") return no("parent_gone");
  if (Number(cents) * 10 - Number(rest) < total) return { ok: false, status: 402, error: "The balance this fleet token spends from is too low for this workflow. Nothing was charged." };
  return { ok: true };
}

// ---------------------------------------------------------------- swap policy
//
// A parent can bind trading rules to a child: the weakest verdict it may buy,
// the largest trade, the largest slippage and the tokens it may touch. The
// rules live with the child (field `swap` on its record), so the agent holding
// the child token cannot loosen them: on safe-swap they are merged into the
// call (safe-swap and sol-safe-swap), always toward the stricter side, and the unguarded base-swap is
// refused for that child.

export interface SwapPolicy {
  minVerdict?: "SAFE" | "CAUTION" | "UNKNOWN";
  maxTradeUsd?: number;
  maxSlippageBps?: number;
  maxGasPct?: number;
  allowTokens?: string[];
}

const VERDICT_RANK: Record<string, number> = { SAFE: 3, CAUTION: 2, UNKNOWN: 1, AVOID: 0 };

/** Validate a swap policy body. null clears it. Throws FleetError(400) with the reason. */
export function parseSwapPolicy(v: unknown): SwapPolicy | null {
  if (v === null) return null;
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new FleetError("swapPolicy must be an object or null.", 400);
  const b = v as Record<string, unknown>;
  const out: SwapPolicy = {};
  if (b.minVerdict !== undefined) {
    const m = String(b.minVerdict).toUpperCase();
    if (m !== "SAFE" && m !== "CAUTION" && m !== "UNKNOWN") throw new FleetError("swapPolicy.minVerdict is SAFE, CAUTION or UNKNOWN.", 400);
    out.minVerdict = m;
  }
  if (b.maxTradeUsd !== undefined) {
    const n = Number(b.maxTradeUsd);
    if (!Number.isFinite(n) || n <= 0 || n > 10_000_000) throw new FleetError("swapPolicy.maxTradeUsd is a positive number of USD.", 400);
    out.maxTradeUsd = n;
  }
  if (b.maxSlippageBps !== undefined) {
    const n = Number(b.maxSlippageBps);
    if (!Number.isInteger(n) || n < 1 || n > 1000) throw new FleetError("swapPolicy.maxSlippageBps is an integer from 1 to 1000.", 400);
    out.maxSlippageBps = n;
  }
  if (b.maxGasPct !== undefined) {
    const n = Number(b.maxGasPct);
    if (!Number.isFinite(n) || n <= 0 || n > 100) throw new FleetError("swapPolicy.maxGasPct is a percent between 0 (exclusive) and 100.", 400);
    out.maxGasPct = n;
  }
  if (b.allowTokens !== undefined) {
    if (!Array.isArray(b.allowTokens) || b.allowTokens.length > MAX_ALLOW || b.allowTokens.some((t) => typeof t !== "string" || !t.trim() || t.length > 64)) {
      throw new FleetError(`swapPolicy.allowTokens is an array of up to ${MAX_ALLOW} symbols or 0x addresses.`, 400);
    }
    out.allowTokens = (b.allowTokens as string[]).map((t) => t.trim().toLowerCase());
  }
  if (!Object.keys(out).length) throw new FleetError("swapPolicy needs at least one of minVerdict, maxTradeUsd, maxSlippageBps, maxGasPct, allowTokens (or null to clear).", 400);
  return out;
}

const SWAP_LUA = `
if redis.call('HGET', KEYS[1], 'parent') ~= ARGV[1] then return 0 end
redis.call('HSET', KEYS[1], 'swap', ARGV[2])
return 1
`;

/** Set (or clear, with null) a child's swap policy. Effective on its next call. */
export async function setChildSwapPolicy(parentHandle: string, childId: string, policy: SwapPolicy | null): Promise<void> {
  if (!/^[0-9a-f]{24}$/.test(childId)) throw new FleetError("No such child.", 404);
  const r = await kvEval<number>(SWAP_LUA, [recordKey(childId)], [parentHandle, policy ? JSON.stringify(policy) : ""]);
  if (r === null) throw new FleetError("Fleet unavailable: storage did not confirm the change — retry.", 503);
  if (Number(r) !== 1) throw new FleetError("No such child.", 404);
}

/** The swap policy bound to a credit token, or null (not a child, or no policy). Primary read — throws on storage error so callers fail closed. */
export async function childSwapPolicy(token: string): Promise<SwapPolicy | null> {
  const t = (token || "").trim();
  if (!isCreditTokenShape(t)) return null;
  // `or ''` makes "no policy" an empty string, so null can only mean the read failed.
  // Fail closed: a bound child must never run without its owner's limits.
  const r = await kvEval<string | null>("return redis.call('HGET', KEYS[1], 'swap') or ''", [recordKey(creditHandle(t))], []);
  if (r === null) throw new FleetError("Fleet unavailable: could not read the swap policy, retry shortly. Nothing was charged.", 503);
  if (typeof r !== "string" || !r) return null;
  try {
    return JSON.parse(r) as SwapPolicy;
  } catch {
    throw new FleetError("Fleet swap policy could not be parsed — refusing swap.", 503);
  }
}

/** Merge a bound policy into call params, always keeping the stricter value. */
export function applySwapPolicy(params: Record<string, string>, p: SwapPolicy): Record<string, string> {
  const out = { ...params };
  // A bound agent cannot opt out of the sell-switch guard.
  delete out.allowMutableSellControls;
  // Without an owner's minVerdict the default (CAUTION) is the floor: the child may raise it, not lower it.
  const floor = p.minVerdict ?? "CAUTION";
  const asked = (out.minVerdict || floor).trim().toUpperCase();
  out.minVerdict = (VERDICT_RANK[asked] ?? 0) >= VERDICT_RANK[floor] ? asked : floor;
  // The market-loss check may only be tightened from its default.
  if (Number(out.maxMarketLossPct) > DEFAULT_MAX_MARKET_LOSS_PCT) out.maxMarketLossPct = String(DEFAULT_MAX_MARKET_LOSS_PCT);
  const lower = (k: "maxTradeUsd" | "maxSlippageBps" | "maxGasPct", cap: number | undefined) => {
    if (cap === undefined) return;
    const asked = Number(out[k]);
    out[k] = String(Number.isFinite(asked) && asked > 0 ? Math.min(asked, cap) : cap);
  };
  lower("maxTradeUsd", p.maxTradeUsd);
  lower("maxSlippageBps", p.maxSlippageBps);
  lower("maxGasPct", p.maxGasPct);
  if (p.allowTokens?.length) {
    const asked = (out.allowTokens || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    const merged = asked.length ? asked.filter((t) => p.allowTokens!.includes(t)) : p.allowTokens;
    // An empty intersection must still refuse everything, not mean "no list".
    out.allowTokens = merged.length ? merged.join(",") : "__none__";
  }
  return out;
}
