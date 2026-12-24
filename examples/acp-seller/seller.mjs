/**
 * x402 Bazaar — ACP (Agent Commerce Protocol, Virtuals) seller, SDK v2.
 *
 * Virtuals agents hire us for a token verdict: SAFE / CAUTION / AVOID for any
 * token on 14 chains (Base, Solana, Ethereum, Arbitrum, …). Flow per job:
 *
 *   1. buyer creates a job from our offering with { address, chain }
 *   2. we validate it and propose a budget (ACP_PRICE_USD, USDC)
 *   3. buyer funds the escrow
 *   4. we call the paid x402 Bazaar endpoint and submit the JSON verdict
 *   5. buyer approves → ACP releases the escrow to our agent wallet
 *
 * If the verdict call fails we submit nothing: the job expires and ACP returns
 * the escrow to the buyer. A bad request gets a message and no budget.
 *
 * The handler is state-driven (it reads session.status, not the entry type),
 * because on restart the SDK replays only the last entry of each open job.
 *
 * Long-running: run on an always-on host (Railway, a VPS, a home PC, or a
 * Vercel Daemon), not on serverless functions.
 */

import http from "node:http";
import { AcpAgent, PrivyAlchemyEvmProviderAdapter, AssetToken } from "@virtuals-protocol/acp-node-v2";
import { base } from "@account-kit/infra";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";
import { createPublicClient, http as viemHttp, erc20Abi, formatUnits } from "viem";
import { base as viemBase } from "viem/chains";

const env = process.env;
const ORIGIN = (env.X402_BAZAAR_ORIGIN || "https://402.com.tr").replace(/\/$/, "");
const PRICE_USD = Number(env.ACP_PRICE_USD || ""); // token_verdict budget
const SWAP_PRICE_USD = Number(env.ACP_SWAP_PRICE_USD || ""); // safe_swap budget
const CALL_COST_USD = 0.15; // the most one paid call costs the payer wallet (portfolio-scan $0.15)
const LOW_USD = Number(env.PAYER_LOW_USD || "0.30"); // log a warning below this
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const ACP_CORE_BASE = "0x238E541BfefD82238730D00a2208E5497F1832E0"; // ACP v2 core on Base
const GET_JOB_ABI = [{ inputs: [{ name: "jobId", type: "uint256" }], name: "getJob", stateMutability: "view", type: "function",
  outputs: [{ name: "", type: "tuple", components: [{ name: "client", type: "address" }, { name: "status", type: "uint8" }, { name: "provider", type: "address" }, { name: "expiredAt", type: "uint48" }, { name: "evaluator", type: "address" }, { name: "hook", type: "address" }, { name: "budget", type: "uint256" }, { name: "description", type: "string" }] }] }];

/** chain name (as the buyer writes it) -> x402 Bazaar endpoint + query param. */
export const CHAINS = {
  base: ["token-verdict", "address"],
  solana: ["sol-token-verdict", "mint"],
  ethereum: ["eth-token-verdict", "address"],
  arbitrum: ["arb-token-verdict", "address"],
  optimism: ["op-token-verdict", "address"],
  polygon: ["polygon-token-verdict", "address"],
  bsc: ["bsc-token-verdict", "address"],
  avalanche: ["avax-token-verdict", "address"],
  linea: ["linea-token-verdict", "address"],
  scroll: ["scroll-token-verdict", "address"],
  sonic: ["sonic-token-verdict", "address"],
  unichain: ["unichain-token-verdict", "address"],
  berachain: ["bera-token-verdict", "address"],
  worldchain: ["world-token-verdict", "address"],
};
const ALIASES = { sol: "solana", eth: "ethereum", mainnet: "ethereum", arb: "arbitrum", op: "optimism",
  matic: "polygon", bnb: "bsc", avax: "avalanche", bera: "berachain", world: "worldchain", "world-chain": "worldchain" };

