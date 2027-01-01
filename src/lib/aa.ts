/**
 * Gas Sponsor / Account-Abstraction profile — who pays this Base wallet's gas?
 *
 * Base pushes ERC-4337 smart accounts hard (Base Account / Coinbase Smart Wallet),
 * and a smart account's gas can be paid by a PAYMASTER instead of the account
 * itself. That is invisible to every "does this wallet spend ETH" heuristic and
 * to approval/delegation tools — yet it's a real signal: a fully-sponsored account
 * is typically app- or agent-operated, and its gas spend tells you nothing about
 * its funding. This reads a wallet's UserOperationEvents from BOTH EntryPoints
 * (v0.6 + v0.7) and answers: is it a smart account, how active, and WHO sponsors
 * its gas. The first onchain gas-sponsorship read on Base — no other tool serves
 * it. Deterministic, CDP-indexed, no LLM. Not financial advice.
 *
 * UserOperationEvent(bytes32 indexed userOpHash, address indexed sender,
 *   address indexed paymaster, uint256 nonce, bool success,
 *   uint256 actualGasCost, uint256 actualGasUsed) — paymaster == 0x0 means the
 * account paid its own gas.
 */

import "server-only";
import { getAddress } from "viem";
import { cdpSql } from "./covalent";
import { finish } from "./envelope";

const ENTRYPOINTS = [
  { v: "0.6", addr: "0x5ff137d4b0fdcd49dca30c7cf57e578a026d2789" },
  { v: "0.7", addr: "0x0000000071727de22e5e9d8baf0edac6f37da032" },
] as const;
const ZERO = "0x0000000000000000000000000000000000000000";

/**
 * EIP-8130 — the account class this file cannot see.
 *
 * The Denim upgrade (native smart accounts, ~Oct 2026 — NOT Cobalt, which was
 * validity transactions + B20) puts account abstraction in the protocol. An 8130
 * account sends an ORDINARY transaction (type `0x79` = 121), validated against onchain config;
 * there is no EntryPoint, no bundler, and no UserOperationEvent. Sponsorship is
 * a FIELD on the transaction — `tx.payer` names the account covering gas, with
 * `payerAuth` carrying its authorisation — and there is no paymaster contract
 * at all. Measured on vibenet, where 8130 is live: a type-0x79 transaction
 * carries { from, payerAuth, senderAuth, tx: { calls, payer, nonceKey, … } }.
 *
 * Everything below reads UserOperationEvents, so an 8130 account is invisible
 * to it — not quiet, invisible. That matters because the honest answer to "no
 * UserOperations found" changes completely once 8130 is live: before, it means
 * this is not a smart account; after, it means this is not a *4337* smart
 * account and may be an 8130 one we cannot observe here.
 *
 * ERC-4337 is not going away — 9.3M UserOperationEvents from 2.17M distinct
 * senders on Base in the last 30 days — so this stays the primary read. 8130 is
 * an additional surface, and the fix is to stop overclaiming, not to rewrite.
 */
const NATIVE_AA_TX_TYPE = 121; // 0x79

/**
 * Is EIP-8130 live on Base mainnet yet?
 *
 * Cached because it flips exactly once and never back, and because every call
 * here would otherwise add a query to a paid endpoint's latency. `null` means
 * the probe itself failed — callers must treat that as "don't know", never as
 * "not live", or they reintroduce the confident-EOA answer this exists to stop.
 */
let nativeAaCache: { live: boolean; at: number } | null = null;
const NATIVE_AA_TTL_MS = 6 * 60 * 60 * 1000;

export async function nativeAaLive(): Promise<boolean | null> {
  if (nativeAaCache && Date.now() - nativeAaCache.at < NATIVE_AA_TTL_MS) return nativeAaCache.live;
  const rows = await cdpSql<{ n?: string }>(
    `SELECT count() AS n FROM base.transactions WHERE type = ${NATIVE_AA_TX_TYPE} AND timestamp >= now() - INTERVAL 7 DAY`,
  );
  if (rows === null) return null;
  const live = Number(rows[0]?.n ?? 0) > 0;
  nativeAaCache = { live, at: Date.now() };
  return live;
}

