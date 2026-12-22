/**
 * safe-swap's transaction guard decodes the calldata it is about to hand out: 0x's
 * AllowanceHolder.exec and the Settler.execute inside it. Every rule that reads the
 * calldata must fail closed (STOP) when it does not decode or decodes to another trade.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { toFunctionSelector } from "viem";
import { ALLOWANCE_HOLDER_ABI, SETTLER_ABI, decodeSwap, guardTransaction, type Quote } from "@/lib/safe-swap";
import { slippageFloor } from "@/lib/base-swap-lcx";
import { SETTLER, settlerExecute, zeroExCalldata } from "./fixtures/zero-ex-calldata";

afterEach(() => vi.unstubAllEnvs());

const TAKER = "0x973a31858f4d2125f48c880542da11a2796f12d6";
const OTHER = "0x3333333333333333333333333333333333333333";
const AH = "0x0000000000001fF3684f28c67538d4D072C22734";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const WETH = "0x4200000000000000000000000000000000000006";
const ETH = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
const OUT = 3_000_000_000_000_000n; // 0.003 ETH quoted
const MIN = 2_970_000_000_000_000n; // 1% under

type Over = Partial<Parameters<typeof zeroExCalldata>[0]>;
function q(o: Over = {}, quote: Partial<Quote> = {}): Quote {
  const sellToken = o.sellToken ?? USDC;
  const sellingEth = sellToken === ETH;
  const sellAmount = o.sellAmount ?? (sellingEth ? 10n ** 16n : 10_000_000n);
  const buyToken = o.buyToken ?? ETH;
  const data = zeroExCalldata({ sellToken, sellAmount, buyToken, recipient: TAKER, minOut: MIN, ...o });
  return {
    router: "0x Swap API (AllowanceHolder)",
    sell: { symbol: sellingEth ? "ETH" : "USDC", address: sellingEth ? ETH : USDC, amount: sellingEth ? "0.01" : "10", amountBaseUnits: sellingEth ? "10000000000000000" : "10000000" },
    buy: { symbol: "ETH", address: ETH, amount: "0.003", minAmount: "0.00297", amountBaseUnits: String(OUT), minAmountBaseUnits: String(MIN) },
    needsApproval: null,
    insufficientBalance: false,
    slippageBps: 100,
    transaction: { chainId: 8453, from: TAKER, to: AH, data, value: sellingEth ? String(sellAmount) : "0", gas: null },
    ...quote,
  };
}
const failed = (quote: Quote, amount = "10", slippage = 100) =>
  guardTransaction(quote, amount, TAKER, { id: 8453, name: "Base" }, slippage, new Set([SETTLER.toLowerCase()]))
    .filter((c) => !c.ok)
    .map((c) => `${c.rule}: ${c.detail}`);

describe("0x ABIs", () => {
  it("pins AllowanceHolder.exec and Settler.execute selectors", () => {
    expect(toFunctionSelector(ALLOWANCE_HOLDER_ABI[0])).toBe("0x2213bc0b");
    expect(toFunctionSelector(SETTLER_ABI[0])).toBe("0x1fff991f");
  });
});

describe("guardTransaction on 0x calldata", () => {
  it("GO: exact sale, taker as Settler recipient, floor within slippage", () => {
    expect(failed(q())).toEqual([]);
    const d = decodeSwap(q(), TAKER);
    expect(d).toMatchObject({ ok: true, provider: "0x", minOut: MIN });
    expect(d.ok && d.recipient.toLowerCase()).toBe(TAKER);
  });

  it("GO: native ETH sold through AllowanceHolder (token 0xEeee…, value = amount)", () => {
    const quote = q({ sellToken: ETH, buyToken: USDC }, {});
    quote.buy = { symbol: "USDC", address: USDC, amount: "30", minAmount: "29.7", amountBaseUnits: "30000000", minAmountBaseUnits: "29700000" };
    quote.transaction.data = zeroExCalldata({ sellToken: ETH, sellAmount: 10n ** 16n, buyToken: USDC, recipient: TAKER, minOut: 29_700_000n });
    expect(failed(quote, "0.01")).toEqual([]);
  });

  it("GO: native ETH sold the way 0x actually encodes it (token = zero address, value = amount)", () => {
    // Real mainnet 0x native sells (2026-12-22, e.g. 0x4e7ab071…daf9) pass the zero address as exec's token.
    const quote = q({ sellToken: ETH, buyToken: USDC }, {});
    quote.buy = { symbol: "USDC", address: USDC, amount: "30", minAmount: "29.7", amountBaseUnits: "30000000", minAmountBaseUnits: "29700000" };
    quote.transaction.data = zeroExCalldata({ sellToken: "0x0000000000000000000000000000000000000000", sellAmount: 10n ** 16n, buyToken: USDC, recipient: TAKER, minOut: 29_700_000n });
    expect(failed(quote, "0.01")).toEqual([]);
  });

  it("STOP: zero-address exec token when the quote sells an ERC-20, not the native token", () => {
    expect(failed(q({ sellToken: "0x0000000000000000000000000000000000000000", sellAmount: 10_000_000n })).join()).toMatch(/exec lets 0x0000000000000000000000000000000000000000 be spent, not the token sold/);
  });

  it("STOP: Settler pays someone else", () => {
    expect(failed(q({ recipient: OTHER }))).toEqual([expect.stringMatching(/^pays out to your wallet: the calldata pays 0x3333/)]);
  });

  it("STOP: Settler checks a different buy token", () => {
    expect(failed(q({ buyToken: WETH })).join()).toMatch(/calldata is the swap asked for: Settler checks 0x4200/);
  });

  it("STOP: exec spends another token", () => {
    expect(failed(q({ sellToken: WETH, sellAmount: 10_000_000n })).join()).toMatch(/exec lets 0x4200.* be spent, not the token sold/);
  });

  it("STOP: exec spends another amount", () => {
    expect(failed(q({ sellAmount: 10_000_001n })).join()).toMatch(/exec lets 10000001 be spent, not the 10000000 sold/);
  });

  it("STOP: operator is not the call target", () => {
    expect(failed(q({ operator: OTHER })).join()).toMatch(/operator 0x3333.* is not the call target/);
  });

  it("STOP: exec target is AllowanceHolder itself or an LCX contract", () => {
    expect(failed(q({ target: AH })).join()).toMatch(/is not a Settler/);
  });

  it.each([
    ["random bytes", "0xdeadbeef"],
    ["the old fake (selector + taker)", `0x2213bc0b${"0".repeat(24)}${TAKER.slice(2)}`],
    ["empty calldata", "0x"],
  ])("STOP: undecodable exec calldata (%s), and every calldata rule fails", (_why, data) => {
    const quote = q();
    quote.transaction.data = data;
    const f = failed(quote);
    expect(f.join()).toMatch(/calldata is the swap asked for: calldata is not an AllowanceHolder exec call/);
    expect(f.join()).toMatch(/pays out to your wallet: calldata not decoded/);
    expect(f.join()).toMatch(/minimum out within 100 bps of the quote: calldata not decoded/);
  });

  it("STOP: exec wraps something other than Settler.execute", () => {
    expect(failed(q({ inner: "0xdeadbeef00" })).join()).toMatch(/inner call is not a 0x Settler execute/);
  });

  it("STOP: minimum out below the slippage band, at zero, or under the quoted minimum", () => {
    expect(failed(q({ minOut: 2_900_000_000_000_000n })).join()).toMatch(/minimum out within 100 bps/);
    expect(failed(q({ minOut: 0n })).join()).toMatch(/minimum out within 100 bps/);
    // Within the band but below what the quote itself promised.
    const quote = q({ minOut: 2_969_000_000_000_000n });
    expect(failed(quote).join()).toMatch(/quoted minimum 2970000000000000/);
    // A tighter slippage asked by the caller tightens the floor.
    expect(failed(q(), "10", 50).join()).toMatch(/minimum out within 50 bps/);
  });

  it("STOP: a quote without base-unit amounts is not guessed", () => {
    const quote = q();
    quote.buy = { ...quote.buy, amountBaseUnits: null, minAmountBaseUnits: null };
    expect(failed(quote).join()).toMatch(/no output in base units/);
  });

  it("STOP: a 0x transaction sent straight to an unknown contract (e.g. Settler) is not accepted", () => {
    const quote = q();
    quote.transaction.to = SETTLER;
    quote.transaction.data = settlerExecute({ buyToken: ETH, recipient: TAKER, minOut: MIN });
    const f = failed(quote).join();
    expect(f).toMatch(/known swap contract/);
    expect(f).toMatch(/is not a known swap contract/);
  });
});

describe("slippageFloor", () => {
  it("is output × (1 − bps) less a 1 bp + 1 unit rounding allowance", () => {
    expect(slippageFloor(10_000_000n, 100)).toBe(9_900_000n - 1_000n - 1n);
    expect(slippageFloor(OUT, 100) <= MIN).toBe(true);
    expect(slippageFloor(1n, 100)).toBe(0n);
  });
});

describe("0x Settler held to 0x's on-chain registry", () => {
  const settlerRule = (quote: Quote, settlers: Set<string> | null | undefined) =>
    guardTransaction(quote, "10", TAKER, { id: 8453, name: "Base" }, 100, settlers).find((c) => c.rule.startsWith("0x Settler"));

  it("passes when the target is the registry's current or previous Settler", () => {
    expect(settlerRule(q(), new Set([SETTLER.toLowerCase(), OTHER]))?.ok).toBe(true);
  });
  it("STOP: a target the registry does not list (a hostile contract named by a bad quote)", () => {
    const r = settlerRule(q({ target: OTHER as `0x${string}` }), new Set([SETTLER.toLowerCase()]))!;
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/not in 0x's registry/);
  });
  it("STOP: the registry could not be read, or was never checked", () => {
    expect(settlerRule(q(), null)?.ok).toBe(false);
    expect(settlerRule(q(), null)?.detail).toMatch(/could not be read/);
    expect(settlerRule(q(), undefined)?.ok).toBe(false);
  });
});
