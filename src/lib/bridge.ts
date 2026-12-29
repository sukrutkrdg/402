/**
 * Fresh Bridge — is this wallet's USDC or SOL freshly bridged in, and from where?
 *
 * Detects cross-chain capital inflows into a Base wallet across three official rails:
 *   1. Circle CCTP v1 (`MessageTransmitter` `0xad09…f9d4`)
 *   2. Circle CCTP v2 (`MessageTransmitterV2` `0x81d4…4b64` — Fast Transfer)
 *   3. Official Base-Solana Bridge (`0x3eff766C76a1be2Ce1aCF2B69c78bCae257D5188`)
 *      and official Base wrapped SOL (`0x311935Cd80B76769bF2ecC9D8Ab7635b2139cf82`, 9 decimals).
 *
 * Freshly bridged capital is a real signal for trading/liquidation agents (new
 * money, cross-chain hop). Deterministic onchain event correlation, no LLM.
 */

import "server-only";
import { formatUnits, getAddress } from "viem";
import { cdpSql } from "./covalent";
import { finish } from "./envelope";

const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
export const CCTP_V1_MESSAGE_TRANSMITTER = "0xad09780d193884d503182ad4588450c416d6f9d4";
export const CCTP_V2_MESSAGE_TRANSMITTER = "0x81d40f21f12a8f0e3252bccb954d722d4c464b64";
export const BASE_SOLANA_BRIDGE = "0x3eff766c76a1be2ce1acf2b69c78bcae257d5188";
export const BASE_WRAPPED_SOL = "0x311935cd80b76769bf2ecc9d8ab7635b2139cf82";
const ZERO_ADDR = "0x0000000000000000000000000000000000000000";

// Circle CCTP v1 + v2 domain → source chain name.
export const CCTP_DOMAIN: Record<string, string> = {
  "0": "Ethereum",
  "1": "Avalanche",
  "2": "OP Mainnet",
  "3": "Arbitrum",
  "4": "Noble",
  "5": "Solana",
  "6": "Base",
  "7": "Polygon PoS",
  "10": "Unichain",
  "11": "Linea",
  "13": "Sonic",
  "14": "World Chain",
};

interface InRow {
  address?: string;
  block_timestamp?: string;
  transaction_hash?: string;
  from?: string;
  value?: string;
}

const fmtUsdc = (v: bigint) => `$${(Number(v) / 1e6).toFixed(2)}`;
const fmtSol = (v: bigint) => `${+(Number(formatUnits(v, 9))).toFixed(6)} SOL`;

