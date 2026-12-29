/**
 * Revenue reader — your real income, straight from the chain.
 *
 * Real agent purchases are USDC transfers INTO your seller wallet (payTo). This
 * reads the last 24 hours of them by timestamp from CDP's onchain index, so the
 * window does not depend on how fast Base makes blocks: it used to be "4000
 * blocks", which was over two hours at 2 s a block and 13 minutes at 0.2 s. If
 * the index cannot be read it falls back to a short RPC log scan and says how
 * much time that really covers.
 */

import "server-only";
import { createPublicClient, parseAbiItem, getAddress, type Address } from "viem";
import { base } from "viem/chains";
import { getConfig, USDC_BASE } from "./config";
import { baseTransport } from "./base-transport";
import { cdpSql } from "./covalent";
import { kvGetMany, kvSet } from "./kv";
import { summarizeRevenue, windowLabel, type IncomingTransfer, type RevenuePayment } from "./revenue-summary";
import { getBuyerAddress } from "./x402-client";
import { keepaliveEconomics, type KeepaliveEconomics } from "./keepalive-economics";

const transferEvent = parseAbiItem(
  "event Transfer(address indexed from, address indexed to, uint256 value)",
);

export interface RevenueResult {
  payTo: string | null;
  /** The time the numbers cover, e.g. "24 hours". */
  window: string;
  count: number;
  /** Every USDC that arrived — what the chain says, not what was sold. */
  totalUsdc: string;
  /** What customers actually settled over x402. This is revenue. */
  settledUsdc?: string;
  settledCount?: number;
  /** Paid by our own wallets (keepalive, tests). */
  ownUsdc?: string;
  ownCount?: number;
  /** Arrived without anybody buying anything: bridges, refunds. */
  nonSettlementUsdc?: string;
  nonSettlementCount?: number;
  /** Discovery spend against what outsiders paid — see keepalive-economics.ts. */
  keepalive?: KeepaliveEconomics | null;
  payments: RevenuePayment[];
  rpcLimited?: boolean;
  note?: string;
  checkedAt: string;
}

const WINDOW_HOURS = 24;
const MAX_ROWS = 1000;
/** RPC fallback only: public nodes refuse wide log ranges. */
const FALLBACK_BLOCKS = 4000n;

interface EventRow {
  block_timestamp?: string;
  transaction_hash?: string;
  parameters?: { from?: string; value?: string };
}

