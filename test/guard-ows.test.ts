import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { encodeFunctionData, erc20Abi, maxUint256, serializeTransaction, type TransactionSerializable } from "viem";
import { owsDecision, owsPolicyFile } from "../guard/src/index.mjs";
import { openStore } from "../guard/src/store.mjs";

const wallet = "0x1111000000000000000000000000000000002222";
const SHOP = "0x3333000000000000000000000000000000004444";
const STRANGER = "0x9999000000000000000000000000000000008888";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const ROUTER = "0x2626664c2603336e57b271c5c0b26f421741e481";
const policy = {
  chainId: 8453, nativeUsd: 3000,
  tokens: [{ symbol: "USDC", address: USDC, decimals: 6, usd: 1, trusted: true }],
  payees: [SHOP], payments: { maxUsd: 50, dailyUsd: 100 },
  x402: { token: USDC, maxUsd: 1, dailyUsd: 2 },
  approvals: { spenders: [ROUTER], maxUsd: 100 },
};
const now = 1_800_000_000;
let dir = "";
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "guard-ows-")); });

const config = (o = {}) => ({ wallet, policy, rpcUrl: "http://127.0.0.1:1", dir, ...o });
const context = (o: object, c: object = config()) => ({ chain_id: "eip155:8453", wallet_id: "w", api_key_id: "k", spending: { daily_total: "0", date: "2027-01-15" }, timestamp: "2027-01-15T08:00:00Z", policy_config: c, ...o });
const decide = (o: object, c?: object, at = now) => owsDecision(context(o, c), { clock: () => at, verdict: async () => "SAFE" });
const usdc = (to: string, usd: number) => encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to as `0x${string}`, BigInt(usd * 1e6)] });
const raw = (o: object = {}) => serializeTransaction({ chainId: 8453, type: "eip1559", to: USDC, data: usdc(SHOP, 10), gas: 60_000n, maxFeePerGas: 10_000_000n, maxPriorityFeePerGas: 1_000_000n, nonce: 1, ...o } as TransactionSerializable);
const tx = (o: object = {}) => ({ request_type: "sign_transaction", transaction: { effects: [], raw_hex: raw(o).slice(2) } });

describe("402 Guard inside an Open Wallet Standard wallet: transactions", () => {
  it("allows a listed payment and denies the rest", async () => {
    expect(await decide(tx())).toEqual({ allow: true });
    expect(await decide(tx({ data: usdc(STRANGER, 1) }))).toMatchObject({ allow: false, reason: expect.stringMatching(/not a listed payee/) });
    expect(await decide(tx({ data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [ROUTER, maxUint256] }) }))).toMatchObject({ allow: false, reason: expect.stringMatching(/over the \$100/) });
    expect(await decide(tx({ to: undefined }))).toMatchObject({ allow: false, reason: expect.stringMatching(/deployment/) });
  });

  it("accepts an older transaction type only when it names its chain", async () => {
    const legacy = { type: "legacy", maxFeePerGas: undefined, maxPriorityFeePerGas: undefined, gasPrice: 10_000_000n };
    expect(await decide(tx(legacy))).toEqual({ allow: true });
    expect(await decide(tx({ ...legacy, chainId: undefined }))).toMatchObject({ allow: false, reason: expect.stringMatching(/names no chain/) });
  });

  it.each([
    ["no gas", { gas: undefined }, /state its gas/],
    ["no fee", { maxFeePerGas: undefined, maxPriorityFeePerGas: undefined }, /state its gas/],
    ["a huge fee", { maxFeePerGas: 10n ** 15n }, /gas fee is over/],
    ["an access list", { accessList: [{ address: USDC, storageKeys: [] }] }, /access lists/],
    ["another chain", { chainId: 1 }, /wrong chain/],
  ])("denies %s", async (_n, o, reason) => {
    expect(await decide(tx(o))).toMatchObject({ allow: false, reason: expect.stringMatching(reason) });
  });

  it("denies bytes that are not exactly one unsigned transaction", async () => {
    const good = raw().slice(2);
    const signed = serializeTransaction({ chainId: 8453, type: "eip1559", to: USDC, data: usdc(SHOP, 10), gas: 60_000n, maxFeePerGas: 10_000_000n }, { r: `0x${"1".repeat(64)}`, s: `0x${"2".repeat(64)}`, yParity: 0 }).slice(2);
    const delegation = serializeTransaction({ chainId: 8453, type: "eip7702", to: USDC, data: usdc(SHOP, 10), gas: 60_000n, maxFeePerGas: 10_000_000n, authorizationList: [] }).slice(2);
    for (const raw_hex of [`${good}00`, good.slice(0, -2), signed, delegation, "", "zz", undefined]) {
      expect(await decide({ request_type: "sign_transaction", transaction: { effects: [], raw_hex } })).toMatchObject({ allow: false });
    }
  });
});

