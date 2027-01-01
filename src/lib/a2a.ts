/**
 * A2A (Agent2Agent) presence: an agent card at /.well-known/agent-card.json and
 * a JSON-RPC endpoint at /api/a2a.
 *
 * A2A directories (a2alist, Agent Arena, wellknown indexes) list an agent only
 * when the card parses AND a JSON-RPC probe gets a valid answer. So this agent
 * is a real one, but deliberately small: a free concierge. It reads the
 * request, picks the paid endpoint that answers it, and returns the exact URL,
 * method, price and payment options. It never runs a paid check itself, never
 * holds funds and never signs anything, so it costs nothing to serve and
 * cannot be used to dodge the paywall.
 *
 * Both protocol generations are spoken: v0.3 (`message/send`, kind-tagged
 * parts) and v1.0 (`SendMessage`, oneof parts, ROLE_* enums).
 */

import { mppOn } from "@/lib/mpp-info";
import { getService } from "./catalog";

export const A2A_PATH = "/api/a2a";

/** The skills we advertise. Each maps to exactly one paid endpoint. */
type Skill = {
  id: string;
  service: string;
  name: string;
  description: string;
  tags: string[];
  examples: string[];
};

export const A2A_SKILLS: Skill[] = [
  {
    id: "token-verdict",
    service: "token-verdict",
    name: "Honeypot and scam check (Base token)",
    description:
      "Is this Base token a honeypot, rug pull or scam? One SAFE / CAUTION / AVOID verdict with reasons: honeypot, sell tax, owner powers, exit liquidity, deployer.",
    tags: ["honeypot", "rug-pull", "scam-check", "token-safety", "base", "x402"],
    examples: ["Is 0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed a honeypot?", "Check this Base token before I buy: 0x…"],
  },
  {
    id: "sol-token-verdict",
    service: "sol-token-verdict",
    name: "Honeypot and scam check (Solana token)",
    description:
      "Is this Solana (SPL) token safe? SAFE / CAUTION / AVOID from mint and freeze authority, Token-2022 traps, Jupiter sellability and LP lock.",
    tags: ["honeypot", "rug-pull", "scam-check", "token-safety", "solana", "x402"],
    examples: ["Is this Solana mint a rug? DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"],
  },
  {
    id: "arb-token-verdict",
    service: "arb-token-verdict",
    name: "Honeypot and scam check (Arbitrum token)",
    description: "SAFE / CAUTION / AVOID for any Arbitrum token: honeypot, taxes, mintable supply, owner powers, blacklist, LP lock.",
    tags: ["honeypot", "token-safety", "arbitrum", "x402"],
    examples: ["Check Arbitrum token 0x912CE59144191C1204E64559FE8253a0e49E6548"],
  },
  {
    id: "eth-token-verdict",
    service: "eth-token-verdict",
    name: "Honeypot and scam check (Ethereum mainnet token)",
    description: "SAFE / CAUTION / AVOID for any Ethereum L1 ERC-20 token: honeypot, buy/sell taxes, mintable supply, mutable owner powers, blacklist and holder concentration.",
    tags: ["honeypot", "rug-pull", "scam-check", "token-safety", "ethereum", "x402"],
    examples: ["Check Ethereum token 0x514910771AF9Ca656af840dff83E8264EcF986CA"],
  },
  {
    id: "safe-swap",
    service: "safe-swap",
    name: "Guarded swap on Base",
    description:
      "Check the token, apply your rules, then get an unsigned swap transaction routed via the better of 0x and LCX Liberty DEX. Known router, exact amount, payout to your own wallet. You sign; we never hold funds.",
    tags: ["swap", "dex", "trading", "base", "agent-wallet", "x402"],
    examples: ["Swap 10 USDC to ETH safely for wallet 0x…"],
  },
  {
    id: "eth-safe-swap",
    service: "eth-safe-swap",
    name: "Guarded swap on Ethereum mainnet",
    description:
      "Check the Ethereum token, enforce your policy (minVerdict, maxTradeUsd, maxSlippageBps, maxGasPct), handle L1 USDT approve(0) resets and MEV protection hints, and return the better of 0x and LCX Liberty DEX with decoded calldata verified.",
    tags: ["swap", "dex", "trading", "ethereum", "lcx", "agent-wallet", "x402"],
    examples: ["Swap 50 USDC to LINK safely on Ethereum for wallet 0x…"],
  },
  {
    id: "arb-safe-swap",
    service: "arb-safe-swap",
    name: "Guarded swap on Arbitrum",
    description:
      "Check the Arbitrum token, enforce your policy, then get the better of 0x and LCX Liberty DEX on chain 42161 with its transaction decoded and guarded.",
    tags: ["swap", "dex", "trading", "arbitrum", "lcx", "agent-wallet", "x402"],
    examples: ["Swap 25 USDC to ARB safely on Arbitrum for wallet 0x…"],
  },
  {
    id: "sol-safe-swap",
    service: "sol-safe-swap",
    name: "Guarded swap on Solana",
    description: "Check the token, apply your rules, then get Jupiter's best route as an unsigned, decoded transaction. You sign; we never hold funds.",
    tags: ["swap", "jupiter", "trading", "solana", "x402"],
    examples: ["Swap 10 USDC to SOL safely on Solana for wallet <base58>"],
  },
  {
    id: "stock-safe-swap",
    service: "stock-safe-swap",
    name: "Guarded tokenized stock & ETF swap (Base, non-US)",
    description:
      "Buy or sell Coinbase tokenized stocks & iShares ETFs (NVDA, AAPL, GOOGL, MSFT, IVV, SOXX…) on Base: checks issuer authenticity, holder eligibility, Chainlink/NAV reference band and corporate-action freezes before returning a guarded transaction.",
    tags: ["stocks", "rwa", "etf", "swap", "base", "x402"],
    examples: ["Buy $25 of tokenized NVDA stock safely for wallet 0x…"],
  },
  {
    id: "pre-trade-gate",
    service: "pre-trade-gate",
    name: "Pre-trade GO / HOLD / STOP gate",
    description: "One gate before an agent trades a Base token: GO, HOLD or STOP with the failed check named.",
    tags: ["pre-trade", "risk", "trading", "base", "x402"],
    examples: ["Should my agent buy 0x… for $500?"],
  },
  {
    id: "safe-earn",
    service: "safe-earn",
    name: "Guarded Base Earn vaults (Morpho)",
    description:
      "Deposit or exit idle USDC on Base via the official Base Earn API: enforces synchronous-exit policy, bounds approvals, runs live eth_simulateV1 batch simulation, and returns an unsigned EIP-5792 wallet_sendCalls batch.",
    tags: ["base-earn", "yield", "morpho", "usdc", "base", "x402"],
    examples: ["Deposit 100 USDC into the best Base Earn vault for wallet 0x…"],
  },
];