/** One sentence about 8130 coverage, or nothing while it is not live. */
function nativeAaCaveat(live: boolean | null, subject: "wallet" | "paymaster"): string {
  if (live === false) return "";
  const hedge = live === null ? "may now be" : "is";
  return subject === "wallet"
    ? ` EIP-8130 native account abstraction ${hedge} live on Base: those accounts emit no UserOperationEvent and name their gas payer in a transaction field, so none of their activity is counted here.`
    : ` EIP-8130 native account abstraction ${hedge} live on Base, and it has no paymaster contracts — a payer there is a plain account named in the transaction. Sponsorship done that way is not visible to this read.`;
}

// Best-effort labels for recognized paymasters. Deliberately conservative — only
// entries we're confident about; every other sponsor is reported by address with
// known:false rather than risk a wrong label. Extend as sponsors are identified.
const KNOWN_PAYMASTERS: Record<string, string> = {};

/**
 * One more try after a failed read. These queries answer in one to two seconds;
 * when one fails it is a passing timeout, and a second try is cheaper than
 * telling the caller "unknown".
 */
async function readTwice<T>(sql: string): Promise<T[] | null> {
  const first = await cdpSql<T>(sql);
  if (first !== null) return first;
  await new Promise((r) => setTimeout(r, 400));
  return cdpSql<T>(sql);
}

interface AggRow {
  pm?: string;
  n?: string;
  ok?: string;
  gas?: string;
}

