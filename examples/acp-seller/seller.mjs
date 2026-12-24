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
const PRICE_USD = Number(env.ACP_PRICE_USD || "");
const CALL_COST_USD = 0.03; // what one paid verdict call costs the payer wallet
const LOW_USD = Number(env.PAYER_LOW_USD || "0.30"); // log a warning below this
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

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

function requirementOf(session) {
  const m = session.entries.find((e) => e.kind === "message" && e.contentType === "requirement");
  if (!m) return undefined;
  try { return JSON.parse(m.content); } catch { return null; }
}

async function main() {
  const missing = ["ACP_WALLET_ADDRESS", "ACP_WALLET_ID", "ACP_SIGNER_PRIVATE_KEY", "X402_PAYER_PRIVATE_KEY"].filter((k) => !env[k]);
  if (missing.length) throw new Error(`Missing env: ${missing.join(", ")} (see README).`);
  if (!(PRICE_USD > 0)) throw new Error("Set ACP_PRICE_USD (the budget we propose per job, in USDC).");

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
      const flag = payerUsd < CALL_COST_USD ? " EMPTY: new jobs refused" : payerUsd < LOW_USD ? " LOW: top up the payer wallet" : "";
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

  agent.on("entry", async (session) => {
    if (!session.roles.includes("provider")) return;
    const key = `${session.chainId}-${session.jobId}`;
    if (busy.has(key)) return;
    busy.add(key);
    try {
      const req = requirementOf(session);
      if (session.status === "open" && req !== undefined) {
        const plan = planRequest(req);
        if (plan.error) {
          if (!told.has(key)) { told.add(key); await session.sendMessage(plan.error); }
          console.log(`[acp] job ${key}: refused (${plan.error})`);
          return;
        }
        await checkBalance();
        if (payerUsd < CALL_COST_USD) {
          if (!told.has(key)) { told.add(key); await session.sendMessage("Temporarily unavailable, please try again later."); }
          console.log(`[acp] job ${key}: refused, payer wallet empty`);
          return;
        }
        await session.setBudget(AssetToken.usdc(PRICE_USD, session.chainId));
        console.log(`[acp] job ${key}: budget ${PRICE_USD} USDC for ${plan.chain} ${plan.address}`);
      } else if (session.status === "funded") {
        const plan = planRequest(req);
        if (plan.error) return; // never budgeted, should not happen
        const res = await payingFetch(plan.url);
        const text = await res.text();
        if (!res.ok) {
          console.error(`[acp] job ${key}: verdict call failed HTTP ${res.status}; not submitting (escrow returns to buyer on expiry)`);
          return;
        }
        await session.submit(text);
        console.log(`[acp] job ${key}: delivered ${plan.chain} verdict`);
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