export async function freshBridge(params: Record<string, string>) {
  const wallet = (params.wallet || params.address || params.account || "").trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(wallet)) throw new Error("Provide a valid 0x... wallet address (wallet=)");
  const w = getAddress(wallet);
  const wl = w.toLowerCase();
  const days = Math.min(90, Math.max(1, parseInt(params.days || "30", 10) || 30));

  // 1) Read incoming USDC + official Base-Solana Bridge SOL transfers in one SQL query.
  const incomingAll = await cdpSql<InRow>(
    `SELECT address, block_timestamp, transaction_hash, toString(parameters['from']) AS from, toString(parameters['value']) AS value FROM base.events WHERE address IN ('${USDC}','${BASE_WRAPPED_SOL}') AND event_name='Transfer' AND parameters['to']='${wl}' AND block_timestamp > now() - INTERVAL ${days} DAY ORDER BY block_timestamp DESC LIMIT 200`,
  );
  if (incomingAll === null) throw new Error("Bridge inflow data unavailable (data provider) — try again shortly");

  const usdcIncoming = incomingAll.filter((r) => (r.address ?? USDC).toLowerCase() === USDC);
  const solIncoming = incomingAll.filter((r) => (r.address ?? "").toLowerCase() === BASE_WRAPPED_SOL);

  if (usdcIncoming.length === 0 && solIncoming.length === 0) {
    return finish({
      wallet: w,
      windowDays: days,
      verdict: "no_recent_usdc",
      incomingUsdc: 0,
      incomingUsdcTotal: "$0.00",
      cctpBridgedCount: 0,
      cctpV2Count: 0,
      cctpBridgedTotal: "$0.00",
      solanaBridgeSolCount: 0,
      solanaBridgeSolTotal: "0 SOL",
      sourceChains: [],
      mostRecentBridgeAt: null,
      bridges: [],
      recommendation: `This wallet received no USDC or bridged SOL on Base in ${days}d — nothing to trace for a bridge. Widen days= to look further back.`,
      note: "Detects freshly bridged USDC (Circle CCTP v1 & v2) and Solana inflows (official Base-Solana Bridge) to a Base wallet and labels the source chain. wallet= required; days= optional (default 30, max 90). Not financial advice.",
    });
  }

  // 2) Correlate incoming tx hashes against CCTP v1, CCTP v2, and Base-Solana Bridge events.
  const allTxHashes = [
    ...new Set(
      incomingAll
        .map((m) => String(m.transaction_hash ?? "").toLowerCase())
        .filter((t) => /^0x[0-9a-f]{64}$/.test(t)),
    ),
  ];
  const sqlTxs = allTxHashes.map((t) => `'${t}'`);

  const domainsByTx = new Map<string, Set<string>>();
  const protocolByTx = new Map<string, "cctp-v1" | "cctp-v2" | "base-solana-bridge">();
  const solBridgeTxs = new Set<string>();

  if (sqlTxs.length > 0) {
    const bridgeEvents = await cdpSql<{ addr?: string; tx?: string; ev?: string; sd?: string }>(
      `SELECT address AS addr, transaction_hash AS tx, event_name AS ev, toString(parameters['sourceDomain']) AS sd FROM base.events WHERE address IN ('${CCTP_V1_MESSAGE_TRANSMITTER}','${CCTP_V2_MESSAGE_TRANSMITTER}','${BASE_SOLANA_BRIDGE}') AND event_name IN ('MessageReceived','MessageSuccessfullyRelayed','TransferFinalized') AND transaction_hash IN (${sqlTxs.join(",")}) AND block_timestamp > now() - INTERVAL ${days} DAY`,
    );
    // A failed lookup is not "no bridge".
    if (bridgeEvents === null) throw new Error("Bridge event data unavailable (data provider) — try again shortly");
    for (const r of bridgeEvents) {
      const tx = String(r.tx ?? "").toLowerCase();
      const addr = String(r.addr ?? "").toLowerCase();
      // Inbound events only: the same contracts also log what a wallet sends OUT.
      const inbound = addr === BASE_SOLANA_BRIDGE ? r.ev === "MessageSuccessfullyRelayed" || r.ev === "TransferFinalized" : r.ev === "MessageReceived";
      if (!tx || !inbound) continue;
      if (addr === BASE_SOLANA_BRIDGE) {
        solBridgeTxs.add(tx);
        if (!protocolByTx.has(tx)) protocolByTx.set(tx, "base-solana-bridge");
      } else if (addr === CCTP_V1_MESSAGE_TRANSMITTER || addr === CCTP_V2_MESSAGE_TRANSMITTER) {
        const sd = String(r.sd ?? "");
        const set = domainsByTx.get(tx) ?? new Set<string>();
        set.add(CCTP_DOMAIN[sd] ?? `domain ${sd}`);
        domainsByTx.set(tx, set);
        protocolByTx.set(tx, addr === CCTP_V2_MESSAGE_TRANSMITTER ? "cctp-v2" : "cctp-v1");
      }
    }
  }

  const cctpByTx = new Map<string, string>();
  for (const [tx, set] of domainsByTx) {
    cctpByTx.set(tx, set.size === 1 ? [...set][0] : `multiple (${[...set].join(", ")})`);
  }

  const usdcRows = usdcIncoming.map((m) => {
    const tx = String(m.transaction_hash ?? "").toLowerCase();
    let value = 0n;
    try {
      value = BigInt(String(m.value ?? "0"));
    } catch {
      /* keep 0 */
    }
    const cctpSource = cctpByTx.get(tx) ?? null;
    const viaSolBridge = !cctpSource && solBridgeTxs.has(tx);
    const sourceChain = cctpSource ?? (viaSolBridge ? "Solana" : null);
    const protocol = viaSolBridge ? ("base-solana-bridge" as const) : (protocolByTx.get(tx) ?? null);
    return {
      asset: "USDC" as const,
      at: m.block_timestamp ?? null,
      valueRaw: value,
      sourceChain,
      protocol,
      txHash: m.transaction_hash ?? null,
    };
  });

  // Official Base-Solana Bridge mints wrapped SOL (from 0x0) or emits a bridge event in the same tx.
  const solBridgedRows = solIncoming
    .map((m) => {
      const tx = String(m.transaction_hash ?? "").toLowerCase();
      const fromAddr = String(m.from ?? "").toLowerCase();
      let value = 0n;
      try {
        value = BigInt(String(m.value ?? "0"));
      } catch {
        /* keep 0 */
      }
      const isBridgeMint = fromAddr === ZERO_ADDR || solBridgeTxs.has(tx);
      return {
        asset: "SOL" as const,
        at: m.block_timestamp ?? null,
        valueRaw: value,
        sourceChain: isBridgeMint ? "Solana" : null,
        protocol: isBridgeMint ? ("base-solana-bridge" as const) : null,
        txHash: m.transaction_hash ?? null,
      };
    })
    .filter((r) => r.sourceChain !== null);

  const usdcBridged = usdcRows.filter((e) => e.sourceChain !== null);
  const cctpRows = usdcBridged.filter((e) => e.protocol === "cctp-v1" || e.protocol === "cctp-v2");
  const cctpTotal = cctpRows.reduce((a, e) => a + e.valueRaw, 0n);
  const cctpV2Count = usdcBridged.filter((e) => e.protocol === "cctp-v2").length;
  const totalIncomingUsdc = usdcRows.reduce((a, e) => a + e.valueRaw, 0n);
  const bridgedUsdcTotal = usdcBridged.reduce((a, e) => a + e.valueRaw, 0n);
  const bridgedSolTotal = solBridgedRows.reduce((a, e) => a + e.valueRaw, 0n);

  const allBridges = [
    ...usdcBridged.map((e) => ({
      at: e.at,
      asset: "USDC" as const,
      amount: fmtUsdc(e.valueRaw),
      sourceChain: e.sourceChain,
      protocol: e.protocol,
      txHash: e.txHash,
    })),
    ...solBridgedRows.map((e) => ({
      at: e.at,
      asset: "SOL" as const,
      amount: fmtSol(e.valueRaw),
      sourceChain: "Solana",
      protocol: "base-solana-bridge" as const,
      txHash: e.txHash,
    })),
  ].sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? "")));

  const sources = [...new Set(allBridges.map((e) => e.sourceChain).filter(Boolean))] as string[];
  const mostRecentBridge = allBridges[0];
  const verdict = allBridges.length > 0 ? "freshly_bridged" : "received_no_bridge";

  return finish({
    wallet: w,
    windowDays: days,
    verdict, // freshly_bridged | received_no_bridge | no_recent_usdc
    incomingUsdc: usdcRows.length,
    incomingUsdcTotal: fmtUsdc(totalIncomingUsdc),
    cctpBridgedCount: cctpRows.length,
    cctpV2Count,
    cctpBridgedTotal: fmtUsdc(cctpTotal),
    solanaBridgeUsdcTotal: fmtUsdc(bridgedUsdcTotal - cctpTotal),
    solanaBridgeSolCount: solBridgedRows.length,
    solanaBridgeSolTotal: fmtSol(bridgedSolTotal),
    sourceChains: sources,
    mostRecentBridgeAt: mostRecentBridge?.at ?? null,
    bridges: allBridges.slice(0, 25),
    recommendation:
      verdict === "freshly_bridged"
        ? `This wallet received ${allBridges.length} cross-chain bridge inflow(s) (${usdcBridged.length ? `${fmtUsdc(bridgedUsdcTotal)} USDC` : ""}${usdcBridged.length && solBridgedRows.length ? " + " : ""}${solBridgedRows.length ? fmtSol(bridgedSolTotal) : ""}) in ${days}d from ${sources.length ? sources.join(", ") : "another chain"} — newest ${mostRecentBridge?.at ?? ""}. Fresh cross-chain capital; factor that into flow/intent reads.`
        : `This wallet received ${usdcRows.length} USDC transfer(s) (${fmtUsdc(totalIncomingUsdc)}) in ${days}d, none via CCTP v1/v2 or the Base-Solana Bridge — ordinary Base transfers rather than fresh cross-chain inflow.`,
    note: "Detects freshly bridged USDC (Circle CCTP v1 & CCTP v2 Fast Transfer) and Solana inflows (official Base-Solana Bridge 0x3eff…5188 + Base SOL 0x3119…cf82) to a Base wallet, labeling source chain and protocol. wallet= required; days= optional (default 30, max 90). Not financial advice.",
  });
}
