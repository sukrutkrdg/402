/**
 * What the CDP x402 Bazaar discovery index says about us, against what we serve.
 *
 * Five failure modes have all bitten us in production and none is visible from
 * our own catalog:
 *
 *  1. `missing` — a service is in our catalog but absent from discovery, so no
 *     agent browsing the Bazaar can find it. A single settled payment re-seeds it.
 *  2. `stalePrice` — discovery still advertises the price the resource had when it
 *     was last settled. Raise a price and the index keeps quoting the old one, so an
 *     agent that reads the catalog signs for too little and its payment is rejected.
 *     Discovery records only refresh on a *new* settlement, never on redeploy.
 *  3. `staleNetworks` — the same freeze, applied to the chain list. Polygon was
 *     added to `accepts` on 2026-08-30; on 2026-09-03 only 7 of 67 indexed rows
 *     advertised it, and those 7 were exactly the ones settled after the deploy.
 *     A chain nobody can see is a chain nobody can choose, so the measurement
 *     asking whether anyone paid on Polygon was reading a catalogue that had
 *     never offered it to 90% of its callers.
 *  4. `expiringSoon` — the catalog evicts a resource 30 days after its stored
 *     `lastCalledAt`, on a daily conveyor. A row nobody has paid for in 30 days
 *     leaves on its own, whatever we serve.
 *  5. `outdated` — the same freeze, applied to the name, the description and the
 *     example answer, which are what a searching agent reads and ranks.
 *
 * Fix for all five is the same: one paid call per affected service (cron/index-all).
 *
 * This lives in lib rather than in the route because two callers need it and
 * they must not drift: the owner-only route renders it, and cron/index-gap
 * raises an incident from it. A second implementation is how the two payment
 * rails came to quote different prices once already.
 *
 * WHY THIS READS THE SELLER LIST
 * ------------------------------
 * It first paged the whole catalogue (x402-foundation/x402#3045: a stride that
 * does not match the page size skips rows, and healthy rows read as absent).
 * Then it asked one `search?payTo=` question per service. That stopped working
 * as the catalogue grew: on 2027-01-01, with 289 services, Coinbase answered 177
 * of 378 requests with 429, so 88 services stayed unchecked. Such a run ends as
 * `degraded`, and index-gap then reports nothing by design: four services that had
 * never been in the index were never handed to the keepalive.
 *
 * `merchant?payTo=` lists exactly our own rows, 100 to a page, with a total: three
 * requests instead of 289. The total is what makes a page that went missing
 * visible, so a partial read is still never mistaken for a delisting.
 */

import "server-only";
import { ALL_NETWORKS } from "./config";
import { SERVICES } from "./services";
import { challengeDescription } from "./challenge-descriptions";
import { staticOutputExample } from "./discovery-examples";

const MERCHANT = "https://api.cdp.coinbase.com/platform/v2/x402/discovery/merchant";
const PAGE = 100;
/** Far above what we list. Only stops a server that never ends its pages. */
const MAX_PAGES = 30;
/**
 * Days from stored `lastCalledAt` to eviction. Established on the thread from
 * one night of natural tape (42 of 42 unexplained-free) and then from a
 * pre-registered prediction of 23 routes scored 22 hit / 1 censored / 0 miss,
 * with origin-side probes confirming the sellers were still serving. Our
 * keepalive cron re-settles at 21 days, comfortably inside it.
 */
export const EVICTION_DAYS = 30;

/**
 * How close to eviction a listing must be before it is worth waking someone.
 *
 * NOT the same as the reporting threshold. `expiringSoon` collects everything
 * within 10 days so the number is visible in the health JSON; this is the point
 * at which the daily keepalive has demonstrably failed to reach it. The two must
 * stay apart, because the refresh cycle (21-day freshness key, 30-day eviction)
 * parks every healthy service at 9 days remaining once per cycle.
 */
export const EXPIRING_ALERT_DAYS = 5;