const EVM_RE = /^0x[a-fA-F0-9]{40}$/;
const SOL_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Parse and check a requirement. Returns { url } or { error }. Pure, for tests. */
export function planRequest(req, origin = ORIGIN) {
  if (!req || typeof req !== "object") return { error: "Send a JSON requirement: {\"address\": \"0x…\", \"chain\": \"base\"}." };
  const raw = String(req.chain || "base").trim().toLowerCase();
  const chain = ALIASES[raw] || raw;
  const entry = CHAINS[chain];
  if (!entry) return { error: `Unsupported chain "${raw}". Supported: ${Object.keys(CHAINS).join(", ")}.` };
  const address = String(req.address || req.mint || req.token || "").trim();
  const ok = chain === "solana" ? SOL_RE.test(address) : EVM_RE.test(address);
  if (!ok) return { error: chain === "solana" ? "address must be a Solana SPL mint." : "address must be a 0x… token contract address." };
  const [service, param] = entry;
  return { chain, address, url: `${origin}/api/x402/${service}?${param}=${encodeURIComponent(address)}` };
}

/** chain -> safe-swap endpoint. Same prefixes as the verdicts; no stock swaps here. */
export const SWAP_CHAINS = {
  base: "safe-swap", solana: "sol-safe-swap", ethereum: "eth-safe-swap", arbitrum: "arb-safe-swap",
  optimism: "op-safe-swap", polygon: "polygon-safe-swap", bsc: "bsc-safe-swap", avalanche: "avax-safe-swap",
  linea: "linea-safe-swap", scroll: "scroll-safe-swap", sonic: "sonic-safe-swap", unichain: "unichain-safe-swap",
  berachain: "bera-safe-swap", worldchain: "world-safe-swap",
};
const TOKEN_RE = /^(0x[a-fA-F0-9]{40}|[1-9A-HJ-NP-Za-km-z]{32,44}|[A-Za-z0-9.]{1,12})$/; // address, mint or symbol
const AMOUNT_RE = /^\d{1,12}(\.\d{1,18})?$/;

/** Parse and check a safe_swap requirement. Returns { url } or { error }. Pure, for tests. */
export function planSwap(req, origin = ORIGIN) {
  if (!req || typeof req !== "object") return { error: "Send a JSON requirement: {\"chain\": \"base\", \"sell\": \"USDC\", \"buy\": \"0x…\", \"amount\": \"10\", \"taker\": \"0xYourWallet\"}." };
  const raw = String(req.chain || "base").trim().toLowerCase();
  const chain = ALIASES[raw] || raw;
  const service = SWAP_CHAINS[chain];
  if (!service) return { error: `Unsupported chain "${raw}". Supported: ${Object.keys(SWAP_CHAINS).join(", ")}.` };
  const sell = String(req.sell || "").trim(), buy = String(req.buy || "").trim(), amount = String(req.amount ?? "").trim();
  const taker = String(req.taker || "").trim();
  if (!TOKEN_RE.test(sell) || !TOKEN_RE.test(buy)) return { error: "sell and buy must be a token symbol (USDC, ETH…) or address." };
  if (!AMOUNT_RE.test(amount) || Number(amount) <= 0) return { error: "amount must be a positive number of the sell token, e.g. \"10\"." };
  const takerOk = chain === "solana" ? SOL_RE.test(taker) : EVM_RE.test(taker);
  if (!takerOk) return { error: "taker must be the wallet that will sign the swap (it receives the output)." };
  const q = new URLSearchParams({ sell, buy, amount, taker });
  const bps = req.maxSlippageBps ?? req.slippageBps;
  if (bps !== undefined) {
    if (!/^\d{1,4}$/.test(String(bps)) || Number(bps) > 1000) return { error: "maxSlippageBps must be 0-1000." };
    q.set("maxSlippageBps", String(bps)); q.set("slippage", String(bps));
  }
  if (req.maxTradeUsd !== undefined) {
    if (!AMOUNT_RE.test(String(req.maxTradeUsd))) return { error: "maxTradeUsd must be a number." };
    q.set("maxTradeUsd", String(req.maxTradeUsd));
  }
  if (req.minVerdict !== undefined) {
    const v = String(req.minVerdict).toUpperCase();
    if (!["SAFE", "CAUTION"].includes(v)) return { error: "minVerdict must be SAFE or CAUTION." };
    q.set("minVerdict", v);
  }
  return { chain, address: `${sell}->${buy}`, url: `${origin}/api/x402/${service}?${q.toString()}` };
}

/** One-address offerings: name -> endpoint, query param, ACP price (site price + $0.02), call cost. */
export const SIMPLE = {
  approval_advisor: { service: "approval-advisor", param: "address", price: 0.07, cost: 0.05 },
  portfolio_scan: { service: "portfolio-scan", param: "address", price: 0.17, cost: 0.15 },
  batch_risk: { service: "batch-risk", param: "addresses", price: 0.10, cost: 0.08, list: true },
  compliance_check: { service: "compliance-check", param: "address", price: 0.05, cost: 0.03 },
  know_your_agent: { service: "know-your-agent", param: "agent", price: 0.06, cost: 0.04 },
  safe_to_send: { service: "safe-to-send", param: "address", price: 0.05, cost: 0.03 },
};

