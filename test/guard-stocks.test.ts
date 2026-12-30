import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { concat, encodeAbiParameters, encodeFunctionData, erc20Abi, parseAbi, toFunctionSelector, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createGuard, decide, loadPolicy } from "../guard/src/index.mjs";
import { marketClosed } from "../guard/src/stocks.mjs";
import { openStore } from "../guard/src/store.mjs";
import { STOCK_FEEDS } from "../src/lib/stock-fair-value";
import { TOKENIZED_STOCKS } from "../src/lib/tokenized-stocks";

const AGENT = "0x1111111111111111111111111111111111111111"; // the taker in the recorded LiFi answers
const THIEF = "0x9999999999999999999999999999999999998888";
const LIFI = "0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae";
const CODE = "0x02db8a1c2170aee6cd17715ecd1c567c9b296e2c";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const NVDA = "0xb20000000000000000000078ee7ce2fe4908108c";
const NVDA_FEED = STOCK_FEEDS.NVDA.toLowerCase();
const ZERO = "0x0000000000000000000000000000000000000000";
const ONE = 10n ** 12n;
const OPEN = Date.UTC(2026, 11, 30, 15) / 1000; // Wednesday, 10:00 in New York
const SATURDAY = Date.UTC(2027, 0, 9, 15) / 1000;
const EXAMPLE = JSON.parse(readFileSync("guard/examples/base-stocks.json", "utf8"));
const RAW = { ...EXAMPLE, stocks: { eligible: true }, nativeUsd: 1575 };
delete RAW.nativeFeed;
const REAL = JSON.parse(readFileSync("test/fixtures/lifi-stock-swaps.json", "utf8")) as Record<string, { to: string; value: string; data: Hex }>;

const run = (data: Hex, value: bigint | string = 0n, o: object = {}, raw: object = RAW) =>
  decide({ method: "eth_sendTransaction", params: [{ from: AGENT, to: LIFI, data, value: BigInt(value) }] }, {
    policy: loadPolicy(raw), agent: AGENT, prices: new Map([[USDC, ONE], [NVDA, (14072n * ONE) / 100n]]), nativePrice: 1575n * ONE, lifiCode: CODE,
    spent: { payments: 0n, x402: 0n, swaps: 0n }, now: OPEN, ...o,
  } as never) as { action: string; reason: string; spend: { bucket: string; usd: bigint } };

const SWAP = "struct S { address callTo; address approveTo; address sendingAssetId; address receivingAssetId; uint256 fromAmount; bytes callData; bool requiresDeposit; }";
const HEAD = "bytes32,string,string,address,uint256,";
const abi = parseAbi([SWAP, `function swapTokensSingleV3ERC20ToERC20(${HEAD}S)`, `function swapTokensMultipleV3ERC20ToERC20(${HEAD}S[])`, `function swapTokensMultipleV3ERC20ToNative(${HEAD}S[])`]);
const step = (from = USDC, to = NVDA, amount = 25_000_000n, deposit = true) => ({ callTo: THIEF as Hex, approveTo: THIEF as Hex, sendingAssetId: from as Hex, receivingAssetId: to as Hex, fromAmount: amount, callData: "0x12345678" as Hex, requiresDeposit: deposit });
const many = (steps: ReturnType<typeof step>[], min = 17_600_000n, to = AGENT) =>
  encodeFunctionData({ abi, functionName: "swapTokensMultipleV3ERC20ToERC20", args: [`0x${"0".repeat(64)}`, "x", "", to as Hex, min, steps] });
const one = (s: ReturnType<typeof step>, min = 17_600_000n) =>
  encodeFunctionData({ abi, functionName: "swapTokensSingleV3ERC20ToERC20", args: [`0x${"0".repeat(64)}`, "x", "", AGENT, min, s] });

