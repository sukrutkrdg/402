import crypto from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { getAddressDecoder, getBase64EncodedWireTransaction, getCompiledTransactionMessageEncoder, getTransactionDecoder, getBase64Encoder, type Address } from "@solana/kit";
import { createGuard, loadPolicy, solanaChain } from "../guard/src/index.mjs";
import { ataOf, solanaKey } from "../guard/src/solana.mjs";
import { openStore } from "../guard/src/store.mjs";

const pair = () => {
  const k = crypto.generateKeyPairSync("ed25519");
  const raw = (b: Buffer) => b.subarray(-32);
  const pub = raw(k.publicKey.export({ format: "der", type: "spki" }));
  return { bytes: new Uint8Array(Buffer.concat([raw(k.privateKey.export({ format: "der", type: "pkcs8" })), pub])), address: getAddressDecoder().decode(pub) as string, publicKey: k.publicKey };
};
const [me, shop, thief, helper] = [pair(), pair(), pair(), pair()];
const AGENT = me.address;
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const WSOL = "So11111111111111111111111111111111111111112";
const [SYSTEM, TOKEN, ATA, BUDGET, MEMO, JUP] = ["11111111111111111111111111111111", "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", "ComputeBudget111111111111111111111111111111", "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"];
const ONE = 10n ** 12n;
const policy = loadPolicy({
  chain: "solana", nativeUsd: 100,
  tokens: [{ symbol: "USDC", mint: USDC, decimals: 6, usd: 1, trusted: true }, { symbol: "SOL", mint: WSOL, decimals: 9, usd: 100, trusted: true }],
  payees: [shop.address], payments: { maxUsd: 50, dailyUsd: 100 }, x402: { token: USDC, maxUsd: 0.5, dailyUsd: 5 }, swaps: { maxSlippageBps: 200, maxUsd: 100, dailyUsd: 500 },
});

type Ix = { program: string; accounts: string[]; data: Buffer };
const n = (v: bigint | number, size: 2 | 4 | 8) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b.subarray(0, size); };
function build(ixs: Ix[], signers = [AGENT]) {
  const keys = [...new Set([...signers, ...ixs.flatMap((i) => i.accounts), ...ixs.map((i) => i.program)])];
  const messageBytes = getCompiledTransactionMessageEncoder().encode({
    version: 0, header: { numSignerAccounts: signers.length, numReadonlySignerAccounts: 0, numReadonlyNonSignerAccounts: 0 }, staticAccounts: keys as Address[], lifetimeToken: WSOL,
    instructions: ixs.map((i) => ({ programAddressIndex: keys.indexOf(i.program), accountIndices: i.accounts.map((a) => keys.indexOf(a)), data: new Uint8Array(i.data) })),
  } as never);
  return getBase64EncodedWireTransaction({ messageBytes, signatures: Object.fromEntries(signers.map((s) => [s, null])) } as never) as string;
}
const sol = (to: string, lamports: number, from = AGENT): Ix => ({ program: SYSTEM, accounts: [from, to], data: Buffer.concat([n(2, 4), n(lamports, 8)]) });
const usdc = async (to: string, units: number): Promise<Ix> => ({ program: TOKEN, accounts: [await ataOf(AGENT, USDC), USDC, await ataOf(to, USDC), AGENT], data: Buffer.concat([Buffer.from([12]), n(units, 8), Buffer.from([6])]) });
const memo: Ix = { program: MEMO, accounts: [], data: Buffer.from("a1b2") };
const ctx = (spent = {}) => ({ policy, prices: new Map([[USDC, ONE], [WSOL, 100n * ONE]]), nativePrice: 100n * ONE, spent: { payments: 0n, x402: 0n, swaps: 0n, ...spent }, now: 1 });

let guard: Awaited<ReturnType<typeof solanaChain>>;
const ask = (tx: string, method = "signTransaction", c = ctx()) => guard.decide({ method, params: [tx] }, c);
beforeAll(async () => { guard = await solanaChain({ policy, keyBytes: me.bytes } as never); });

