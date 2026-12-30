import crypto from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { encodeFunctionData, erc20Abi, keccak256, parseAbi, parseTransaction, recoverTypedDataAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createGuard, loadPolicy, startServer } from "../guard/src/index.mjs";
import { openStore, requestId } from "../guard/src/store.mjs";
import { tokenVerdict } from "../guard/src/token-check.mjs";

const account = privateKeyToAccount(generatePrivateKey());
const agent = account.address;
const SHOP = "0x3333000000000000000000000000000000004444";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const WETH = "0x4200000000000000000000000000000000000006";
const ROUTER = "0x2626664c2603336e57b271c5c0b26f421741e481";
const RAW = {
  chainId: 8453, nativeUsd: 3000, wrappedNative: WETH,
  tokens: [{ symbol: "USDC", address: USDC, decimals: 6, usd: 1, trusted: true }, { symbol: "WETH", address: WETH, decimals: 18, usd: 3000 }],
  payees: [SHOP], payments: { maxUsd: 50, dailyUsd: 100 },
  swaps: { router: ROUTER, maxSlippageBps: 100, maxUsd: 100, dailyUsd: 500 },
  tokenCheck: { url: "https://402.test/verdict" },
};
const pay = (usd: number) => ({ method: "eth_sendTransaction", params: [{ from: agent, to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [SHOP, BigInt(usd * 1e6)] }) }] });
const swap = {
  method: "eth_sendTransaction",
  params: [{ from: agent, to: ROUTER, data: encodeFunctionData({
    abi: parseAbi(["struct S { address tokenIn; address tokenOut; uint24 fee; address recipient; uint256 amountIn; uint256 amountOutMinimum; uint160 sqrtPriceLimitX96; }", "function exactInputSingle(S params)"]),
    args: [{ tokenIn: USDC, tokenOut: WETH, fee: 500, recipient: agent, amountIn: 30_000_000n, amountOutMinimum: 99n * 10n ** 14n, sqrtPriceLimitX96: 0n }],
  }) }],
};
let dir = "";
let now = 1_800_000_000;
const make = (o: object = {}) => createGuard({ policy: loadPolicy(RAW), account, store: openStore(dir), dryRun: true, clock: () => now, verdict: async () => "SAFE", ...o } as never);
const open: Server[] = [];
const port = (s: Server) => (s.address() as AddressInfo).port;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "guard-")); now = 1_800_000_000; });
afterAll(() => open.forEach((s) => s.close()));

describe("402 Guard: limits and the owner", () => {
  it("keeps the daily limit under parallel requests and after a restart", async () => {
    const guard = make();
    const r = await Promise.all([40, 40, 40].map((n) => guard.request(pay(n))));
    expect(r.map((x) => x.action)).toEqual(["allow", "allow", "hold"]);
    expect((await make().request(pay(30))).action).toBe("hold");
    now += 86_401;
    expect((await make().request(pay(30))).action).toBe("allow");
  });

  it("signs a held request once, only after the owner approves that exact one", async () => {
    const guard = make();
    const held = await guard.request(pay(60));
    expect(held).toMatchObject({ action: "hold", approvalId: requestId(pay(60)) });
    openStore(dir).approve(held.approvalId, now);
    expect((await guard.request(pay(61))).action).toBe("hold");
    expect((await guard.request(pay(60))).action).toBe("allow");
    expect((await guard.request(pay(60))).action).toBe("hold");
    openStore(dir).approve(held.approvalId, now);
    now += 901;
    expect((await guard.request(pay(60))).action).toBe("hold");
  });

  it("will not start from zero on a damaged record", () => {
    openStore(dir);
    writeFileSync(join(dir, "spent.json"), "{");
    expect(() => openStore(dir)).toThrow();
    expect(() => openStore(mkdtempSync(join(tmpdir(), "guard-"))).approve("../../x", now)).toThrow(/not a request id/);
  });
});

describe("402 Guard: token check before a buy", () => {
  it("refuses AVOID, and holds what is not clearly SAFE", async () => {
    const run = (v: string) => make({ verdict: async () => v }).request(swap);
    expect((await run("SAFE")).action).toBe("allow");
    expect((await run("AVOID")).action).toBe("refuse");
    expect((await run("CAUTION")).action).toBe("hold");
    expect((await run("unknown")).action).toBe("hold");
  });

  it("believes only a fresh answer signed by 402.com.tr for that token", async () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
    const key = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
    const url = "https://402.test/verdict";
    const answer = (o: { address?: string; at?: number; tamper?: boolean } = {}) => async () => {
      const body = JSON.stringify({ data: { address: o.address ?? WETH, verdict: "SAFE" } });
      const msg = ["402.com.tr/response-signature/v1", "GET", `${url}?address=${WETH}`, new Date(o.at ?? Date.now()).toISOString(), "n", `sha256:${crypto.createHash("sha256").update(body).digest("hex")}`].join("\n");
      return new Response(o.tamper ? `${body} ` : body, { headers: { "x-sig-msg": Buffer.from(msg).toString("base64"), "x-sig": crypto.sign(null, Buffer.from(msg), privateKey).toString("base64") } });
    };
    const ask = (fetcher: unknown, k = key) => tokenVerdict(WETH, { url, key: k, fetcher } as never);
    expect(await ask(answer())).toBe("SAFE");
    expect(await ask(answer({ tamper: true }))).toBe("unknown");
    expect(await ask(answer({ address: USDC }))).toBe("unknown");
    expect(await ask(answer({ at: Date.now() - 600_000 }))).toBe("unknown");
    expect(await ask(answer(), "C6oc5ZKrM6yPIIpVGdMBusGHmdIvCPf5T1qt9mEEs+Q=")).toBe("unknown");
    expect(await ask(async () => new Response("{}", { status: 402 }))).toBe("unknown");
  });
});

