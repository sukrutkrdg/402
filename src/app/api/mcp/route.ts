/**
 * Hosted MCP endpoint (Streamable HTTP) — the remote/no-install version of the
 * x402-bazaar-mcp stdio server, so agents can connect over the network (Glama
 * connectors, Cursor, etc.) instead of `npx`-installing it.
 *
 * Implements the MCP Streamable HTTP transport as plain JSON-RPC over POST
 * (stateless — no session id needed for a request/response tool server). Every
 * tool maps to a service in the x402 catalog and, on call, proxies to the real
 * /api/x402/<service> gateway so ALL payment / free-tier / preview logic is
 * reused. The caller brings their own prepaid credit token via the
 * `x-credit-token` header (configured in the connector); without one they get the
 * free daily call or a 402 with instructions. No wallet is held server-side.
 */

import { NextRequest } from "next/server";
import { mcpToolList, visibleServices } from "@/lib/mcp-tools";
import { getSiteUrl } from "@/lib/config";
import { MCP_CHANNEL_HOST } from "@/lib/usage";
import { rateLimit, clientIp, forwardedIpHeaders } from "@/lib/rate-limit";
import { nearCreditsOn } from "@/lib/near-funding";
import { ethCreditHint } from "@/lib/eth-credits";

const MAX_BATCH = 20; // cap JSON-RPC batch fan-out so one POST can't amplify to N outbound calls

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const SERVER = { name: "x402-bazaar", version: "0.3.2" };
const PROTOCOL = "2025-06-18";
const SUPPORTED_PROTOCOLS = new Set(["2024-11-05", "2025-03-26", "2025-06-18"]);

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, x-credit-token, Mcp-Session-Id, Mcp-Protocol-Version",
  "Access-Control-Expose-Headers": "Mcp-Session-Id",
};

interface RpcReq { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Record<string, unknown> }

/** Run a tool = proxy to the real x402 gateway, forwarding the caller's credit token. */
async function callTool(name: string, args: Record<string, unknown>, creditToken: string, callerIp: string) {
  // Accept the underscore spelling too. Our own server card published
  // `token_risk` while this endpoint served `token-risk`, so an agent that bound
  // its tool names from the card missed on every single call. The card now
  // matches, and this keeps anything already bound to the old spelling working.
  const wanted = name.replace(/_/g, "-");
  const svc = visibleServices().find((s) => s.id === wanted);
  if (!svc) return { isError: true, text: `Unknown tool: ${name}` };

  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(args ?? {})) {
    if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
  }
  const url = `${getSiteUrl()}/api/x402/${svc.id}${qs.toString() ? `?${qs}` : ""}`;
  // Stamp a sentinel referer so usage can count the hosted-MCP (Glama-connector)
  // channel apart from direct agent/x402 calls (which carry no referer).
  const headers: Record<string, string> = {
    accept: "application/json",
    referer: `https://${MCP_CHANNEL_HOST}/api/mcp`,
    // The free quota and rate limits are per caller, not per our server.
    ...forwardedIpHeaders(callerIp),
  };
  if (creditToken) headers["x-credit-token"] = creditToken;
  // Without a credit token the caller wants the free daily call, which now has
  // to be requested explicitly — a bare request answers with the challenge so
  // the discovery index can read the declaration.
  else headers["x-402-free"] = "1";

  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(45000) });
    const body = await res.text();
    if (res.status === 402) {
      return {
        isError: true,
        text: `${body}\n\n[x402-bazaar] 402 Payment Required — this needs payment (free daily quota used, or a paid-only tool). Set an x-credit-token header on the connector (buy one once via the buy-credits tool — no wallet needed).`,
      };
    }
    if (!res.ok) return { isError: true, text: `[x402-bazaar] HTTP ${res.status}: ${body.slice(0, 400)}` };
    return { isError: false, text: body };
  } catch (e) {
    return { isError: true, text: `[x402-bazaar] Request failed: ${e instanceof Error ? e.message : String(e)}` };
  }
}