export function agentCard(origin: string) {
  const url = `${origin}${A2A_PATH}`;
  return {
    // v0.3 fields
    protocolVersion: "0.3.0",
    url,
    preferredTransport: "JSONRPC",
    additionalInterfaces: [{ url, transport: "JSONRPC" }],
    // v1.0 field
    supportedInterfaces: [{ url, protocolBinding: "JSONRPC", protocolVersion: "1.0" }],
    name: "x402 Bazaar",
    description:
      `Token safety and guarded swaps for AI agents across Base, Ethereum, Arbitrum, Optimism, Solana and 10 more chains — paid per call in USDC over x402 on Base and Solana${mppOn() ? " or in USDC.e over MPP on Tempo (/api/mpp/{service})" : ""}, or funded once with USDC/USDT on Ethereum mainnet (POST /api/credits/ethereum → prepaid x-credit-token, zero per-call gas or signature). Honeypot / rug-pull / scam checks, pre-trade gates, tokenized stocks and swaps checked before you sign. This A2A agent is a free concierge: tell it what you need and it returns the exact paid endpoint, price and how to pay.`,
    provider: { organization: "x402 Bazaar", url: origin },
    iconUrl: `${origin}/icon`,
    version: "1.0.0",
    documentationUrl: `${origin}/llms.txt`,
    capabilities: { streaming: false, pushNotifications: false, stateTransitionHistory: false },
    defaultInputModes: ["text/plain", "application/json"],
    defaultOutputModes: ["application/json", "text/plain"],
    skills: A2A_SKILLS.map(({ service: _s, ...k }) => ({ ...k, inputModes: ["text/plain"], outputModes: ["application/json", "text/plain"] })),
  };
}

const EVM = /0x[0-9a-fA-F]{40}/;
const SOL = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/;

/** Pick the skill for a free-text request. Pure. */
export function routeRequest(text: string): { skill: Skill; address?: string } {
  const t = text.toLowerCase();
  const evm = text.match(EVM)?.[0];
  const sol = evm ? undefined : text.match(SOL)?.[0];
  const byId = (id: string) => A2A_SKILLS.find((s) => s.id === id)!;
  const swap = /\bswap|exchange|convert|trade .* (to|for|into)\b/.test(t);
  // A protocol name alone ("is my Morpho position safe?") is a question, not a request to move money.
  const earn = /\b(base earn|safe-earn|park idle usdc)\b/.test(t) || (/\b(deposit|withdraw|redeem|exit|supply)\b/.test(t) && /\b(vault|morpho|earn)\b/.test(t));
  const stock = /\btokenized stock|\bstock\b|\betf\b|\b(nvda|aapl|googl|msft|tsla|amzn|meta|ivv|soxx)\b/.test(t);
  const solana = /solana|\bsol\b|jupiter|spl/.test(t) || Boolean(sol);
  const ethereum = /\bon ethereum\b|\bethereum\b|\beth mainnet\b|\bl1\b/.test(t);
  const arbitrum = /arbitrum|\barb\b/.test(t);
  if (earn && !swap) return { skill: byId("safe-earn"), address: evm };
  if (stock && (swap || /\bbuy|sell|trade\b/.test(t))) return { skill: byId("stock-safe-swap") };
  if (swap) {
    if (solana) return { skill: byId("sol-safe-swap") };
    if (ethereum) return { skill: byId("eth-safe-swap") };
    if (arbitrum) return { skill: byId("arb-safe-swap") };
    return { skill: byId("safe-swap") };
  }
  if (ethereum) return { skill: byId("eth-token-verdict"), address: evm };
  if (arbitrum) return { skill: byId("arb-token-verdict"), address: evm };
  if (/gate|go\/|should (i|my agent) (buy|trade)/.test(t)) return { skill: byId("pre-trade-gate"), address: evm };
  if (solana) return { skill: byId("sol-token-verdict"), address: sol };
  return { skill: byId("token-verdict"), address: evm };
}