interface DiscoveryAccept {
  amount?: string;
  network?: string;
  payTo?: string;
  asset?: string;
}
interface DiscoveryResource {
  resource?: string;
  url?: string;
  lastUpdated?: string;
  accepts?: DiscoveryAccept[];
  quality?: { lastCalledAt?: string; l30DaysTotalCalls?: number; l30DaysUniquePayers?: number };
  description?: string;
  serviceName?: string;
  extensions?: { bazaar?: { info?: { output?: { example?: unknown } } } };
}
interface Row {
  lastUpdated: string;
  accept: DiscoveryAccept;
  /**
   * EVERY network the index advertises for this resource, not just the first
   * accept's. A row can quote the right price on the wrong set of chains, and
   * only the whole list shows it.
   */
  networks: string[];
  lastCalledAt: string | null;
  calls30d: number | null;
  description?: string;
  serviceName?: string;
  hasExample: boolean;
}

/** "$0.03" → 30000 (USDC has 6 decimals). Null when unparseable. */
function priceToMicro(price: string): number | null {
  const n = Number(String(price).replace(/[$,\s]/g, ""));
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 1e6);
}

const microToUsd = (micro: number) => Number((micro / 1e6).toFixed(6));

/** One page of our own rows. Null means we could not ask, which is never the same as an empty answer. */
async function page(payTo: string, offset: number): Promise<{ rows: DiscoveryResource[]; total: number | null } | null> {
  const url = `${MERCHANT}?payTo=${encodeURIComponent(payTo)}&limit=${PAGE}&offset=${offset}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((res) => setTimeout(res, 500 * attempt));
    try {
      const r = await fetch(url, { headers: { accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(10_000) });
      if (r.ok) {
        const j = (await r.json()) as { resources?: DiscoveryResource[]; pagination?: { total?: number } };
        return { rows: j.resources ?? [], total: typeof j.pagination?.total === "number" ? j.pagination.total : null };
      }
    } catch {
      /* transport: try again */
    }
  }
  return null;
}

/** Every row the index holds for `payTo`, and whether that is really all of them. */
async function ownRows(payTo: string): Promise<{ rows: DiscoveryResource[]; complete: boolean; queries: number }> {
  const byUrl = new Map<string, DiscoveryResource>();
  let queries = 0;
  let total: number | null = null;
  for (let p = 0; p < MAX_PAGES; p++) {
    const got = await page(payTo, p * PAGE);
    queries++;
    if (!got) return { rows: [...byUrl.values()], complete: false, queries };
    for (const r of got.rows) byUrl.set(r.resource ?? r.url ?? "", r);
    total = got.total ?? total;
    if (got.rows.length < PAGE) {
      return { rows: [...byUrl.values()], complete: total === null || byUrl.size >= total, queries };
    }
  }
  return { rows: [...byUrl.values()], complete: false, queries };
}

export interface IndexHealth {
  checkedAt: string;
  method: string;
  queries: number;
  catalog: number;
  indexedSeen: number;
  uncheckedCount: number;
  unchecked?: string[];
  degraded: boolean;
  missingCount: number;
  stalePriceCount: number;
  underQuotedCount: number;
  staleNetworksCount: number;
  expiringSoonCount: number;
  outdatedCount: number;
  serve: string[];
  reseedCount: number;
  reseedCostUsd: number;
  missing: Array<{ id: string; price: string; hidden?: boolean }>;
  stalePrice: Array<{ id: string; indexedUsd: number | null; liveUsd: number | null; lastUpdated: string; underQuoted: boolean }>;
  staleNetworks: Array<{ id: string; indexed: string[]; missingNetworks: string[]; lastUpdated: string }>;
  expiringSoon: Array<{ id: string; lastCalledAt: string; evictsAt: string; daysLeft: number }>;
  wrongPayTo: Array<{ id: string; indexedPayTo: string }>;
  /** Listed with a text we no longer publish, or without the example answer we do publish. */
  outdated: Array<{ id: string; why: string[]; lastUpdated: string }>;
  /** When the index last saw a payment for each row it holds. This is what its 30 days count from. */
  settledAt: Record<string, string>;
  orphansSeen: string[];
  note: string;
}

export async function checkIndexHealth(payTo: string, siteUrl: string): Promise<IndexHealth> {
  /**
   * Only what we actually sell.
   *
   * This read `SERVICES` unfiltered, so a hidden service was measured as one
   * that ought to be in discovery and reported as missing from it — forever,
   * because a hidden service is never settled and therefore never indexed. On
   * 2026-09-10, hiding `company-search` (its upstream started demanding a key)
   * immediately raised a permanent "absent from discovery — no agent can find
   * them" incident about a service deliberately withdrawn from sale.
   *
   * It had not bitten before only by luck: the other two hideable services key
   * off `s3Config()`, which is set in production, so the hidden set was empty
   * there. The same pool `cron/index-all` spends against is the right one to
   * measure, and it is the definition of "should be findable".
   */
  const catalogue = SERVICES.filter((s) => !s.hidden);
  const host = new URL(siteUrl).host; // e.g. 402.com.tr
  const prefix = `${siteUrl}/api/x402/`;
  const idOf = (resource: string): string =>
    resource.startsWith(prefix)
      ? resource.slice(prefix.length).split("?")[0]
      : (resource.match(/\/api\/x402\/([\w-]+)/)?.[1] ?? "");

  // Newest record per service id.
  const seen = new Map<string, Row>();
  const absorb = (rows: DiscoveryResource[]) => {
    for (const it of rows) {
      const resource = it.resource ?? it.url ?? "";
      if (typeof resource !== "string" || !resource.includes(host)) continue;
      const id = idOf(resource);
      if (!id) continue;
      const lastUpdated = it.lastUpdated ?? "";
      const prev = seen.get(id);
      if (!prev || lastUpdated > prev.lastUpdated) {
        seen.set(id, {
          lastUpdated,
          accept: (it.accepts ?? [])[0] ?? {},
          networks: (it.accepts ?? []).map((a) => a.network).filter((n): n is string => Boolean(n)),
          lastCalledAt: it.quality?.lastCalledAt ?? null,
          calls30d: it.quality?.l30DaysTotalCalls ?? null,
          description: it.description,
          serviceName: it.serviceName,
          hasExample: it.extensions?.bazaar?.info?.output?.example !== undefined,
        });
      }
    }
  };

  const { rows, complete, queries } = await ownRows(payTo);
  absorb(rows);
  // A page that did not arrive tells us nothing about the services on it. Letting
  // them fall through to `missing` would report an outage as a delisting and send
  // the cron out to pay for a re-seed nothing needed.
  const unchecked = complete ? [] : catalogue.filter((s) => !seen.has(s.id)).map((s) => s.id);
  const uncheckedSet = new Set(unchecked);
  const now = Date.now();

  const missing: IndexHealth["missing"] = [];
  const stalePrice: IndexHealth["stalePrice"] = [];
  const wrongPayTo: IndexHealth["wrongPayTo"] = [];
  const expiringSoon: IndexHealth["expiringSoon"] = [];
  const staleNetworks: IndexHealth["staleNetworks"] = [];
  const outdated: IndexHealth["outdated"] = [];

  for (const s of catalogue) {
    const rec = seen.get(s.id);
    if (!rec) {
      // Only call it missing if we read the whole list.
      if (!uncheckedSet.has(s.id)) {
        missing.push({ id: s.id, price: s.price, ...(s.hidden ? { hidden: true } : {}) });
      }
      continue;
    }
    // Credit packs have no single price: the index shows the pack that was bought last.
    const liveMicro = s.id === "buy-credits" ? null : priceToMicro(s.price);
    const idxMicro = rec.accept.amount ? Number(rec.accept.amount) : null;
    if (liveMicro !== null && idxMicro !== null && idxMicro !== liveMicro) {
      stalePrice.push({
        id: s.id,
        indexedUsd: microToUsd(idxMicro),
        liveUsd: microToUsd(liveMicro),
        lastUpdated: rec.lastUpdated,
        // The one that actually breaks purchases: index quotes less than we charge,
        // so a catalog-driven agent signs for too little and gets rejected.
        underQuoted: idxMicro < liveMicro,
      });
    }
    const indexedPayTo = rec.accept.payTo?.toLowerCase();
    if (indexedPayTo && indexedPayTo !== payTo.toLowerCase()) {
      wrongPayTo.push({ id: s.id, indexedPayTo });
    }
    // Only flag chains we serve but the index does not advertise. An extra
    // network in the index is not a fault we can act on here — dropping support
    // is the deliberate case, and it clears itself on the next settlement.
    const absent = ALL_NETWORKS.filter((n) => !rec.networks.includes(n));
    if (rec.networks.length > 0 && absent.length > 0) {
      staleNetworks.push({ id: s.id, indexed: rec.networks, missingNetworks: absent, lastUpdated: rec.lastUpdated });
    }
    // What a searching agent reads, against what we publish today. The index keeps
    // the text of the last settlement, and our own fingerprint record cannot show
    // this for a service that has no record yet.
    const why = [
      ...(rec.description !== undefined && rec.description !== challengeDescription(s) ? ["description"] : []),
      ...(rec.serviceName !== undefined && rec.serviceName !== s.name ? ["name"] : []),
      ...(!rec.hasExample && staticOutputExample(s.id) ? ["example"] : []),
      ...(liveMicro !== null && idxMicro !== null && idxMicro !== liveMicro ? ["price"] : []),
    ];
    if (why.length) outdated.push({ id: s.id, why, lastUpdated: rec.lastUpdated });
    if (rec.lastCalledAt) {
      const evicts = Date.parse(rec.lastCalledAt) + EVICTION_DAYS * 86400_000;
      const daysLeft = Math.floor((evicts - now) / 86400_000);
      if (Number.isFinite(daysLeft) && daysLeft <= 10) {
        expiringSoon.push({ id: s.id, lastCalledAt: rec.lastCalledAt, evictsAt: new Date(evicts).toISOString(), daysLeft });
      }
    }
  }

  // Indexed under our host but not in the catalog (renamed / retired ids).
  const orphansSeen = [...seen.keys()].filter((id) => !catalogue.some((s) => s.id === id));

  // One settlement fixes every one of these for a given service, so a service
  // that is both mispriced and on the wrong chains must be counted once.
  const needsReseed = [...new Set([...missing, ...stalePrice, ...staleNetworks].map((r) => r.id))];
  const reseedCostUsd = Number(
    needsReseed
      .reduce((sum, id) => {
        const svc = SERVICES.find((s) => s.id === id);
        return sum + (svc ? (priceToMicro(svc.price) ?? 0) / 1e6 : 0);
      }, 0)
      .toFixed(4),
  );

  return {
    checkedAt: new Date().toISOString(),
    method: "discovery/merchant?payTo, every row we have, 100 per page",
    queries,
    catalog: catalogue.length,
    indexedSeen: seen.size,
    // Non-empty means the counts below are a floor: these services were not
    // answered for, and none of them is being called missing on that basis.
    uncheckedCount: unchecked.length,
    ...(unchecked.length > 0 ? { unchecked } : {}),
    degraded: unchecked.length > 0,
    missingCount: missing.length,
    stalePriceCount: stalePrice.length,
    underQuotedCount: stalePrice.filter((r) => r.underQuoted).length,
    staleNetworksCount: staleNetworks.length,
    expiringSoonCount: expiringSoon.length,
    outdatedCount: outdated.length,
    serve: ALL_NETWORKS,
    reseedCount: needsReseed.length,
    reseedCostUsd, // one paid call per affected service fixes all three
    missing,
    stalePrice: stalePrice.sort((a, b) => (a.id < b.id ? -1 : 1)),
    staleNetworks: staleNetworks.sort((a, b) => (a.id < b.id ? -1 : 1)),
    expiringSoon: expiringSoon.sort((a, b) => a.daysLeft - b.daysLeft),
    wrongPayTo,
    outdated: outdated.sort((a, b) => (a.id < b.id ? -1 : 1)),
    settledAt: Object.fromEntries([...seen].flatMap(([id, r]) => (r.lastCalledAt ? [[id, r.lastCalledAt]] : []))),
    orphansSeen,
    note:
      "Discovery records refresh only on a new successful settlement. After a price change, " +
      `re-settle the service once or the index keeps quoting the old amount. The same is true of ` +
      "the chain list: a network added to `accepts` reaches the index one settlement at a time, so " +
      "until then an agent reading the catalogue cannot choose it — which makes any 'nobody paid on " +
      `chain X' measurement meaningless while staleNetworks is non-empty. Eviction runs at ` +
      `lastCalledAt + ${EVICTION_DAYS}d on a daily conveyor, so anything in expiringSoon needs a ` +
      "settlement before its evictsAt or it leaves the index on its own.",
  };
}