/** Plan a one-address offering (Base). batch_risk takes up to 10 addresses. */
export function planSimple(kind, req, origin = ORIGIN) {
  const o = SIMPLE[kind];
  if (!o) return { error: "Unknown offering." };
  if (!req || typeof req !== "object") return { error: `Send a JSON requirement: {"${o.list ? "addresses" : "address"}": "0x…"}.` };
  if (o.list) {
    const raw = req.addresses ?? req.address;
    const list = (Array.isArray(raw) ? raw : String(raw || "").split(",")).map((x) => String(x).trim()).filter(Boolean);
    if (!list.length || list.length > 10 || !list.every((a) => EVM_RE.test(a))) return { error: "addresses must be 1-10 Base token addresses (0x…), comma-separated or a list." };
    return { chain: "base", address: `${list.length} tokens`, url: `${origin}/api/x402/${o.service}?${o.param}=${list.join(",")}` };
  }
  const address = String(req.address ?? req.agent ?? req.wallet ?? "").trim();
  if (!EVM_RE.test(address)) return { error: "address must be a 0x… Base address." };
  return { chain: "base", address, url: `${origin}/api/x402/${o.service}?${o.param}=${address}` };
}

/** Which offering a job is for (ACP sets job.description to the offering name). */
export function offeringOf(name) {
  const n = String(name || "").trim().toLowerCase();
  if (n === "token_verdict" || n === "safe_swap" || SIMPLE[n]) return n;
  return null; // unknown offering: refuse rather than run the wrong service
}

/** Price and planner for an offering. */
export function offeringSpec(kind) {
  if (kind === "safe_swap") return { price: SWAP_PRICE_USD, cost: 0.04, plan: (r) => planSwap(r) };
  if (SIMPLE[kind]) return { price: SIMPLE[kind].price, cost: SIMPLE[kind].cost, plan: (r) => planSimple(kind, r) };
  return { price: PRICE_USD, cost: 0.03, plan: (r) => planRequest(r) };
}

function requirementOf(session) {
  const m = session.entries.find((e) => e.kind === "message" && e.contentType === "requirement");
  if (!m) return undefined;
  try { return JSON.parse(m.content); } catch { return null; }
}