/** The concrete call an agent should make next. */
export function callPlan(origin: string, text: string) {
  const { skill, address } = routeRequest(text);
  const s = getService(skill.service);
  const endpoint = `${origin}/api/x402/${skill.service}`;
  const required = s?.params.filter((p) => p.required).map((p) => p.name) ?? [];
  const query = new URLSearchParams();
  const addrParam = required.includes("mint") ? "mint" : required.includes("address") ? "address" : required.includes("wallet") ? "wallet" : null;
  if (address && addrParam) query.set(addrParam, address);
  // The service deposits by default, so a request to take money out must say so.
  if (skill.id === "safe-earn") query.set("action", /\b(withdraw|redeem|exit|take out|pull)\b/i.test(text) ? "withdraw" : "deposit");
  const url = query.size ? `${endpoint}?${query}` : endpoint;
  const free = s && !s.noFreeTier;
  return {
    skill: skill.id,
    method: "GET",
    url,
    requiredParams: required,
    price: s?.price ?? null,
    payment: {
      x402: "Call the URL; the 402 response lists the USDC amount on Base and Solana. Pay and retry with the payment header.",
      prepaidCredits: `${origin}/api/x402/buy-credits?tier=5 mints a credit token; send it as x-credit-token.`,
      ethereumCredits: `${origin}/api/credits/ethereum — send one plain USDC or USDT transfer (min $1) on Ethereum mainnet to claim an x-credit-token (or use ${origin}/api/credits/ethereum/order for signature-free AI wallets; unused paid principal refunds at ${origin}/api/credits/refund).`,
      ...(free ? { freeTrial: "Add ?free=1 for one free call per day." } : {}),
    },
    docs: `${origin}/llms.txt`,
    summary:
      `${skill.name}: GET ${url}` +
      (s?.price ? ` (${s.price} per call, x402 USDC on Base or Solana)` : "") +
      (required.length ? `. Required: ${required.join(", ")}.` : "."),
  };
}

type Rpc = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };

const err = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

function textOf(parts: unknown): string {
  if (!Array.isArray(parts)) return "";
  return parts
    .map((p) => {
      if (!p || typeof p !== "object") return "";
      const o = p as Record<string, unknown>;
      if (typeof o.text === "string") return o.text;
      if (o.data && typeof o.data === "object") return JSON.stringify(o.data);
      return "";
    })
    .join(" ")
    .slice(0, 4000);
}

/** Handle one JSON-RPC request. Pure apart from the id generator. */
export function handleA2a(origin: string, body: unknown, newId: () => string = () => crypto.randomUUID()) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return err(null, -32600, "Invalid Request");
  const { jsonrpc, id, method, params } = body as Rpc;
  if (jsonrpc !== "2.0" || typeof method !== "string") return err(id, -32600, "Invalid Request");
  const v1 = method === "SendMessage";
  if (method !== "message/send" && !v1) {
    if (method === "tasks/get" || method === "GetTask") return err(id, -32001, "Task not found: this agent answers synchronously and keeps no tasks");
    return err(id, -32601, `Method not found: ${method}`);
  }
  const msg = (params as { message?: { parts?: unknown; contextId?: unknown } } | undefined)?.message;
  const text = textOf(msg?.parts);
  if (!text.trim()) return err(id, -32602, "Invalid params: message.parts must contain text");
  const plan = callPlan(origin, text);
  const contextId = typeof msg?.contextId === "string" ? msg.contextId : newId();
  const message = v1
    ? { messageId: newId(), contextId, role: "ROLE_AGENT", parts: [{ text: plan.summary }, { data: plan }] }
    : { kind: "message", messageId: newId(), contextId, role: "agent", parts: [{ kind: "text", text: plan.summary }, { kind: "data", data: plan }] };
  return { jsonrpc: "2.0", id: id ?? null, result: v1 ? { message } : message };
}