describe("402 Guard on Solana: payments", () => {
  it("allows listed payees and holds what is over the limit", async () => {
    expect(await ask(build([sol(shop.address, 1e8)]))).toMatchObject({ action: "allow", spend: { bucket: "payments", usd: 10n * ONE } });
    expect(await ask(build([await usdc(shop.address, 20e6)]))).toMatchObject({ action: "allow", spend: { bucket: "payments", usd: 20n * ONE } });
    expect((await ask(build([sol(shop.address, 1e9)]))).action).toBe("hold");
    expect((await ask(build([sol(shop.address, 1e8)]), "signTransaction", ctx({ payments: 95n * ONE }))).action).toBe("hold");
  });

  it("signs a small x402 payment whose fee someone else pays", async () => {
    const tx = build([await usdc(thief.address, 10_000), memo], [helper.address, AGENT]);
    const d = await ask(tx);
    expect(d).toMatchObject({ action: "allow", spend: { bucket: "x402" } });
    const signed = getTransactionDecoder().decode(getBase64Encoder().encode(await guard.sign((d as unknown as { sign: Parameters<typeof guard.sign>[0] }).sign)));
    expect(crypto.verify(null, Buffer.from(signed.messageBytes), me.publicKey, Buffer.from(signed.signatures[AGENT as Address]!))).toBe(true);
    expect(signed.signatures[helper.address as Address]).toBeNull();
    expect((await ask(tx, "signAndSendTransaction")).action).toBe("refuse");
  });

  it("holds an x402 payment when the named site has a new wallet, until the owner approves that wallet", async () => {
    const store = openStore(mkdtempSync(join(tmpdir(), "guard-sol-seller-")));
    const g = createGuard({ policy, chain: guard, store, clock: () => 1000 } as never);
    let amount = 10_000; // every transaction differs, as with a fresh blockhash
    const pay = async (to: string, ...named: object[]) => g.request({ method: "signTransaction", params: [build([await usdc(to, ++amount)], [helper.address, AGENT]), ...named] });
    const site = { seller: "https://api.example.com/x" };
    expect((await pay(thief.address, site)).action).toBe("allow");
    const held = await pay(helper.address, site);
    expect(held).toMatchObject({ action: "hold", reason: expect.stringContaining("api.example.com was paid at") });
    store.approve(held.approvalId, 1000);
    expect((await pay(helper.address, site)).action).toBe("allow");
    expect((await pay(helper.address)).action).toBe("allow");
    expect((await pay(helper.address, { seller: "x" })).action).toBe("refuse");
  });

  it("refuses strangers, approvals, ownership changes, hidden steps and huge fees", async () => {
    const mine = await ataOf(AGENT, USDC);
    const bad: Ix[][] = [
      [sol(thief.address, 1000)],
      [await usdc(thief.address, 10_000)],
      [sol(shop.address, 1000), sol(thief.address, 1000)],
      [sol(shop.address, 1000), sol(shop.address, 1000)],
      [{ program: TOKEN, accounts: [mine, thief.address, AGENT], data: Buffer.concat([Buffer.from([4]), n(1, 8)]) }],
      [{ program: TOKEN, accounts: [mine, AGENT], data: Buffer.concat([Buffer.from([6, 2, 1]), Buffer.alloc(32)]) }],
      [{ program: TOKEN, accounts: [mine, thief.address, AGENT], data: Buffer.from([9]) }],
      [{ program: thief.address, accounts: [AGENT], data: Buffer.alloc(0) }],
      [{ program: ATA, accounts: [AGENT, await ataOf(thief.address, USDC), thief.address, USDC, SYSTEM, TOKEN], data: Buffer.from([1]) }],
      [{ program: BUDGET, accounts: [], data: Buffer.concat([Buffer.from([3]), n(10n ** 12n, 8)]) }, sol(shop.address, 1000)],
    ];
    for (const ixs of bad) expect(await ask(build(ixs)), JSON.stringify(ixs[0])).toMatchObject({ action: "refuse" });
    expect((await ask(build([sol(shop.address, 1000, helper.address)], [helper.address, AGENT]))).action).toBe("refuse");
    expect((await ask("bm90IGEgdHJhbnNhY3Rpb24=")).action).toBe("refuse");
    expect((await guard.decide({ method: "signMessage", params: ["hi"] }, ctx())).action).toBe("refuse");
  });
});

describe("402 Guard on Solana: swaps it builds itself", () => {
  const swap = async (o: { out?: number; dest?: string; override?: string; quoted?: number; bps?: number; extra?: Ix[]; req?: object } = {}) => {
    const out = o.out ?? 1e8;
    const route: Ix = {
      program: JUP, accounts: [TOKEN, AGENT, await ataOf(AGENT, USDC), o.dest ?? (await ataOf(AGENT, WSOL)), o.override ?? JUP, WSOL, JUP],
      data: Buffer.concat([Buffer.from("e517cb977ae3ad2a", "hex"), Buffer.from([1, 0, 0, 0, 7, 100, 0, 1]), n(10e6, 8), n(o.quoted ?? out, 8), n(o.bps ?? 100, 2), Buffer.from([0])]),
    };
    const fetcher = async (url: string) => Response.json(String(url).includes("/quote") ? { outAmount: String(out) } : { swapTransaction: build([...(o.extra ?? []), route]) });
    const g = await solanaChain({ policy, keyBytes: me.bytes, fetcher } as never);
    return g.decide({ method: "guard_swap", params: [o.req ?? { sell: "USDC", buy: "SOL", amount: "10" }] }, ctx());
  };

  it("allows a fair swap into its own account", async () => {
    expect(await swap()).toMatchObject({ action: "allow", spend: { bucket: "swaps", usd: 10n * ONE }, sign: { send: true } });
  });
  it("refuses a bad price, another account, extra steps and a changed quote", async () => {
    expect((await swap({ out: 9e7 })).reason).toMatch(/below the market price/);
    expect((await swap({ dest: await ataOf(thief.address, WSOL) })).reason).toMatch(/another account/);
    expect((await swap({ override: thief.address })).reason).toMatch(/another account/);
    expect((await swap({ extra: [sol(thief.address, 5)] })).reason).toMatch(/not allowed/);
    expect((await swap({ quoted: 1 })).reason).toMatch(/does not match/);
    expect((await swap({ bps: 5000 })).reason).toMatch(/does not match/);
    expect((await swap({ req: { sell: "USDC", buy: "SOL", amount: "10", to: thief.address } })).action).toBe("refuse");
    expect((await swap({ req: { sell: "USDC", buy: "SOL", amount: "1000" } })).action).toBe("hold");
  });
});

it("reads both kinds of Solana key file", () => {
  expect(solanaKey(JSON.stringify([...me.bytes]))).toEqual(me.bytes);
  expect(() => solanaKey("[1,2,3]")).toThrow();
});