describe("402 Guard: stock swaps through LiFi", () => {
  it("allows the swaps LiFi really offered on 30 December 2026", () => {
    expect(Object.keys(REAL)).toEqual(["USDC>NVDAc", "NVDAc>USDC", "ETH>NVDAc"]);
    for (const tx of Object.values(REAL)) expect(run(tx.data, tx.value)).toMatchObject({ action: "allow", spend: { bucket: "swaps" } });
    expect(run(REAL["USDC>NVDAc"].data).spend.usd).toBe(25n * ONE);
  });

  it("refuses another receiver, a bad price, an unlisted token and a stray coin", () => {
    expect(run(many([step()], 17_600_000n, THIEF)).reason).toMatch(/another address/);
    expect(run(many([step()], 17_000_000n)).reason).toMatch(/below the market price/);
    expect(run(many([step(USDC, THIEF)])).reason).toMatch(/not a listed token/);
    expect(run(many([step()]), 1n).reason).toMatch(/coins sent/);
    expect(run(REAL["ETH>NVDAc"].data, 0n).reason).toMatch(/coins sent/);
    expect(run(many([])).reason).toMatch(/no steps/);
    expect(run(concat([many([step()]), `0x${"00".repeat(200)}`])).action).toBe("refuse");
    expect(run("0x12345678").reason).toMatch(/cannot be read/);
  });

  it("counts every amount the swap takes from the wallet", () => {
    const twice = [step(USDC, USDC), step()];
    expect(run(many(twice)).reason).toMatch(/below the market price/); // $50 in, $25 out
    expect(run(many(twice, 35_200_000n)).spend.usd).toBe(50n * ONE);
    expect(run(many([step(), step(NVDA, NVDA, 5_000_000n)])).reason).toMatch(/second token/);
    expect(run(many([step(USDC, NVDA, 25_000_000n, false)])).reason).toMatch(/no input amount/);
    // The single form always takes the amount, whatever the flag says.
    expect(run(one(step(USDC, NVDA, 25_000_000n, false))).spend.usd).toBe(25n * ONE);
    expect(run(one(step(USDC, NVDA, 50_000_000n, false))).reason).toMatch(/below the market price/);
  });

  it("holds a swap over the limit", () => {
    expect(run(many([step(USDC, NVDA, 150_000_000n)], 106_000_000n)).action).toBe("hold");
  });

  it("stops when LiFi's code changed or could not be read, and when it is switched off", () => {
    expect(run(many([step()]), 0n, { lifiCode: THIEF }).reason).toMatch(/swap code/);
    expect(run(many([step()]), 0n, { lifiCode: undefined }).reason).toMatch(/swap code/);
    expect(run(many([step()]), 0n, {}, { ...RAW, swaps: { ...RAW.swaps, lifi: false, lcx: true } }).reason).toMatch(/not a contract the policy allows/);
  });

  it("refuses every use of a stock that has no price now, and nothing else", () => {
    const o = { prices: new Map([[USDC, ONE]]), noPrice: new Map([[NVDA, "no price for NVDAc right now: the US stock market is closed"]]) };
    expect(run(REAL["USDC>NVDAc"].data, 0n, o).reason).toMatch(/market is closed/);
    expect(run(REAL["NVDAc>USDC"].data, 0n, o).reason).toMatch(/market is closed/);
    expect(run(REAL["USDC>NVDAc"].data, 0n, { prices: new Map([[USDC, ONE]]) }).reason).toMatch(/no price for NVDAc/);
  });
});

describe("402 Guard: the stock market's hours", () => {
  const at = (iso: string) => marketClosed(Date.parse(iso) / 1000);
  it("follows the feeds: Sunday 20:00 to Friday 20:00 in New York, without holidays", () => {
    expect(at("2027-01-08T19:59:00-05:00")).toBeNull();
    expect(at("2027-01-08T20:00:00-05:00")).toMatch(/closed/);
    expect(at("2027-01-10T19:59:00-05:00")).toMatch(/closed/);
    expect(at("2027-01-10T20:00:00-05:00")).toBeNull();
    expect(at("2027-07-09T20:00:00-04:00")).toMatch(/closed/); // summer time
    expect(at("2026-12-31T19:59:00-05:00")).toBeNull();
    expect(at("2026-12-31T20:00:00-05:00")).toMatch(/closed/); // New Year's Day begins for the market
    expect(at("2028-03-01T12:00:00-05:00")).toMatch(/update the guard/);
  });
});