async function handle(rpc: RpcReq, creditToken: string, callerIp: string): Promise<object | null> {
  const reply = (result: object) => ({ jsonrpc: "2.0" as const, id: rpc.id ?? null, result });
  const err = (code: number, message: string) => ({ jsonrpc: "2.0" as const, id: rpc.id ?? null, error: { code, message } });

  switch (rpc.method) {
    case "initialize":
      return reply({
        // Echo a version we actually speak; otherwise answer with ours (MCP version negotiation).
        protocolVersion: SUPPORTED_PROTOCOLS.has(String(rpc.params?.protocolVersion)) ? String(rpc.params?.protocolVersion) : PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER,
        instructions:
          "x402 Bazaar — non-custodial pre-sign token safety, guarded swaps, and Fleet spend firewall for AI agents across Base, Ethereum, Arbitrum, Optimism, Solana, NEAR and 10 more chains (tool prefixes: eth_, arb_, op_, sol_, near_; no prefix = Base). Before buying any token: token_verdict (Base), eth_token_verdict (Ethereum), arb_token_verdict (Arbitrum), sol_token_verdict (Solana) → SAFE / CAUTION / AVOID. Guarded swaps: safe_swap (Base), eth_safe_swap (Ethereum), arb_safe_swap (Arbitrum), stock_safe_swap (Coinbase B20 tokenized equities/ETFs on Base), sol_safe_swap (Solana Jupiter) — enforces policy, runs live EVM bundle simulation, returns decoded unsigned transaction + ERC-5792 Smart Wallet batch (0x & LCX Liberty DEX), or STOP with nothing to sign. Paid per call over x402 on Base/Solana, or configure an `x-credit-token` header (supports Fleet per-agent daily caps at /api/credits/fleet and unused principal refunds at /api/credits/refund)." +
          ethCreditHint(getSiteUrl()) +
          (nearCreditsOn()
            ? ` No USDC on Base? Buy the credit token with USDC, USDT or NEAR on NEAR via NEAR Intents: POST ${getSiteUrl()}/api/credits/near/quote.`
            : ""),
      });
    case "notifications/initialized":
    case "notifications/cancelled":
      return null; // notification — no response
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: mcpToolList() });
    case "tools/call": {
      const name = String(rpc.params?.name ?? "");
      const args = (rpc.params?.arguments as Record<string, unknown>) ?? {};
      const out = await callTool(name, args, creditToken, callerIp);
      return reply({ content: [{ type: "text", text: out.text }], isError: out.isError });
    }
    default:
      return err(-32601, `Method not found: ${rpc.method}`);
  }
}

export async function POST(req: NextRequest) {
  // The endpoint is unauthenticated (a credit token is optional and per-caller), so
  // cap it per IP — without this a loop of tool-calls fans out to the gateway.
  const rl = rateLimit(`mcp:${clientIp(req)}`, 60, 60_000);
  if (!rl.ok) {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Too many requests — retry shortly" } }, { status: 429, headers: CORS });
  }
  // Header only. The `?creditToken=` fallback existed for Smithery's gateway,
  // which closed its listings on 31 Oct 2026; a token in a URL lands in access
  // logs and Referer headers. Never log or echo this value.
  const creditToken = (req.headers.get("x-credit-token") || "").trim();
  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400, headers: CORS });
  }

  // Streamable HTTP allows a single request or a batch; cap batch size so one POST
  // can't spawn an unbounded number of concurrent outbound calls to the gateway.
  const batch = (Array.isArray(payload) ? (payload as RpcReq[]) : [payload as RpcReq]).slice(0, MAX_BATCH);
  const responses = (await Promise.all(batch.map((r) => handle(r, creditToken, clientIp(req))))).filter((x): x is object => x !== null);

  // Only notifications (no responses) → 202 Accepted, empty body.
  if (responses.length === 0) return new Response(null, { status: 202, headers: CORS });
  const out = Array.isArray(payload) ? responses : responses[0];
  return Response.json(out, { headers: { ...CORS, "Content-Type": "application/json" } });
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}

export function GET(req?: NextRequest) {
  // A spec client opening the SSE stream must get 405, not a 200 JSON body.
  if (req?.headers.get("accept")?.includes("text/event-stream")) {
    return Response.json(
      { jsonrpc: "2.0", id: null, error: { code: -32000, message: "Use POST for the MCP Streamable HTTP transport." } },
      { status: 405, headers: { ...CORS, Allow: "POST, OPTIONS" } },
    );
  }

  const format = req?.nextUrl?.searchParams?.get("format")?.toLowerCase();

  if (format === "openai" || format === "tools") {
    const tools = mcpToolList().map((t) => ({
      type: "function" as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: t.inputSchema,
      },
    }));
    return Response.json({ tools, count: tools.length }, { headers: { ...CORS, "Content-Type": "application/json" } });
  }

  if (format === "claude" || format === "anthropic") {
    const tools = mcpToolList().map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.inputSchema,
    }));
    return Response.json({ tools, count: tools.length }, { headers: { ...CORS, "Content-Type": "application/json" } });
  }

  const site = getSiteUrl();
  const toolCount = visibleServices().length;
  return Response.json(
    {
      server: SERVER,
      protocolVersion: PROTOCOL,
      toolCount,
      transport: "Streamable HTTP (POST to this URL)",
      endpoints: {
        mcp: `${site}/api/mcp`,
        openapi: `${site}/openapi.json`,
        catalog: `${site}/api/catalog`,
      },
      integrations: {
        claudeDesktop: {
          mcpServers: {
            "x402-bazaar": {
              url: `${site}/api/mcp`,
            },
          },
        },
        cursor: {
          type: "streamable-http",
          url: `${site}/api/mcp`,
        },
        openaiToolsUrl: `${site}/api/mcp?format=openai`,
        anthropicToolsUrl: `${site}/api/mcp?format=anthropic`,
      },
      quickstart: {
        pythonOpenAI: `tools = requests.get("${site}/api/mcp?format=openai").json()["tools"]`,
        pythonAnthropic: `tools = requests.get("${site}/api/mcp?format=anthropic").json()["tools"]`,
      },
    },
    { headers: { ...CORS, "Content-Type": "application/json" } },
  );
}