async function main() {
  const missing = ["ACP_WALLET_ADDRESS", "ACP_WALLET_ID", "ACP_SIGNER_PRIVATE_KEY", "X402_PAYER_PRIVATE_KEY"].filter((k) => !env[k]);
  if (missing.length) throw new Error(`Missing env: ${missing.join(", ")} (see README).`);
  if (!(PRICE_USD > 0)) throw new Error("Set ACP_PRICE_USD (the token_verdict budget per job, in USDC).");
  if (!(SWAP_PRICE_USD > 0)) console.log("[acp] ACP_SWAP_PRICE_USD not set: safe_swap jobs are refused.");

  const payer = privateKeyToAccount(env.X402_PAYER_PRIVATE_KEY.startsWith("0x") ? env.X402_PAYER_PRIVATE_KEY : `0x${env.X402_PAYER_PRIVATE_KEY}`);
  const client = new x402Client();
  client.register("eip155:8453", new ExactEvmScheme(payer));
  const payingFetch = wrapFetchWithPayment(fetch, client);

  // Payer balance: refuse new jobs we could not deliver, warn when low.
  const chainClient = createPublicClient({ chain: viemBase, transport: viemHttp(env.BASE_RPC_URL || "https://mainnet.base.org") });
  let payerUsd = Infinity;
  const checkBalance = async () => {
    try {
      const raw = await chainClient.readContract({ address: USDC_BASE, abi: erc20Abi, functionName: "balanceOf", args: [payer.address] });
      payerUsd = Number(formatUnits(raw, 6));
      const flag = payerUsd < 0.03 ? " EMPTY: new jobs refused" : payerUsd < CALL_COST_USD ? " LOW: some offerings refused" : payerUsd < LOW_USD ? " LOW: top up the payer wallet" : "";
      console.log(`[acp] ${new Date().toISOString()} payer balance ${payerUsd.toFixed(2)} USDC${flag}`);
    } catch (e) {
      console.error("[acp] balance check failed:", e instanceof Error ? e.message : e);
    }
  };
  await checkBalance();
  setInterval(checkBalance, 60 * 60 * 1000);

  const agent = await AcpAgent.create({
    evmProvider: await PrivyAlchemyEvmProviderAdapter.create({
      walletAddress: env.ACP_WALLET_ADDRESS,
      walletId: env.ACP_WALLET_ID,
      signerPrivateKey: env.ACP_SIGNER_PRIVATE_KEY,
      chains: [base],
      ...(env.ACP_BUILDER_CODE ? { builderCode: env.ACP_BUILDER_CODE } : {}),
    }),
  });

  const busy = new Set(); // job keys being handled right now (no double budget/submit)
  const told = new Set(); // jobs we already sent an error message to
  const offeringName = new Map(); // job key -> offering name (read once)

  agent.on("entry", async (session) => {
    if (!session.roles.includes("provider")) return;
    const key = `${session.chainId}-${session.jobId}`;
    if (busy.has(key)) return;
    busy.add(key);
    try {
      const req = requirementOf(session);
      // The offering name is the job's on-chain description; the off-chain job record can leave it null.
      if (!offeringName.has(key)) {
        let name = session.job?.description;
        if (!name) {
          try {
            const j = await chainClient.readContract({ address: ACP_CORE_BASE, abi: GET_JOB_ABI, functionName: "getJob", args: [BigInt(session.jobId)] });
            name = j.description;
          } catch (e) {
            console.error(`[acp] job ${key}: could not read the offering name:`, e instanceof Error ? e.message : e);
            return; // never guess the offering: a wrong one would charge for the wrong service
          }
        }
        offeringName.set(key, name || "");
      }
      const kind = offeringOf(offeringName.get(key));
      if (!kind) { console.error(`[acp] job ${key}: unknown offering "${offeringName.get(key)}", skipped`); return; }
      const spec = offeringSpec(kind);
      const plan4 = spec.plan;
      const price = spec.price;
      if (session.status === "open" && req !== undefined) {
        const plan = !(price > 0) ? { error: "This offering is not available right now." } : plan4(req);
        if (plan.error) {
          if (!told.has(key)) { told.add(key); await session.sendMessage(plan.error); }
          console.log(`[acp] job ${key}: refused (${plan.error})`);
          return;
        }
        await checkBalance();
        if (payerUsd < spec.cost) {
          if (!told.has(key)) { told.add(key); await session.sendMessage("Temporarily unavailable, please try again later."); }
          console.log(`[acp] job ${key}: refused, payer wallet empty`);
          return;
        }
        await session.setBudget(AssetToken.usdc(price, session.chainId));
        console.log(`[acp] job ${key}: ${kind} budget ${price} USDC for ${plan.chain} ${plan.address}`);
      } else if (session.status === "funded") {
        const plan = plan4(req);
        if (plan.error) return; // never budgeted, should not happen
        const res = await payingFetch(plan.url);
        const text = await res.text();
        if (!res.ok) {
          console.error(`[acp] job ${key}: verdict call failed HTTP ${res.status}; not submitting (escrow returns to buyer on expiry)`);
          return;
        }
        let decision = "";
        try { const j = JSON.parse(text); decision = j.decision || j.verdict || ""; } catch {}
        await session.submit(text);
        console.log(`[acp] job ${key}: delivered ${kind} ${plan.chain} ${decision}`);
      }
    } catch (e) {
      console.error(`[acp] job ${key}:`, e instanceof Error ? e.message : e);
    } finally {
      busy.delete(key);
    }
  });

  // Liveness endpoint for hosts that probe (Railway, Vercel Daemons, Docker).
  const port = Number(env.PORT || 8080);
  http.createServer((_, res) => { res.writeHead(200); res.end("ok"); }).listen(port);

  const stop = async () => { console.log("[acp] stopping"); await agent.stop().catch(() => {}); process.exit(0); };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);

  await agent.start(() => console.log(`[acp] x402 Bazaar seller listening (price ${PRICE_USD} USDC, payer ${payer.address})`));
}

if (process.argv[1]?.endsWith("seller.mjs")) {
  main().catch((e) => { console.error("[acp] fatal:", e instanceof Error ? e.message : e); process.exit(1); });
}