/**
 * The subset that needs a human, and the reason it does.
 *
 * Deliberately NOT every non-zero count. `staleNetworks` sits at 125 today
 * because Polygon reaches the index one settlement at a time and the keepalive
 * cron works through it over three weeks — alerting on that would page daily
 * about a backlog that is already draining itself, and an alert that fires every
 * morning becomes a filter rule before it becomes an action.
 *
 * `degraded` is excluded for the opposite reason: when queries failed we do not
 * know what is wrong, and "we could not look" is not a finding.
 */
/**
 * What the reported problems cost to repair — and only those.
 *
 * `reseedCount`/`reseedCostUsd` count missing ∪ stalePrice ∪ staleNetworks,
 * which is the right figure for "bring the whole index up to date" and the
 * wrong one to put next to an alert. `staleNetworks` is deliberately never
 * alerted on (it drains itself one settlement at a time), yet it dominates the
 * total: on 2026-09-05 the alert reported ten services about to evict and then
 * quoted 119 services and $10.23 — pricing a backlog nobody was being asked to
 * clear, twelve times the actual repair. An operator who acts on that figure
 * overspends; one who dismisses it as overblown misses the ten.
 *
 * So this prices exactly the set `indexHealthProblems` reports.
 */
export function indexHealthRepair(h: IndexHealth): { count: number; costUsd: number } {
  const ids = new Set<string>([
    ...h.missing.map((r) => r.id),
    ...h.stalePrice.filter((r) => r.underQuoted).map((r) => r.id),
    ...h.wrongPayTo.map((r) => r.id),
    // Only the ones actually alerted on — see EXPIRING_ALERT_DAYS. Pricing every
    // row within 10 days would re-create the overstatement this function exists
    // to remove, one layer down.
    ...h.expiringSoon.filter((r) => r.daysLeft <= EXPIRING_ALERT_DAYS).map((r) => r.id),
  ]);
  const costUsd = Number(
    [...ids]
      .reduce((sum, id) => {
        const svc = SERVICES.find((s) => s.id === id);
        return sum + (svc ? (priceToMicro(svc.price) ?? 0) / 1e6 : 0);
      }, 0)
      .toFixed(4),
  );
  return { count: ids.size, costUsd };
}

