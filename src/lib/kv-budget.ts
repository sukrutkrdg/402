/**
 * Global KV command budget: the free Upstash tier is 500,000 commands a MONTH,
 * hard. It ran out on 13 Nov, 11 Dec, 23 Dec and 25 Dec, and each time the
 * money paths (credits, replay locks, NEAR orders) failed with it.
 *
 * Per-instance counters cannot see the total, so every instance adds what it
 * spent to two shared counters (this month, today) in ONE script call, at most
 * every FLUSH_MS and only after it has spent something. The totals that call
 * returns decide the mode for this instance:
 *
 *   normal     — everything uses KV.
 *   shed       — today > DAY_SOFT or month > MONTH_SOFT: analytics, caches,
 *                ledgers and rate limits stop using KV (rate limits fall back to
 *                per-instance memory). Money paths keep KV.
 *   essential  — today > DAY_HARD or month > MONTH_HARD: only keys on the money
 *                allowlist reach KV at all; everything else is refused locally.
 *
 * DAY_SOFT x 31 stays under the monthly cap, so a normal month never gets near
 * it; MONTH_HARD leaves 50K for the money paths after a bad day.
 *
 * Each flush also logs this instance's top key prefixes, so the next time a
 * surface starts burning commands the runtime logs name it.
 */

export const DAY_SOFT = Number(process.env.KV_DAY_SOFT || 12_000);
export const DAY_HARD = Number(process.env.KV_DAY_HARD || 20_000);
export const MONTH_SOFT = Number(process.env.KV_MONTH_SOFT || 350_000);
export const MONTH_HARD = Number(process.env.KV_MONTH_HARD || 450_000);
const FLUSH_MS = 10 * 60_000;
const FLUSH_AT = 300; // flush early once this many commands are pending

export type KvMode = "normal" | "shed" | "essential";

/** Keys the money paths use. Only these reach KV in "essential" mode. */
const ESSENTIAL = [
  "credit:",
  "credits:",
  "refund:",
  "fleet:",
  "x402:auth:",
  "mpp:",
  "near:order:",
  "onchain:",
  "ethcredit:",
  "coupon:",
  "pm:",
  "settlement",
  "kvb:",
];

export function isEssentialKey(key: string): boolean {
  return ESSENTIAL.some((p) => key.startsWith(p));
}

/** The key a command touches (EVAL: its first KEYS entry, or the script for a keyless batch). */
export function keyOf(args: (string | number)[]): string {
  const cmd = String(args[0] ?? "").toUpperCase();
  if (cmd === "EVAL" || cmd === "EVALSHA") return Number(args[2]) > 0 ? String(args[3] ?? "") : "eval:batch";
  if (cmd === "PING") return "ping";
  return String(args[1] ?? "");
}

/** A short label for telemetry: the first two key segments, ids stripped. */
export function prefixOf(key: string): string {
  return key
    .split(":")
    .slice(0, 2)
    .map((s) => (/[0-9a-f]{8,}|\d{4,}/i.test(s) ? "*" : s))
    .join(":")
    .slice(0, 40);
}

let pending = 0;
let lastFlush = Date.now();
let flushing = false;
let dayTotal = 0;
let monthTotal = 0;
const prefixes = new Map<string, number>();

export function noteCommand(args: (string | number)[], n = 1): void {
  pending += n;
  const p = prefixOf(keyOf(args));
  prefixes.set(p, (prefixes.get(p) ?? 0) + n);
  if (prefixes.size > 300) prefixes.clear();
}

export function kvMode(): KvMode {
  if (dayTotal >= DAY_HARD || monthTotal >= MONTH_HARD) return "essential";
  if (dayTotal >= DAY_SOFT || monthTotal >= MONTH_SOFT) return "shed";
  return "normal";
}

/** Should a command on this key be refused locally (never sent)? */
export function refuseCommand(args: (string | number)[]): boolean {
  if (kvMode() !== "essential") return false;
  if (String(args[0] ?? "").toUpperCase() === "PING") return false;
  return !isEssentialKey(keyOf(args));
}

const FLUSH_LUA = `
local m = redis.call('INCRBY', KEYS[1], ARGV[1])
local d = redis.call('INCRBY', KEYS[2], ARGV[1])
if m == tonumber(ARGV[1]) then redis.call('EXPIRE', KEYS[1], 3024000) end
if d == tonumber(ARGV[1]) then redis.call('EXPIRE', KEYS[2], 172800) end
return {m, d}
`;

/**
 * Called after each counted command. Sends the pending count when due; the
 * sender is the caller's own raw command function so this file stays free of
 * transport code. Never throws and never blocks the caller's command.
 */
export function maybeFlush(send: (args: (string | number)[]) => Promise<unknown>, now = Date.now()): void {
  if (flushing || pending === 0) return;
  if (pending < FLUSH_AT && now - lastFlush < FLUSH_MS) return;
  flushing = true;
  const n = pending;
  pending = 0;
  lastFlush = now;
  const iso = new Date(now).toISOString();
  const month = `kvb:m:${iso.slice(0, 7)}`;
  const day = `kvb:d:${iso.slice(0, 10)}`;
  const top = [...prefixes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  prefixes.clear();
  send(["EVAL", FLUSH_LUA, 2, month, day, n])
    .then((r) => {
      if (Array.isArray(r) && r.length === 2) {
        monthTotal = Number(r[0]) || monthTotal;
        dayTotal = Number(r[1]) || dayTotal;
      }
      console.log(
        `[kv-usage] month=${monthTotal} day=${dayTotal} mode=${kvMode()} this-flush=${n} top=${top.map(([k, v]) => `${k}=${v}`).join(",")}`,
      );
    })
    .catch(() => {
      pending += n; // try again next time
    })
    .finally(() => {
      flushing = false;
    });
}

export function kvBudgetSnapshot() {
  return { mode: kvMode(), dayTotal, monthTotal, pending, DAY_SOFT, DAY_HARD, MONTH_SOFT, MONTH_HARD };
}

export const __test = {
  reset(day = 0, month = 0) {
    dayTotal = day;
    monthTotal = month;
    pending = 0;
    lastFlush = Date.now();
    flushing = false;
    prefixes.clear();
  },
};