describe("402 Guard inside an Open Wallet Standard wallet: limits and the owner", () => {
  it("keeps the 24-hour limit when several programs run at once", async () => {
    const r = await Promise.all([1, 2, 3, 4, 5, 6].map((nonce) => decide(tx({ nonce, data: usdc(SHOP, 40) }))));
    expect(r.filter((x) => x.allow).length).toBeLessThanOrEqual(2);
    let more = r.filter((x) => x.allow).length;
    for (const nonce of [7, 8, 9]) if ((await decide(tx({ nonce, data: usdc(SHOP, 40) }))).allow) more++;
    expect(more).toBe(2);
    expect(await decide(tx({ data: usdc(SHOP, 40) }), undefined, now + 86_401)).toEqual({ allow: true });
  });

  it("allows a held request once after the owner's approval, with a new nonce and fee", async () => {
    const big = { data: usdc(SHOP, 60) };
    const held = await decide(tx(big));
    const id = /402-guard approve ([0-9a-f]{16})$/.exec(held.reason ?? "")?.[1] ?? "";
    expect(held).toMatchObject({ allow: false, reason: expect.stringMatching(/waiting for the owner/) });
    openStore(dir).approve(id, now);
    expect((await decide(tx({ data: usdc(SHOP, 61) }))).allow).toBe(false);
    expect((await decide(tx(big), config({ wallet: STRANGER }))).allow).toBe(false);
    const twice = await Promise.all([decide(tx({ ...big, nonce: 2, maxFeePerGas: 11_000_000n })), decide(tx({ ...big, nonce: 3 }))]);
    expect(twice.filter((x) => x.allow)).toHaveLength(1);
    expect((await decide(tx(big))).allow).toBe(false);
  });
});

describe("402 Guard inside an Open Wallet Standard wallet: signatures", () => {
  const f = (s: string) => s.split(",").map((x) => { const [type, name] = x.trim().split(" "); return { name, type }; });
  const pay = (o: object = {}) => ({
    types: { EIP712Domain: f("string name, string version, uint256 chainId, address verifyingContract"), TransferWithAuthorization: f("address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce") },
    primaryType: "TransferWithAuthorization",
    domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC },
    message: { from: wallet, to: STRANGER, value: "30000", validAfter: "0", validBefore: String(now + 300), nonce: `0x${"ab".repeat(32)}`, ...o },
  });
  const typed = (raw_json: string) => ({ request_type: "sign_typed_data", typed_data: { primary_type: "x", raw_json } });

  it("allows a small x402 payment and denies one over the limit", async () => {
    expect(await decide(typed(JSON.stringify(pay(), null, 2)))).toEqual({ allow: true });
    expect(await decide(typed(JSON.stringify(pay({ value: "5000000" }))))).toMatchObject({ allow: false, reason: expect.stringMatching(/x402 payment/) });
  });

  it("denies text that two readers could understand differently", async () => {
    const plain = JSON.stringify(pay());
    const noDomain = pay() as { types: Record<string, unknown> };
    delete noDomain.types.EIP712Domain;
    for (const t of [plain.replace('"value":"30000"', '"value":"900000000","value":"30000"'), plain.replace('"30000"', "3e4"), plain.replace('"30000"', '"0030000 "'), JSON.stringify(noDomain), "{", ""]) {
      expect(await decide(typed(t))).toMatchObject({ allow: false });
    }
  });

  it("denies raw hashes, free text, unknown requests and other chains; a balance read is fine", async () => {
    const transaction = { effects: [], raw_hex: "68656c6c6f" };
    for (const request_type of ["sign_hash", "sign_message", "something_new", undefined]) expect((await decide({ request_type, transaction })).allow).toBe(false);
    expect((await decide({ ...tx(), chain_id: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp" })).allow).toBe(false);
    expect(await decide({ request_type: "read_balance" })).toEqual({ allow: true });
  });
});

describe("402 Guard inside an Open Wallet Standard wallet: the program", () => {
  const run = (input: string) => new Promise<{ code: number | null; out: string }>((done) => {
    const p = spawn(process.execPath, ["guard/bin/402-guard-ows.mjs"]);
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.on("close", (code) => done({ code, out }));
    p.stdin.end(input);
  });

  it("answers on stdout, also when it cannot read the request", async () => {
    const [ok, broken, empty] = await Promise.all([run(JSON.stringify(context(tx()))), run("not json"), run("{}")]);
    expect(JSON.parse(ok.out)).toEqual({ allow: true });
    for (const r of [broken, empty]) expect(JSON.parse(r.out).allow).toBe(false);
    expect([ok.code, broken.code, empty.code]).toEqual([0, 0, 0]);
  }, 30_000);

  it("answers before the wallet gives up on a price that does not come", async () => {
    const slow = config({ policy: { ...policy, nativeUsd: undefined, nativeFeed: "0x71041dddad3595f9ced3dccfbe3d1f4b0a16bb70" }, rpcUrl: "http://10.255.255.1" });
    const start = Date.now();
    expect((await decide(tx(), JSON.parse(JSON.stringify(slow)))).allow).toBe(false);
    expect(Date.now() - start).toBeLessThan(4_500);
  }, 10_000);

  it("writes a policy file OWS can read, and refuses a faulty one", () => {
    const file = owsPolicyFile({ policy, wallet, rpcUrl: "https://rpc.test", dir, executable: "/x/402-guard-ows.mjs" });
    expect(file).toMatchObject({ id: "402-guard-8453", version: 1, action: "deny", executable: "/x/402-guard-ows.mjs", rules: [{ type: "allowed_chains", chain_ids: ["eip155:8453"] }] });
    expect(() => owsPolicyFile({ policy: { ...policy, payes: [] }, wallet, rpcUrl: "x", executable: "x" })).toThrow(/unknown setting/);
    expect(() => owsPolicyFile({ policy, wallet: "0x1", rpcUrl: "x", executable: "x" })).toThrow(/not an address/);
    writeFileSync(join(dir, "f.json"), JSON.stringify(file));
    expect(JSON.parse(readFileSync(join(dir, "f.json"), "utf8"))).toEqual(file);
  });
});