export function indexHealthProblems(h: IndexHealth): string[] {
  const problems: string[] = [];
  if (h.missingCount > 0) {
    problems.push(
      `${h.missingCount} service(s) absent from discovery — no agent browsing the Bazaar can find them: ${h.missing.map((m) => m.id).join(", ")}`,
    );
  }
  if (h.underQuotedCount > 0) {
    const under = h.stalePrice.filter((r) => r.underQuoted);
    problems.push(
      `${under.length} service(s) quoted BELOW what we charge, so a catalogue-driven agent signs for too little and its payment is rejected: ${under.map((r) => `${r.id} (index $${r.indexedUsd}, live $${r.liveUsd})`).join(", ")}`,
    );
  }
  if (h.wrongPayTo.length > 0) {
    problems.push(`${h.wrongPayTo.length} row(s) advertise a payTo that is not ours: ${h.wrongPayTo.map((r) => r.id).join(", ")}`);
  }
  // Reported at 10 days, alerted at 5 — and the gap between those two numbers is
  // the whole point.
  //
  // A service re-settles when its freshness key expires at 21 days, against a
  // 30-day eviction window, so a perfectly healthy service sits at 9 days
  // remaining every time its turn comes round. At a 10-day threshold the alert
  // therefore fires every single morning for endpoints that are working exactly
  // as designed — which is the failure alert-owner.ts warns about in its own
  // header: something that pages daily becomes a filter rule, and the next real
  // alert is invisible behind it. On 2026-09-07 it reported 24 services and a
  // $0.94 repair for a conveyor that was not actually behind.
  //
  // Below 5 days the conveyor has demonstrably failed to reach it: the run has a
  // 12-service budget against roughly 7 due per day, so anything still unsettled
  // four cycles later is a real fault, not a phase of the cycle.
  const urgent = h.expiringSoon.filter((r) => r.daysLeft <= EXPIRING_ALERT_DAYS);
  if (urgent.length > 0) {
    problems.push(
      `${urgent.length} row(s) leave the index within ${EXPIRING_ALERT_DAYS} days unless re-settled: ${urgent.map((r) => `${r.id} (${r.daysLeft}d)`).join(", ")}`,
    );
  }
  return problems;
}