describe("402 Guard: stocks in the policy", () => {
  it("wants the owner's own word that they may hold them, a feed, and Base for LiFi", () => {
    expect(() => loadPolicy(EXAMPLE)).toThrow(/stocks.eligible/);
    expect(() => loadPolicy({ ...RAW, stocks: undefined })).toThrow(/stocks.eligible/);
    expect(() => loadPolicy({ ...RAW, tokens: [{ symbol: "X", address: NVDA, decimals: 8, usd: 5, stock: true }] })).toThrow(/needs a price feed/);
    expect(() => loadPolicy({ ...RAW, chainId: 1 })).toThrow(/only on Base/);
    expect(() => loadPolicy({ ...RAW, priceChainId: 1 })).toThrow(/same chain/);
  });

  it("the ready-made policy names the genuine tokens and their own feeds", () => {
    const stocks = loadPolicy(RAW).tokens;
    const listed = [...stocks.values()].filter((t) => t.stock);
    expect(listed).toHaveLength(Object.keys(STOCK_FEEDS).length);
    for (const t of listed) {
      const known = TOKENIZED_STOCKS.find((s) => s.sym === t.symbol)!;
      expect(t.address).toBe(known.token.toLowerCase());
      expect(t.price).toEqual({ feed: STOCK_FEEDS[known.ticker].toLowerCase() });
    }
  });
});

describe("402 Guard: stocks from request to signature, on a fake chain", () => {
  const open: Server[] = [];
  afterAll(() => open.forEach((s) => s.close()));
  const account = privateKeyToAccount(generatePrivateKey());

  async function guardOn(o: { paused?: boolean; age?: number; code?: string; now?: number } = {}) {
    const now = o.now ?? OPEN;
    const calls: string[] = [];
    const sel = (s: string) => toFunctionSelector(s);
    const word = (type: string, v: unknown) => encodeAbiParameters([{ type }], [v]);
    const answer = (to: string, data: string) => {
      calls.push(to);
      if (data.startsWith(sel("facetAddress(bytes4)"))) return word("address", o.code ?? CODE);
      if (data.startsWith(sel("isPaused(uint8)"))) return word("bool", o.paused === true && data.endsWith("1"));
      if (data.startsWith(sel("decimals()"))) return word("uint8", 8);
      return encodeAbiParameters([{ type: "uint80" }, { type: "int256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint80" }], [1n, 14_072_000_000n, 0n, BigInt(now - (o.age ?? 3600)), 1n]);
    };
    const chain = createServer((req, res) => {
      let s = "";
      req.on("data", (c) => (s += c)).on("end", () => {
        const { id, params } = JSON.parse(s);
        res.setHeader("content-type", "application/json").end(JSON.stringify({ jsonrpc: "2.0", id, result: answer(params[0].to.toLowerCase(), params[0].data) }));
      });
    });
    await new Promise<void>((r) => chain.listen(0, "127.0.0.1", r));
    open.push(chain);
    const guard = createGuard({ policy: loadPolicy({ ...RAW, payees: [THIEF] }), account, store: openStore(mkdtempSync(join(tmpdir(), "guard-"))), rpcUrl: `http://127.0.0.1:${(chain.address() as AddressInfo).port}`, dryRun: true, clock: () => now } as never);
    const send = (to: string, data: Hex) => guard.request({ method: "eth_sendTransaction", params: [{ from: account.address, to, data }] });
    return { calls, buy: () => send(LIFI, many([step()], 17_600_000n, account.address)), pay: () => send(USDC, encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [THIEF, 1_000_000n] })) };
  }

  it("signs a fair buy and reads only the stock it names", async () => {
    const g = await guardOn();
    expect((await g.buy()).action).toBe("allow");
    expect(g.calls.filter((a) => a !== NVDA && a !== NVDA_FEED && a !== LIFI)).toEqual([]);
  });

  it("refuses the stock while the market is shut, it is paused, its price is old or LiFi changed", async () => {
    expect((await (await guardOn({ now: SATURDAY })).buy()).reason).toMatch(/market is closed/);
    expect((await (await guardOn({ paused: true })).buy()).reason).toMatch(/issuer has paused/);
    expect((await (await guardOn({ age: 27 * 3600 })).buy()).reason).toMatch(/feed is stale/);
    expect((await (await guardOn({ code: THIEF })).buy()).reason).toMatch(/swap code/);
  });

  it("goes on paying in USDC at the weekend, without asking for any stock price", async () => {
    const g = await guardOn({ now: SATURDAY });
    expect((await g.pay()).action).toBe("allow");
    expect(g.calls).toEqual([]);
  });
});