describe("402 Guard: over HTTP, on a fake chain", () => {
  it("needs the access token, sends exactly what was checked, and never forwards a raw transaction", async () => {
    const raws: string[] = [];
    const chain = createServer((req, res) => {
      let s = "";
      req.on("data", (c) => (s += c)).on("end", () => {
        const { id, method, params } = JSON.parse(s);
        const raw = method === "eth_sendRawTransaction" ? keccak256(params[0]) : null;
        if (raw) raws.push(params[0]);
        const result = ({ eth_chainId: "0x2105", eth_getTransactionCount: "0x7", eth_estimateGas: "0xea60", eth_maxPriorityFeePerGas: "0xf4240", eth_getBalance: "0x5", eth_getBlockByNumber: { baseFeePerGas: "0xf4240", number: "0x1", timestamp: "0x1", transactions: [] } } as Record<string, unknown>)[method] ?? raw;
        res.setHeader("content-type", "application/json").end(JSON.stringify(result ? { jsonrpc: "2.0", id, result } : { jsonrpc: "2.0", id, error: { code: -32601, message: "no such method" } }));
      });
    });
    await new Promise<void>((r) => chain.listen(0, "127.0.0.1", r));
    open.push(chain);
    const rpcUrl = `http://127.0.0.1:${port(chain)}`;
    const token = "test-access-token-1";
    const server = await startServer({ guard: make({ dryRun: false, rpcUrl }), token, rpcUrl, port: 0 });
    open.push(server as Server);
    const call = async (body: object, auth = `Bearer ${token}`) => {
      const r = await fetch(`http://127.0.0.1:${port(server as Server)}`, { method: "POST", headers: { authorization: auth }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }) });
      return { status: r.status, ...(await r.json()) };
    };

    expect((await call(pay(10), "Bearer wrong")).status).toBe(401);
    const sent = await call(pay(10));
    expect(sent.result).toMatch(/^0x[0-9a-f]{64}$/);
    expect(parseTransaction(raws[0] as `0x${string}`)).toMatchObject({ chainId: 8453, nonce: 7, to: USDC, data: pay(10).params[0].data });

    expect((await call({ method: "eth_getBalance", params: [agent, "latest"] })).result).toBe("0x5");
    expect((await call({ method: "eth_sendRawTransaction", params: [raws[0]] })).error.code).toBe(-32000);
    expect((await call({ method: "debug_traceCall", params: [] })).error.code).toBe(-32601);
    expect((await call(pay(60))).error).toMatchObject({ code: -32001, data: { approvalId: requestId(pay(60)) } });
    expect(raws).toHaveLength(1);
  });

  it("signs an x402 payment that recovers to this wallet", async () => {
    const at = now;
    const types = { TransferWithAuthorization: [["from", "address"], ["to", "address"], ["value", "uint256"], ["validAfter", "uint256"], ["validBefore", "uint256"], ["nonce", "bytes32"]].map(([name, type]) => ({ name, type })) };
    const td = { types, primaryType: "TransferWithAuthorization", domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC }, message: { from: agent, to: SHOP, value: "10000", validAfter: "0", validBefore: String(at + 600), nonce: `0x${"1".repeat(64)}` } };
    const r = await make().request({ method: "eth_signTypedData_v4", params: [agent, JSON.stringify(td)] });
    expect(await recoverTypedDataAddress({ ...td, signature: r.result } as never)).toBe(agent);
  });
});

describe("402 Guard: ready-made policies", () => {
  it("every example loads, for a different chain each", () => {
    const files = readdirSync("guard/examples").filter((f) => f !== "base-stocks.json"); // needs the owner's word first; see guard-stocks.test.ts
    const ids = files.map((f) => loadPolicy(JSON.parse(readFileSync(join("guard/examples", f), "utf8"))).chainId);
    expect(new Set(ids).size).toBe(16);
    expect(files).toHaveLength(16);
  });
});
