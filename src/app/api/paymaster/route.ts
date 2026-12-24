/**
 * Paymaster proxy — sponsors gas for WalletProtect revokes ONLY.
 *
 * EIP-7677: smart wallets (Base App / Coinbase Smart Wallet) call
 * pm_getPaymasterStubData / pm_getPaymasterData on this URL when we pass it as
 * the paymasterService capability in wallet_sendCalls. We DECODE the smart
 * wallet's execute/executeBatch callData and sponsor only if EVERY inner call is
 * exactly approve(spender, 0) with zero ETH value — a strict allowlist, not a
 * substring denylist (a denylist is bypassable via increaseAllowance /
 * setApprovalForAll / embedded junk). Anything we can't decode is rejected.
 *
 * Never expose PAYMASTER_RPC_URL to the client — this proxy IS the policy gate.
 */

import { NextRequest, NextResponse } from "next/server";
import { decodeFunctionData } from "viem";
import { OUR_DATA_SUFFIX } from "@/lib/builder-suffix";
import { kvIncr } from "@/lib/kv";
import { clientIp, rateLimitKv } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const ALLOWED_METHODS = new Set(["pm_getPaymasterStubData", "pm_getPaymasterData"]);
const DAILY_SPONSOR_CAP = 10; // sponsored ops per sender per day
// The sender is client-chosen (a fresh counterfactual wallet costs nothing), so the
// real ceilings are per IP and global. A revoke screen never needs more than a
// handful of calls; a batch that does is not a revoke.
const IP_DAILY_CAP = 30;
const GLOBAL_DAILY_CAP = 400;
const MAX_CALLS = 20;
/** Gas an approve(spender, 0) needs, with room; the call gas is capped by the call count. */
const GAS_PER_CALL = 80_000n;
const GAS_BASE = 100_000n;

// Smart-wallet batch entrypoints we understand (Coinbase Smart Wallet / common 4337).
const EXEC_ABI = [
  {
    type: "function",
    name: "execute",
    stateMutability: "nonpayable",
    inputs: [
      { name: "target", type: "address" },
      { name: "value", type: "uint256" },
      { name: "data", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "executeBatch",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "calls",
        type: "tuple[]",
        components: [
          { name: "target", type: "address" },
          { name: "value", type: "uint256" },
          { name: "data", type: "bytes" },
        ],
      },
    ],
    outputs: [],
  },
] as const;

const APPROVE_SELECTOR = "0x095ea7b3";

/** True iff `data` is exactly approve(spender, 0). */
function isZeroApprove(data: string): boolean {
  // Our own Builder Code suffix (WalletProtect revokes carry it) is not part of the call.
  let d = (data || "").toLowerCase();
  const sfx = OUR_DATA_SUFFIX.slice(2).toLowerCase();
  if (d.endsWith(sfx)) d = d.slice(0, d.length - sfx.length);
  if (!d.startsWith(APPROVE_SELECTOR)) return false;
  const body = d.slice(10); // strip selector
  if (body.length !== 128) return false; // must be exactly (address, uint256)
  return /^0{64}$/.test(body.slice(64)); // amount == 0
}

/**
 * How many revokes the call data is, or 0 when it is anything else: sponsor only
 * if every inner call is a zero-value approve(spender,0), at most MAX_CALLS of them.
 */
function revokeCalls(callData: string): number {
  if (!callData || callData === "0x") return 0;
  // Bare approve(spender,0) (some wallets pass the call directly).
  if (isZeroApprove(callData)) return 1;
  try {
    const decoded = decodeFunctionData({ abi: EXEC_ABI, data: callData as `0x${string}` });
    if (decoded.functionName === "execute") {
      const [, value, data] = decoded.args as [string, bigint, string];
      return value === 0n && isZeroApprove(data) ? 1 : 0;
    }
    if (decoded.functionName === "executeBatch") {
      const calls = decoded.args[0] as ReadonlyArray<{ value: bigint; data: string }>;
      return calls.length > 0 && calls.length <= MAX_CALLS && calls.every((c) => c.value === 0n && isZeroApprove(c.data)) ? calls.length : 0;
    }
    return 0;
  } catch {
    return 0; // opaque/unknown callData → never sponsor
  }
}

/**
 * The caller picks the gas fields. approve(x, 0) is cheap, so a call gas limit far
 * above what n of them need means the "token" burns gas on our paymaster.
 */
function callGasOk(callGasLimit: unknown, calls: number): boolean {
  if (callGasLimit === undefined || callGasLimit === null || callGasLimit === "") return true; // stub: filled in later
  try {
    return BigInt(String(callGasLimit)) <= GAS_BASE + GAS_PER_CALL * BigInt(calls);
  } catch {
    return false;
  }
}

export async function POST(req: NextRequest) {
  const upstream = process.env.PAYMASTER_RPC_URL;
  if (!upstream) {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "paymaster not configured" } }, { status: 200 });
  }

  let body: { jsonrpc?: string; id?: unknown; method?: string; params?: unknown[] };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }, { status: 200 });
  }
  const id = body.id ?? null;
  const reject = (message: string) =>
    NextResponse.json({ jsonrpc: "2.0", id, error: { code: -32001, message } }, { status: 200 });

  if (!body.method || !ALLOWED_METHODS.has(body.method)) return reject("method not sponsored");

  const userOp = (body.params?.[0] ?? {}) as { sender?: string; callData?: string; callGasLimit?: string };
  const callData = (userOp.callData ?? "").toLowerCase();
  const calls = revokeCalls(callData);
  if (!calls) return reject(`only approve(spender, 0) revokes are sponsored (at most ${MAX_CALLS} per operation)`);
  if (!callGasOk(userOp.callGasLimit, calls)) return reject("call gas limit too high for revokes");

  // Per-sender daily cap (only on the final sponsorship call, not the stub).
  if (body.method === "pm_getPaymasterData") {
    // The sender-keyed cap is client-chosen (userOp.sender), so an attacker rotates
    // it to dodge the cap; add a per-IP cap too so this billed sponsorship branch
    // can't be looped to drain the upstream paymaster-RPC quota.
    const rlIp = await rateLimitKv(`pmdata:${clientIp(req)}`, 20, 60);
    if (!rlIp.ok) return reject("rate limited — retry shortly");
    const sender = (userOp.sender ?? "unknown").toLowerCase();
    const day = new Date().toISOString().slice(0, 10);
    const n = await kvIncr(`pm:day:${sender}:${day}`, 60 * 60 * 25);
    if (n === null || n > DAILY_SPONSOR_CAP) return reject("daily sponsorship limit reached");
    const ipDay = await kvIncr(`pm:ipday:${clientIp(req)}:${day}`, 60 * 60 * 25);
    if (ipDay === null || ipDay > IP_DAILY_CAP) return reject("daily sponsorship limit reached");
    const all = await kvIncr(`pm:all:${day}`, 60 * 60 * 25);
    if (all === null || all > GLOBAL_DAILY_CAP) return reject("sponsorship is paused for today — revoke with your own gas");
  } else {
    // Stub calls carry no sponsorship, but each one is still a proxied request
    // to the upstream (billed) paymaster RPC — cap them per IP so the stub can't
    // be used as a free relay. Sender-keyed caps don't work here (client-chosen).
    const rl = await rateLimitKv(`pmstub:${clientIp(req)}`, 30, 60);
    if (!rl.ok) return reject("rate limited — retry shortly");
  }

  try {
    const r = await fetch(upstream, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    const j = await r.json();
    return NextResponse.json(j, { status: 200 });
  } catch {
    return reject("paymaster upstream unavailable");
  }
}