const isoOf = (t: string) => {
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(t) ? t : `${t.replace(" ", "T")}Z`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

/** Newest first, or null when the index cannot be read. */
async function readIndex(payTo: string): Promise<IncomingTransfer[] | null> {
  const rows = await cdpSql<EventRow>(
    `SELECT block_timestamp, transaction_hash, parameters
     FROM base.events
     WHERE address = '${USDC_BASE.toLowerCase()}'
       AND event_signature = 'Transfer(address,address,uint256)'
       AND lower(toString(parameters['to'])) = '${payTo.toLowerCase()}'
       AND block_timestamp > now() - INTERVAL ${WINDOW_HOURS} HOUR
     ORDER BY block_timestamp DESC
     LIMIT ${MAX_ROWS}`,
  );
  if (!rows) return null;
  return rows.flatMap((r) =>
    r.transaction_hash && /^\d+$/.test(r.parameters?.value ?? "")
      ? [{ from: r.parameters?.from ?? "", micro: BigInt(r.parameters!.value!), txHash: r.transaction_hash, at: r.block_timestamp ? isoOf(r.block_timestamp) : null }]
      : [],
  );
}

export async function getRevenue(): Promise<RevenueResult> {
  const cfg = getConfig();
  const now = new Date().toISOString();
  if (!cfg.payTo) {
    return { payTo: null, window: "", count: 0, totalUsdc: "0", payments: [], note: "PAY_TO_ADDRESS not set", checkedAt: now };
  }
  const payTo = getAddress(cfg.payTo) as Address;
  const client = createPublicClient({ chain: base, transport: baseTransport(8000) });

  const readLogs = async () => {
    const head = await client.getBlock();
    const from = await client.getBlock({ blockNumber: head.number - FALLBACK_BLOCKS });
    const logs = await client.getLogs({
      address: USDC_BASE as Address,
      event: transferEvent,
      args: { to: payTo },
      fromBlock: from.number,
      toBlock: head.number,
    });
    return {
      window: windowLabel(Number(head.timestamp - from.timestamp) / 60),
      rows: logs.map((l): IncomingTransfer => ({ from: l.args.from ?? "", micro: l.args.value ?? 0n, txHash: l.transactionHash, at: null })).reverse(),
    };
  };

  let rows = await readIndex(payTo);
  let window = windowLabel(WINDOW_HOURS * 60);
  if (!rows) {
    try {
      // One retry: a transient hiccup shouldn't flip the dashboard to "rate-limited".
      const r = await readLogs().catch(async () => {
        await new Promise((res) => setTimeout(res, 500));
        return readLogs();
      });
      rows = r.rows;
      window = r.window;
    } catch {
      return {
        payTo,
        window: "",
        count: 0,
        totalUsdc: "0",
        payments: [],
        rpcLimited: true,
        note: "The chain could not be read this time. Full history is always on BaseScan.",
        checkedAt: now,
      };
    }
  }

  const buyer = getBuyerAddress();
  const own = [...cfg.ownWallets, ...(buyer ? [buyer] : [])];
  const methods = await classifyAll(client, [...new Set(rows.map((r) => r.txHash))] as `0x${string}`[]);

  return {
    payTo,
    window,
    ...summarizeRevenue(rows, methods, own),
    // What discovery costs against what it returns — see keepalive-economics.ts.
    keepalive: await keepaliveEconomics().catch(() => null),
    checkedAt: now,
  };
}

/**
 * Was this incoming USDC a sale, or did it just arrive?
 *
 * The scan above reads USDC `Transfer` logs where `to == payTo`, which is every
 * way money can reach the wallet — and it was counting all of it as revenue. On
 * 2026-09-14 the operator moved funds off Base through a relay bridge and the
 * dashboard reported $8.89 of income: 5 USDC they had sent themselves from our
 * own buyer wallet, and 3.89 the bridge's solver delivered by `transferFrom`.
 * Nobody had bought anything. The panel was not describing the business.
 *
 * The distinction is in the transaction, not the log. An x402 settlement is
 * EIP-3009: the payer signs an authorization and the facilitator submits it, so
 * the call is `transferWithAuthorization` / `receiveWithAuthorization`. Money
 * moved any other way — a plain `transfer` someone sent by hand, a
 * `transferFrom` a bridge or DEX pulled under an allowance — is a balance
 * change, not a sale.
 *
 * Verified against known settlements on 2026-09-14: the $1 credit pack, a $0.10
 * pre-trade-gate call and a $0.002 keepalive all carry 0xe3ee160e; the bridge
 * delivery carried 0x23b872dd and the manual transfer 0xa9059cbb.
 */
const X402_SELECTORS = new Set(["0xe3ee160e", "0xef55bec6"]);
const METHOD_BY_SELECTOR: Record<string, string> = {
  "0xe3ee160e": "x402",
  "0xef55bec6": "x402",
  "0xa9059cbb": "transfer",
  "0x23b872dd": "transferFrom",
};

/**
 * A transaction's method never changes, so this is cached permanently. Without
 * it the dashboard would re-fetch up to a hundred transactions on every refresh
 * of a page that is polled.
 */
/** Structural, so this does not have to name viem's full client type — which is
 *  chain- and transport-parameterised and does not survive being passed around. */
type TxReader = { getTransaction: (args: { hash: `0x${string}` }) => Promise<{ input: string }> };

async function classifyAll(client: TxReader, hashes: readonly `0x${string}`[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const unknown: `0x${string}`[] = [];

  // One MGET, whatever the count: the free KV tier is billed per command.
  const hits: (string | null)[] = await kvGetMany(hashes.map((h) => `tx:method:${h}`)).catch(() => []);
  hashes.forEach((h, i) => {
    const hit = hits[i];
    if (hit) out.set(h.toLowerCase(), hit);
    else unknown.push(h);
  });

  // Small batches: this runs behind an owner-only route, but the public RPC
  // still rate-limits, and a slow dashboard is better than a broken one.
  for (let i = 0; i < unknown.length; i += 8) {
    const batch = unknown.slice(i, i + 8);
    await Promise.all(
      batch.map(async (h) => {
        try {
          const tx = await client.getTransaction({ hash: h });
          const sel = tx.input.slice(0, 10).toLowerCase();
          const method = METHOD_BY_SELECTOR[sel] ?? (X402_SELECTORS.has(sel) ? "x402" : `other:${sel}`);
          out.set(h.toLowerCase(), method);
          await kvSet(`tx:method:${h}`, method).catch(() => {});
        } catch {
          // Unread, not unclassified: leaving it out of the settled total is the
          // conservative direction — it understates revenue rather than
          // inventing it, which is the mistake this whole change exists to undo.
          out.set(h.toLowerCase(), "unknown");
        }
      }),
    );
  }
  return out;
}
