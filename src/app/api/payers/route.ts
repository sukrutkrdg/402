/**
 * Paying wallets for a given day — OWNER ONLY (STATS_TOKEN gated).
 *
 * Reads the authoritative on-chain record: USDC Transfer events INTO the seller
 * wallet on the chosen date (CDP SQL over base.events), aggregated by payer
 * address so the owner can pick a date and see exactly which agent wallets bought,
 * how much, how many times, and drill into each transaction. Enriched with the
 * "first service this wallet bought" from our own usage log (keyed by the same
 * source hash we already record) so a wallet row tells a small story, not just a
 * number.
 */

import { NextRequest, NextResponse } from "next/server";
import { getConfig, USDC_BASE } from "@/lib/config";
import { safeEqual } from "@/lib/secure";
import { cdpSql } from "@/lib/covalent";
import { kvGet } from "@/lib/kv";
import { srcHash, getPayerServices } from "@/lib/usage";
import { SERVICES } from "@/lib/services";
import { getBuyerAddress } from "@/lib/x402-client";
import { externalByChain } from "@/lib/keepalive-economics";
import { classifyPayer } from "@/lib/address-poisoning";
import { chainLabel, explorerAddress, explorerTx, listSettlements, nonBaseSettlementsOn, priceUsd } from "@/lib/settlement-log";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

interface EventRow {
  block_timestamp?: string;
  transaction_hash?: string;
  parameters?: { from?: string; to?: string; value?: string };
}

const isYmd = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const nextDay = (ymd: string) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

