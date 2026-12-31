import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createGuard, loadPolicy, owsPolicyFile } from "../guard/src/index.mjs";
import { openStore } from "../guard/src/store.mjs";

const account = privateKeyToAccount(generatePrivateKey());
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const SHOP = "0x3333000000000000000000000000000000004444";
const OLD = "0x5555000000000000000000000000000000006666";
const NEW = "0x7777000000000000000000000000000000008888";
const raw = (x402: object = {}, chainId = 8453) => ({
  chainId, nativeUsd: 3000, tokens: [{ symbol: "USDC", address: USDC, decimals: 6, usd: 1, trusted: true }],
  payees: [SHOP], payments: { maxUsd: 50, dailyUsd: 100 }, x402: { token: USDC, maxUsd: 1, dailyUsd: 5, ...x402 },
});
const types = { TransferWithAuthorization: [["from", "address"], ["to", "address"], ["value", "uint256"], ["validAfter", "uint256"], ["validBefore", "uint256"], ["nonce", "bytes32"]].map(([name, type]) => ({ name, type })) };

let dir = "";
let now = 0;
let nonce = 0;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "guard-seller-")); now = 1_800_000_000; });
const make = (x402?: object, chainId?: number) => createGuard({ policy: loadPolicy(raw(x402, chainId)), account, store: openStore(dir), dryRun: true, clock: () => now } as never);
/** Every payment has a fresh nonce, as x402 clients make them. */
const pay = (to: string, named: unknown[] = [{ seller: "https://api.example.com/v1/data?q=1" }], usd = 0.01, chainId = 8453) => ({
  method: "eth_signTypedData_v4",
  params: [account.address, JSON.stringify({ types, primaryType: "TransferWithAuthorization", domain: { name: "USD Coin", version: "2", chainId, verifyingContract: USDC }, message: { from: account.address, to, value: String(usd * 1e6), validAfter: "0", validBefore: String(now + 600), nonce: `0x${(++nonce).toString(16).padStart(64, "0")}` } }), ...named],
});

describe("402 Guard: a seller's wallet changes", () => {
  it("holds the payment, also after a restart, and spends nothing", async () => {
    expect((await make().request(pay(OLD))).action).toBe("allow");
    expect((await make().request(pay(OLD))).action).toBe("allow");
    const spent = openStore(dir).spent(now).x402;
    const held = await make().request(pay(NEW));
    expect(held).toMatchObject({ action: "hold", reason: expect.stringContaining(`api.example.com was paid at ${OLD}`), approvalId: expect.any(String) });
    expect(held.reason).toContain(NEW);
    expect(openStore(dir).spent(now).x402).toBe(spent);
  });

  it("signs a fresh payment once the owner approves the new wallet, and remembers it", async () => {
    const guard = make();
    await guard.request(pay(OLD));
    const { approvalId } = await guard.request(pay(NEW));
    expect((await guard.request(pay(NEW))).approvalId).toBe(approvalId);
    openStore(dir).approve(approvalId, now);
    expect((await guard.request(pay(SHOP.replace("3333", "1212")))).action).toBe("hold"); // a third wallet is not covered
    expect((await guard.request(pay(NEW, undefined, 2))).action).toBe("hold"); // nor is a larger amount
    expect((await guard.request(pay(NEW))).action).toBe("allow");
    now += 3600;
    expect((await guard.request(pay(NEW))).action).toBe("allow");
    expect((await guard.request(pay(OLD))).action).toBe("allow");
  });

  it("does not take the owner's yes to an amount as a yes to the new wallet", async () => {
    const guard = make();
    await guard.request(pay(OLD));
    const large = pay(NEW, undefined, 2);
    const first = await guard.request(large);
    openStore(dir).approve(first.approvalId, now);
    const second = await guard.request(large);
    expect(second).toMatchObject({ action: "hold", reason: expect.stringContaining("was paid at") });
    openStore(dir).approve(second.approvalId, now);
    expect((await guard.request(large)).action).toBe("allow");
    expect((await guard.request(large)).action).toBe("hold");
  });

  it("knows the site however its address is written, and keeps sites and networks apart", async () => {
    await make().request(pay(OLD));
    for (const seller of ["https://API.example.com", "https://api.example.com:443/other", "https://api.example.com./", "http://api.example.com"]) expect((await make().request(pay(NEW, [{ seller }]))).action).toBe("hold");
    expect((await make().request(pay(NEW, [{ seller: "https://other.example.com" }]))).action).toBe("allow");
    expect((await make({}, 42161).request(pay(NEW, undefined, 0.01, 42161))).action).toBe("allow");
  });

  it("leaves payments without a site as they were, unless the owner wants the site named", async () => {
    expect((await make().request(pay(OLD, []))).action).toBe("allow");
    expect((await make().request(pay(NEW, []))).action).toBe("allow");
    const strict = make({ requireSeller: true });
    expect(await strict.request(pay(OLD, []))).toMatchObject({ action: "refuse", reason: expect.stringContaining("which site") });
    expect((await strict.request(pay(OLD))).action).toBe("allow");
    expect((await strict.request(pay(SHOP, []))).action).toBe("allow"); // the owner listed this one
    expect(() => loadPolicy(raw({ requireSeller: "yes" }))).toThrow(/true or false/);
  });

  it.each([[null], ["https://api.example.com"], [{ seller: "api.example.com" }], [{ seller: "file:///x" }], [{ seller: 5 }], [{ seller: "https://a.com", more: 1 }], [{}]])("refuses a badly named site: %j", async (named) => {
    expect((await make().request(pay(OLD, [named]))).action).toBe("refuse");
  });

  it("refuses more parameters, and will not start on a damaged record", async () => {
    expect((await make().request(pay(OLD, [{ seller: "https://a.com" }, 1]))).action).toBe("refuse");
    writeFileSync(join(dir, "sellers.json"), "{");
    expect(() => openStore(dir)).toThrow();
  });

  it("does not let requireSeller into an OWS policy, where no site can be named", () => {
    expect(() => owsPolicyFile({ policy: raw({ requireSeller: true }), wallet: OLD, rpcUrl: "https://rpc.test", executable: "x" })).toThrow(/requireSeller/);
  });

  it("documents the same parameter it reads", () => {
    expect(readFileSync("guard/README.md", "utf8")).toContain('{ "seller": "https://api.example.com" }');
  });
});