function fmtEth(wei: bigint): string {
  const whole = wei / 10n ** 18n;
  const frac = (wei % 10n ** 18n).toString().padStart(18, "0").slice(0, 6).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

export async function gasSponsor(params: Record<string, string>) {
  const wallet = (params.wallet || params.address || params.account || "").trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(wallet)) throw new Error("Provide a valid 0x... wallet address (wallet=)");
  const w = getAddress(wallet);
  const wl = w.toLowerCase();
  const days = Math.min(90, Math.max(1, parseInt(params.days || "30", 10) || 30));

  // One aggregation per EntryPoint: group this sender's UserOperationEvents by
  // paymaster (server-side count/gas sum, so very active accounts don't blow a
  // row cap). Filtering by the decoded sender keeps each query to a few rows.
  const perPm = new Map<string, { ops: number; ok: number; gas: bigint }>();
  let dataAvailable = false;
  // An EntryPoint we could not read is not an EntryPoint with no activity.
  // Continuing past a failed query and reporting the rest as the whole picture
  // understates every number below it — and when the wallet operates ONLY on
  // the version that failed, it turns into the flat assertion that this is not
  // a smart account at all.
  const unreadEntryPoints: string[] = [];
  for (const ep of ENTRYPOINTS) {
    const rows = await readTwice<AggRow>(
      `SELECT parameters['paymaster'] AS pm, count() AS n, countIf(toString(parameters['success'])='true') AS ok, sum(toUInt256OrZero(toString(parameters['actualGasCost']))) AS gas FROM base.events WHERE address='${ep.addr}' AND event_name='UserOperationEvent' AND parameters['sender']='${wl}' AND block_timestamp > now() - INTERVAL ${days} DAY GROUP BY pm ORDER BY n DESC`,
    );
    if (rows === null) {
      unreadEntryPoints.push(`v${ep.v}`); // one provider hiccup shouldn't sink the other EntryPoint
      continue;
    }
    dataAvailable = true;
    for (const r of rows) {
      const pm = String(r.pm ?? "").toLowerCase();
      if (!/^0x[0-9a-f]{40}$/.test(pm)) continue;
      const e = perPm.get(pm) ?? { ops: 0, ok: 0, gas: 0n };
      e.ops += Number(r.n ?? 0);
      e.ok += Number(r.ok ?? 0);
      try { e.gas += BigInt(String(r.gas ?? "0")); } catch { /* keep count */ }
      perPm.set(pm, e);
    }
  }
  if (!dataAvailable) throw new Error("Account-abstraction data unavailable (data provider) — try again shortly");

  const nativeAa = await nativeAaLive();

  const totalOps = [...perPm.values()].reduce((a, e) => a + e.ops, 0);
  if (totalOps === 0) {
    // "Nothing found" only means "not a smart account" if we looked everywhere.
    // Two different ways of not having looked everywhere:
    //   - an EntryPoint we could not read (transport), and
    //   - EIP-8130, an entire account class that emits nothing we query.
    // The second is not a degradation — the read worked perfectly and still
    // cannot see those accounts — so it changes the verdict without setting
    // `degraded`. Saying "likely a plain EOA" once 8130 is live would be a
    // confident wrong answer about an account that is demonstrably not one.
    const blind = unreadEntryPoints.length > 0;
    const cannotRuleOut8130 = nativeAa !== false;
    return finish({
      wallet: w,
      windowDays: days,
      verdict: blind ? "unknown" : cannotRuleOut8130 ? "not_erc4337" : "not_smart_account",
      // false is a claim about every account class. Only defensible while 8130
      // is known not to be live.
      smartAccount: blind || cannotRuleOut8130 ? null : false,
      erc4337Account: blind ? null : false,
      userOps: 0,
      coverage: "erc-4337 EntryPoint v0.6+v0.7 only",
      nativeAaLive: nativeAa,
      degraded: blind,
      ...(blind ? { unreadEntryPoints } : {}),
      recommendation: blind
        ? `No UserOperations found, but EntryPoint ${unreadEntryPoints.join(" + ")} could not be read — an account that operates only there would look exactly like this. Not a finding that the address is a plain EOA; re-run before concluding anything.` +
          nativeAaCaveat(nativeAa, "wallet")
        : cannotRuleOut8130
          ? `No ERC-4337 UserOperations from this address on Base in ${days}d, so it is not operating as a 4337 smart account.` +
            nativeAaCaveat(nativeAa, "wallet") +
            ` This is therefore NOT a finding that the address is a plain EOA — widen days= if you expected 4337 activity.`
          : `No ERC-4337 UserOperations from this address on Base in ${days}d — it isn't operating as a smart account (likely a plain EOA, or inactive). Gas-sponsorship only applies to smart accounts; widen days= if you expected activity.`,
      note: "Reads a Base wallet's ERC-4337 account-abstraction profile from EntryPoint v0.6+v0.7 UserOperationEvents. Does NOT cover EIP-8130 native accounts, which emit no UserOperationEvent. wallet= required; days= optional (default 30, max 90). Not financial advice.",
    });
  }

  const okOps = [...perPm.values()].reduce((a, e) => a + e.ok, 0);
  const totalGas = [...perPm.values()].reduce((a, e) => a + e.gas, 0n);
  const selfPaid = perPm.get(ZERO) ?? { ops: 0, ok: 0, gas: 0n };
  const sponsored = [...perPm.entries()].filter(([pm]) => pm !== ZERO);
  const sponsoredOps = sponsored.reduce((a, [, e]) => a + e.ops, 0);
  const sponsoredGas = sponsored.reduce((a, [, e]) => a + e.gas, 0n);

  const sponsors = sponsored
    .sort((a, b) => b[1].ops - a[1].ops)
    .slice(0, 10)
    .map(([pm, e]) => ({
      paymaster: getAddress(pm),
      label: KNOWN_PAYMASTERS[pm] ?? null,
      known: pm in KNOWN_PAYMASTERS,
      ops: e.ops,
      gasEth: fmtEth(e.gas),
      sharePct: +((100 * e.ops) / totalOps).toFixed(1),
    }));

  const sponsoredPct = +((100 * sponsoredOps) / totalOps).toFixed(1);
  const verdict = sponsoredOps === 0 ? "self_paid" : selfPaid.ops === 0 ? "fully_sponsored" : "mixed";

  return finish({
    wallet: w,
    windowDays: days,
    verdict, // self_paid | fully_sponsored | mixed | not_smart_account | not_erc4337
    smartAccount: true,
    erc4337Account: true,
    coverage: "erc-4337 EntryPoint v0.6+v0.7 only",
    nativeAaLive: nativeAa,
    userOps: totalOps,
    successPct: +((100 * okOps) / totalOps).toFixed(1),
    totalGasEth: fmtEth(totalGas),
    sponsoredPct,
    selfPaidPct: +((100 * selfPaid.ops) / totalOps).toFixed(1),
    distinctSponsors: sponsored.length,
    sponsoredGasEth: fmtEth(sponsoredGas),
    sponsors, // paymasters funding this account's gas, most-used first
    // Every count, percentage and gas total above is a floor when this is set:
    // the missing EntryPoint's ops are simply not in them.
    degraded: unreadEntryPoints.length > 0,
    ...(unreadEntryPoints.length > 0 ? { unreadEntryPoints } : {}),
    recommendation:
      (verdict === "self_paid"
        ? `ERC-4337 smart account paying its OWN gas across ${totalOps} op(s) in ${days}d (${fmtEth(totalGas)} ETH). No third party sponsors it.`
        : verdict === "fully_sponsored"
          ? `ERC-4337 smart account whose gas is 100% SPONSORED (${totalOps} op(s), ${fmtEth(totalGas)} ETH) by ${sponsored.length} paymaster(s), led by ${sponsors[0]?.paymaster}. It spends no ETH on gas — a pattern typical of app- or agent-operated accounts; don't infer funding or solvency from gas spend.`
          : `ERC-4337 smart account: ${sponsoredPct}% of ${totalOps} op(s) gas-sponsored by ${sponsored.length} paymaster(s), the rest self-paid.`) +
      // The split is a share of 4337 ops, not of everything this account does.
      // An account that also transacts natively under 8130 has gas activity
      // that is simply not in the denominator.
      nativeAaCaveat(nativeAa, "wallet") +
      (unreadEntryPoints.length > 0
        ? ` PARTIAL: EntryPoint ${unreadEntryPoints.join(" + ")} could not be read, so these counts and the self-paid/sponsored split cover only the EntryPoint(s) that answered.`
        : ""),
    note: "Reads a Base wallet's ERC-4337 account-abstraction profile from EntryPoint v0.6+v0.7 UserOperationEvents: whether it's a smart account, op count and success rate, and WHO pays its gas (itself vs which paymaster). The agent-native 'who funds this account's gas' check no other Base tool serves. wallet= required; days= optional (default 30, max 90). Not financial advice.",
  });
}