export async function GET(req: NextRequest) {
  const cfg = getConfig();
  const provided = req.headers.get("x-stats-token") || "";
  if (!cfg.statsToken) {
    return NextResponse.json({ error: "Locked. Set STATS_TOKEN to enable." }, { status: 503 });
  }
  if (!safeEqual(provided, cfg.statsToken)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!cfg.payTo) {
    return NextResponse.json({ error: "PAY_TO_ADDRESS not configured." }, { status: 503 });
  }

  const url = new URL(req.url);
  const date = (url.searchParams.get("date") || new Date().toISOString().slice(0, 10)).trim();
  if (!isYmd(date)) {
    return NextResponse.json({ error: "Pass date=YYYY-MM-DD." }, { status: 400 });
  }
  const payTo = cfg.payTo.toLowerCase();
  const usdc = USDC_BASE.toLowerCase();

  /**
   * Every wallet that is us — the configured list, plus the buyer, derived.
   *
   * `getBuyerAddress()` reads the key the keepalive actually signs with, so this
   * cannot drift from reality the way a list does. Returns undefined when no
   * buyer key is configured, which is the correct answer for a deployment that
   * never settles its own payments.
   */
  const ourWallets = new Set(cfg.ownWallets.map((w) => w.toLowerCase()));
  const buyer = getBuyerAddress();
  if (buyer) ourWallets.add(buyer.toLowerCase());

  // USDC transfers INTO the seller wallet on this UTC day. parameters are Variants,
  // so both the address filter and the value need toString() before comparison/cast.
  const rows = await cdpSql<EventRow>(
    `SELECT block_timestamp, transaction_hash, parameters
     FROM base.events
     WHERE address = '${usdc}'
       AND event_signature = 'Transfer(address,address,uint256)'
       AND lower(toString(parameters['to'])) = '${payTo}'
       AND block_timestamp >= '${date} 00:00:00'
       AND block_timestamp < '${nextDay(date)} 00:00:00'
     ORDER BY block_timestamp DESC
     LIMIT 1000`,
  );

  if (rows === null) {
    return NextResponse.json(
      { date, available: false, note: "On-chain payer data needs CDP SQL (CDP_API_KEY_ID/SECRET). Falling back to the live revenue reader on /stats." },
      { status: 200 },
    );
  }

  const nameById = Object.fromEntries(SERVICES.map((s) => [s.id, s.name]));
  const toUsdc = (raw: string) => {
    try {
      // All 6 USDC decimals: our prices start at $0.001, so rounding to cents loses whole sales.
      return Number(BigInt(raw || "0")) / 1e6;
    } catch {
      return 0;
    }
  };

  interface Wallet {
    wallet: string;
    txCount: number;
    totalUsdc: number;
    microTotal: bigint;
    firstAt: string | null;
    lastAt: string | null;
    chain: string;
    walletUrl: string;
    txs: { txHash: string | null; usdc: number; at: string | null; url?: string; service?: string }[];
  }
  const byWallet = new Map<string, Wallet>();
  let totalUsdc = 0;

  for (const r of rows) {
    const from = (r.parameters?.from ?? "").toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(from)) continue;
    const usd = toUsdc(r.parameters?.value ?? "0");
    let micro = 0n;
    try {
      micro = BigInt(r.parameters?.value ?? "0");
    } catch {
      /* ignore */
    }
    totalUsdc += usd;
    const at = r.block_timestamp ?? null;
    const w =
      byWallet.get(from) ??
      ({ wallet: from, txCount: 0, totalUsdc: 0, microTotal: 0n, firstAt: at, lastAt: at, chain: "base", walletUrl: `https://basescan.org/address/${from}#tokentxns`, txs: [] } as Wallet);
    w.txCount += 1;
    w.microTotal += micro;
    w.totalUsdc = +(w.totalUsdc + usd).toFixed(6);
    if (at && (!w.lastAt || at > w.lastAt)) w.lastAt = at;
    if (at && (!w.firstAt || at < w.firstAt)) w.firstAt = at;
    if (w.txs.length < 50) w.txs.push({ txHash: r.parameters ? r.transaction_hash ?? null : null, usdc: usd, at });
    byWallet.set(from, w);
  }

  // Enrich each wallet with what it bought: the service that pulled it in, and
  // the full tally per service. Both come from our usage log, keyed by the same
  // hash of the lowercased address the paid path records. Best-effort — a
  // missing tally must never cost us the on-chain row it belongs to.
  // Known = ours plus every wallet that sent a real amount today, so a vanity
  // look-alike of either is caught. Dust and look-alikes skip the KV enrichment.
  // Only a wallet that sent MORE counts as the one being imitated: otherwise a poisoner who
  // sends a tenth of a cent takes the real customer out with it. A wallet whose x402 payment we
  // settled is a customer whatever its address looks like.
  const allLog = await listSettlements(1000);
  const settledPayers = new Set(allLog.map((s) => s.payer.toLowerCase()));
  const totals = [...byWallet.values()].map((w) => ({ wallet: w.wallet, micro: w.microTotal }));
  const ignored: { wallet: string; txCount: number; reason: string; imitates?: string }[] = [];
  for (const w of [...byWallet.values()]) {
    if (ourWallets.has(w.wallet) || settledPayers.has(w.wallet)) continue;
    const bigger = totals.filter((t) => t.micro > w.microTotal && t.micro >= 1000n).map((t) => t.wallet);
    const v = classifyPayer(w.wallet, w.microTotal, [...ourWallets, ...bigger]);
    if (v.spoof) {
      ignored.push({ wallet: w.wallet, txCount: w.txCount, reason: v.reason!, imitates: v.imitates });
      byWallet.delete(w.wallet);
    }
  }

  // Solana and Arbitrum settlements never reach the Base CDP index above. Our
  // own settlement log has them (payer, service, price, tx), so add that day's
  // rows here; otherwise a Solana agent shows in "who bought what" but not as a
  // paying wallet. These are settled x402 payments, not raw transfers, so the
  // dust/look-alike filter above does not apply. Solana addresses are
  // case-sensitive base58: keep them as recorded.
  const logServices = new Map<string, Map<string, number>>();
  // All-time settled calls per payer from the log, so a wallet whose KV tally was
  // lost (or never written) still shows the calls we can prove, instead of 0.
  const logCalls = new Map<string, number>();
  for (const r of allLog) {
    const k = r.payer.startsWith("0x") ? r.payer.toLowerCase() : r.payer;
    logCalls.set(k, (logCalls.get(k) ?? 0) + 1);
  }
  for (const r of nonBaseSettlementsOn(allLog, date)) {
    const evm = r.payer.startsWith("0x");
    const key = evm ? r.payer.toLowerCase() : r.payer;
    const chain = chainLabel(r.network);
    const id = `${chain}:${key}`;
    const usd = priceUsd(r.price);
    totalUsdc += usd;
    const w =
      byWallet.get(id) ??
      ({ wallet: key, txCount: 0, totalUsdc: 0, microTotal: 0n, firstAt: r.at, lastAt: r.at, chain, walletUrl: explorerAddress(r.network, key), txs: [] } as Wallet);
    w.txCount += 1;
    w.totalUsdc = +(w.totalUsdc + usd).toFixed(6);
    if (!w.lastAt || r.at > w.lastAt) w.lastAt = r.at;
    if (!w.firstAt || r.at < w.firstAt) w.firstAt = r.at;
    if (w.txs.length < 50) w.txs.push({ txHash: r.tx, usdc: usd, at: r.at, url: explorerTx(r.network, r.tx), service: r.serviceName });
    byWallet.set(id, w);
    const t = logServices.get(id) ?? new Map<string, number>();
    t.set(r.service, (t.get(r.service) ?? 0) + 1);
    logServices.set(id, t);
  }

  const wallets = await Promise.all(
    [...byWallet.values()]
      .sort((a, b) => b.totalUsdc - a.totalUsdc)
      .map(async (w) => {
        const fromLog = logServices.get(`${w.chain}:${w.wallet}`);
        if (fromLog) {
          const services = [...fromLog].map(([id, calls]) => ({ id, name: nameById[id] ?? id, calls })).sort((a, b) => b.calls - a.calls);
          const { microTotal: _mm, ...rest } = w;
          void _mm;
          return {
            ...rest,
            firstService: services[0]?.name ?? null,
            services,
            serviceCalls: Math.max(services.reduce((n, x) => n + x.calls, 0), logCalls.get(w.wallet) ?? 0),
            ours: ourWallets.has(w.wallet.toLowerCase()),
          };
        }
        const hash = srcHash(w.wallet.toLowerCase());
        let firstService: string | null = null;
        try {
          const svc = await kvGet(`usage:firstsvc:${hash}`);
          if (svc) firstService = nameById[svc] ?? svc;
        } catch {
          /* ignore */
        }
        const tally = await getPayerServices(hash);
        const services = Object.entries(tally)
          .map(([id, calls]) => ({ id, name: nameById[id] ?? id, calls }))
          .sort((a, b) => b.calls - a.calls);
        const { microTotal: _m, ...rest } = w;
        void _m;
        return {
          ...rest,
          firstService,
          services,
          serviceCalls: Math.max(services.reduce((n, s) => n + s.calls, 0), logCalls.get(w.wallet) ?? 0),
          ours: ourWallets.has(w.wallet.toLowerCase()),
        };
      }),
  );

  // Our own wallets settle on chain exactly like a customer's, so leaving them in
  // the headline makes our own testing read as demand. They are still returned,
  // just counted apart — hiding them entirely would be its own way of lying.
  //
  // Which is why the buyer is derived and not merely listed. OWN_WALLETS was set
  // and did not contain it, so the wallet that settles a dozen keepalive payments
  // every morning at 03:00 was counted as a customer — on 2026-09-16 it was 5 of
  // the day's 6 payments and $0.06 of the $0.09. That is the same mistake the
  // revenue scan made two days earlier in a different place: our own money read
  // back to us as demand. An env var someone has to remember is not a defence
  // against it; the key we sign payments with is.
  const ours = wallets.filter((w) => w.ours);
  const external = wallets.filter((w) => !w.ours);
  const sum = (list: typeof wallets, pick: (w: (typeof wallets)[number]) => number) =>
    +list.reduce((n, w) => n + pick(w), 0).toFixed(6);

  // Which rail external agents pay on (Base vs Solana), from the x402 counters.
  // Unlike the on-chain wallet figures above (Base USDC receipts only), this
  // captures Solana settlements too, which never show in the Base CDP index.
  const byChain = await externalByChain();

  return NextResponse.json({
    date,
    available: true,
    payTo: cfg.payTo,
    byChain,
    // Headline figures are EXTERNAL only — what someone else chose to pay for.
    walletCount: external.length,
    txCount: external.reduce((n, w) => n + w.txCount, 0),
    totalUsdc: sum(external, (w) => w.totalUsdc),
    /**
     * ALL-TIME paid calls attributed to a service for the wallets that paid on
     * this date — not calls made on this date. The tally behind it is keyed by
     * wallet with a 120-day window and has no day dimension, so it can exceed
     * this date's txCount (a wallet's earlier purchases) and can keep growing
     * after a past date is loaded. It also under-counts credit-token callers,
     * whose payer key is the token rather than a wallet.
     */
    paidCallCountAllTime: external.reduce((n, w) => n + w.serviceCalls, 0),
    wallets: external,
    ownWallets: {
      configured: ourWallets.size,
      walletCount: ours.length,
      txCount: ours.reduce((n, w) => n + w.txCount, 0),
      totalUsdc: sum(ours, (w) => w.totalUsdc),
      wallets: ours,
    },
    /** Dust and look-alike (address-poisoning) transfers: not purchases, never counted. */
    ignored,
    grossUsdc: +totalUsdc.toFixed(6),
    note: "Base: authoritative on-chain USDC receipts into the seller wallet for this UTC day (CDP-indexed). Other chains: settled x402 payments from our settlement log, each linked to its tx. Base figures include any direct transfers, not only x402 settlements. Headline totals exclude our own wallets (OWN_WALLETS, OWN_WALLETS_EXTRA, payTo, the keepalive buyer), reported under ownWallets, and dust or look-alike transfers (address poisoning), reported under ignored.",
  });
}
