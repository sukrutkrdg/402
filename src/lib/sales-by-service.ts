/**
 * Sales by service, per day and all time — the figures behind the /stats chart.
 *
 * The settlement log keeps only the newest 1,000 rows, so it cannot answer
 * "what sold this month" for long. These hashes can: one per UTC day (kept 400
 * days), one per month and one all-time, each field `${service}|n|${x|o}` (calls)
 * or `${service}|u|${x|o}` (revenue in 1/10,000 USD), x = external, o = ours.
 *
 * Written once per SETTLED payment (never on an unpaid request), in one
 * pipeline round trip. Keys start with "settlement" so the KV budget keeps them
 * even in essential mode: a sale is money and is always recorded.
 */

import "server-only";
import { kvHGetAll, kvPipeline } from "./kv";

export const DAY_TTL = 400 * 86400;
const dayKey = (d: string) => `settlement:agg:d:${d}`;
const monthKey = (m: string) => `settlement:agg:m:${m}`;
const ALL = "settlement:agg:all";
export const SINCE_KEY = "settlement:agg:since";

/** "$0.03" -> 300 (1/10,000 USD). Pure. */
export function priceUnits(price: string): number {
  const n = Number(String(price).replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 10000) : 0;
}

/** The HINCRBY commands for one sale. Pure, exported for tests. */
export function saleCommands(at: string, service: string, price: string, ours: boolean): (string | number)[][] {
  const day = at.slice(0, 10);
  const tag = ours ? "o" : "x";
  const units = priceUnits(price);
  const cmds: (string | number)[][] = [];
  for (const k of [dayKey(day), monthKey(day.slice(0, 7)), ALL]) {
    cmds.push(["HINCRBY", k, `${service}|n|${tag}`, 1]);
    if (units) cmds.push(["HINCRBY", k, `${service}|u|${tag}`, units]);
  }
  cmds.push(["EXPIRE", dayKey(day), DAY_TTL]);
  // First aggregate write marks the cut-over: settlement-log rows before it are
  // what the one-time backfill counts, so nothing is counted twice.
  cmds.push(["SET", SINCE_KEY, at, "NX"]);
  return cmds;
}

export async function recordSale(at: string, service: string, price: string, ours: boolean): Promise<void> {
  try {
    await kvPipeline(saleCommands(at, service, price, ours));
  } catch {
    /* best-effort: a missed tally never costs a payment */
  }
}

export interface ServiceSales {
  service: string;
  calls: number;
  usd: number;
}

/** Fold hash fields into per-service totals. Pure. */
export function foldSales(hashes: Record<string, number>[], includeOurs: boolean): ServiceSales[] {
  const by = new Map<string, ServiceSales>();
  for (const h of hashes) {
    for (const [field, v] of Object.entries(h)) {
      const [service, kind, tag] = field.split("|");
      if (!service || (tag === "o" && !includeOurs)) continue;
      const row = by.get(service) ?? { service, calls: 0, usd: 0 };
      if (kind === "n") row.calls += v;
      else if (kind === "u") row.usd += v / 10000;
      by.set(service, row);
    }
  }
  return [...by.values()]
    .map((r) => ({ ...r, usd: +r.usd.toFixed(4) }))
    .sort((a, b) => b.calls - a.calls || b.usd - a.usd);
}

export function lastDays(n: number, now = new Date()): string[] {
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) out.push(new Date(now.getTime() - i * 86400_000).toISOString().slice(0, 10));
  return out;
}

export async function readDays(days: string[]): Promise<Record<string, number>[]> {
  return Promise.all(days.map((d) => kvHGetAll(dayKey(d)).catch(() => ({}))));
}
export async function readAll(): Promise<Record<string, number>> {
  return kvHGetAll(ALL).catch(() => ({}));
}