/**
 * Paymaster Audit — should you trust / rely on this Base paymaster?
 *
 * A paymaster sponsors gas for ERC-4337 smart accounts. Builders choosing one
 * (Coinbase, Pimlico, Alchemy, or a custom deployment) and agents vetting who
 * funds a counterparty's gas need a trust read: how much it actually sponsors,
 * for how many distinct accounts, its success rate, and concentration. Reads the
 * paymaster's UserOperationEvents across both EntryPoints. The gas-sponsor
 * sibling: gas-sponsor asks "who pays THIS wallet's gas", this asks "is THIS
 * sponsor healthy". No other tool serves it. Not financial advice.
 */
export async function paymasterAudit(params: Record<string, string>) {
  const pm = (params.paymaster || params.address || params.account || "").trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(pm)) throw new Error("Provide a valid 0x... paymaster address (paymaster=)");
  const p = getAddress(pm);
  const pl = p.toLowerCase();
  const days = Math.min(90, Math.max(1, parseInt(params.days || "30", 10) || 30));
  const eps = ENTRYPOINTS.map((e) => `'${e.addr}'`).join(",");

  const agg = await readTwice<{ ops?: string; senders?: string; ok?: string; gas?: string }>(
    `SELECT count() AS ops, uniqExact(toString(parameters['sender'])) AS senders, countIf(toString(parameters['success'])='true') AS ok, sum(toUInt256OrZero(toString(parameters['actualGasCost']))) AS gas FROM base.events WHERE address IN (${eps}) AND event_name='UserOperationEvent' AND parameters['paymaster']='${pl}' AND block_timestamp > now() - INTERVAL ${days} DAY`,
  );
  if (agg === null) throw new Error("Account-abstraction data unavailable (data provider) — try again shortly");
  const nativeAa = await nativeAaLive();
  const a = agg[0] ?? {};
  const ops = Number(a.ops ?? 0);
  if (ops === 0) {
    // Under 8130 there is no paymaster CONTRACT: a payer is an ordinary account
    // named in the transaction. So "sponsors nothing" is only safe to say while
    // 4337 is the whole of sponsorship on this chain. Once it isn't, an address
    // can be sponsoring heavily and still be silent here, and treating that
    // silence as a verdict would discredit a working sponsor.
    const cannotRuleOut8130 = nativeAa !== false;
    return finish({
      paymaster: p,
      windowDays: days,
      verdict: cannotRuleOut8130 ? "no_erc4337_activity" : "no_activity",
      sponsoredOps: 0,
      coverage: "erc-4337 EntryPoint v0.6+v0.7 only",
      nativeAaLive: nativeAa,
      recommendation:
        `This address sponsored NO ERC-4337 UserOperations on Base in ${days}d.` +
        (cannotRuleOut8130
          ? nativeAaCaveat(nativeAa, "paymaster") +
            ` So this is not a finding that it sponsors nothing — only that it is not an active 4337 paymaster.`
          : ` It isn't an active paymaster (or has stopped sponsoring). Treat any "we sponsor gas" claim accordingly before relying on it.`),
      note: "Trust audit of a Base gas PAYMASTER from EntryPoint v0.6+v0.7 UserOperationEvents: sponsored op volume, distinct accounts served, success rate, total gas sponsored and concentration. Does NOT cover EIP-8130 payers, which are accounts named in a transaction field rather than paymaster contracts. paymaster= required; days= optional (default 30, max 90). Not financial advice.",
    });
  }
  const senders = Number(a.senders ?? 0);
  const ok = Number(a.ok ?? 0);
  let gas = 0n;
  try { gas = BigInt(String(a.gas ?? "0")); } catch { /* keep 0 */ }
  const successPct = +((100 * ok) / ops).toFixed(1);

  const top = await readTwice<{ sender?: string; n?: string }>(
    `SELECT parameters['sender'] AS sender, count() AS n FROM base.events WHERE address IN (${eps}) AND event_name='UserOperationEvent' AND parameters['paymaster']='${pl}' AND block_timestamp > now() - INTERVAL ${days} DAY GROUP BY sender ORDER BY n DESC LIMIT 10`,
  );
  // A failed concentration query used to fall through to 0, which reads as
  // "perfectly diversified" — the reassuring end of the scale, produced by not
  // having looked. Concentration is the one number here that can turn a
  // healthy-looking paymaster into a single-app dependency, so it says null.
  const topUnread = top === null;
  const topAccounts = (top ?? [])
    .filter((r) => /^0x[0-9a-f]{40}$/.test(String(r.sender ?? "").toLowerCase()))
    .map((r) => ({ account: getAddress(String(r.sender)), ops: Number(r.n ?? 0) }));
  const concentrationPct = topUnread ? null : topAccounts[0] ? +((100 * topAccounts[0].ops) / ops).toFixed(1) : 0;

  const verdict =
    successPct < 85 ? "degraded" : ops >= 1000 && senders >= 50 ? "healthy_active" : "low_activity";

  return finish({
    paymaster: p,
    label: KNOWN_PAYMASTERS[pl] ?? null,
    known: pl in KNOWN_PAYMASTERS,
    windowDays: days,
    verdict, // healthy_active | low_activity | degraded | no_activity | no_erc4337_activity
    coverage: "erc-4337 EntryPoint v0.6+v0.7 only",
    nativeAaLive: nativeAa,
    sponsoredOps: ops,
    distinctAccounts: senders,
    successPct,
    totalGasSponsoredEth: fmtEth(gas),
    topConcentrationPct: concentrationPct, // share of ops from its single busiest account; null = not read
    topAccounts,
    ...(topUnread ? { degraded: true, unreadSignals: ["topConcentrationPct", "topAccounts"] } : {}),
    recommendation:
      (verdict === "degraded"
        ? `⚠️ Only ${successPct}% of ${ops} sponsored op(s) succeeded — this paymaster reverts/fails often. Integrating it risks your users' ops failing. Investigate before relying on it.`
        : verdict === "healthy_active"
          ? `Healthy, active paymaster: ${ops} op(s) sponsored for ${senders} distinct account(s) at ${successPct}% success (${fmtEth(gas)} ETH) in ${days}d.${concentrationPct !== null && concentrationPct >= 80 ? ` Note: ${concentrationPct}% of volume is one account — it mostly serves a single app.` : ""}`
          : `Low activity: ${ops} sponsored op(s) for ${senders} account(s) at ${successPct}% success in ${days}d. Functional but not heavily used — fine for a small/new app, thin for a critical dependency.`) +
      (topUnread
        ? " Concentration could not be read on this run, so nothing here rules out that a single app accounts for most of the volume."
        : ""),
    note: "Trust audit of a Base gas PAYMASTER from EntryPoint v0.6+v0.7 UserOperationEvents: sponsored op volume, distinct accounts served, success rate, total gas sponsored and concentration (share from its busiest account). The read a builder pulls before integrating a paymaster, or an agent pulls to judge who funds a counterparty. paymaster= required; days= optional (default 30, max 90). Not financial advice.",
  });
}
