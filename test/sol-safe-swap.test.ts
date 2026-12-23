import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { getBase64Decoder, getCompiledTransactionMessageEncoder, getTransactionEncoder } from "@solana/kit";

const verdictMock = vi.fn();
vi.mock("@/lib/sol-token-verdict", () => ({ solTokenVerdict: (p: Record<string, string>) => verdictMock(p) }));
vi.mock("@/lib/solana/token-reads", () => ({ readSplMint: async () => ({ decimals: 6 }) }));

import { solSafeSwap, guardSolanaTransaction, thresholdCheck, toBaseUnits, ataOf } from "@/lib/sol-safe-swap";

const TAKER = "4au4N6Z5rWjzS8BFw5Xk5mZgV5L6dU3uUyYQm5tuSxCt";
const MEME = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const LIVE = process.env.LIVE === "1";

beforeEach(() => verdictMock.mockReset());

describe("sol-safe-swap policy", () => {
  it("STOP: an AVOID token never reaches Jupiter", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    verdictMock.mockResolvedValue({ verdict: "AVOID", confidence: "high", reasons: ["freeze authority"], recommendedMaxSizeUsd: null });
    const r = await solSafeSwap({ sell: "USDC", buy: MEME, amount: "10", taker: TAKER });
    expect(r.decision).toBe("STOP");
    expect(r.transaction).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("STOP: allowlist, size cap and minVerdict", async () => {
    verdictMock.mockResolvedValue({ verdict: "CAUTION", confidence: "medium", reasons: [], recommendedMaxSizeUsd: 5 });
    const r = await solSafeSwap({ sell: "USDC", buy: MEME, amount: "10", taker: TAKER, minVerdict: "SAFE", maxTradeUsd: "8", allowTokens: "USDC,SOL" });
    expect(r.decision).toBe("STOP");
    expect(r.reason).toMatch(/verdict at least SAFE/);
    expect(r.reason).toMatch(/allowlist/);
    expect(r.reason).toMatch(/trade at most \$8/);
    expect(r.reason).toMatch(/recommended max/);
  });

  it("STOP on an unreadable mint (UNKNOWN) is not billed; a real AVOID is", async () => {
    verdictMock.mockResolvedValue({ verdict: "UNKNOWN", confidence: "low", reasons: ["mint unreadable"], recommendedMaxSizeUsd: null });
    const gap = (await solSafeSwap({ sell: "USDC", buy: MEME, amount: "10", taker: TAKER })) as { decision: string; receipt?: { refundable?: boolean } };
    expect(gap.decision).toBe("STOP");
    expect(gap.receipt?.refundable).toBe(true);

    verdictMock.mockResolvedValue({ verdict: "AVOID", confidence: "high", reasons: ["freeze authority"], recommendedMaxSizeUsd: null });
    const real = (await solSafeSwap({ sell: "USDC", buy: MEME, amount: "10", taker: TAKER })) as { decision: string; receipt?: { refundable?: boolean } };
    expect(real.decision).toBe("STOP");
    expect(real.receipt).toBeUndefined();
  });

  it("STOP only because a non-stable trade cannot be priced is not billed", async () => {
    verdictMock.mockResolvedValue({ verdict: "SAFE", confidence: "high", reasons: [], recommendedMaxSizeUsd: null });
    const r = (await solSafeSwap({ sell: "SOL", buy: MEME, amount: "1", taker: TAKER, maxTradeUsd: "50" })) as { decision: string; receipt?: { refundable?: boolean } };
    expect(r.decision).toBe("STOP");
    expect(r.receipt?.refundable).toBe(true);
  });

  it("rejects bad input", async () => {
    await expect(solSafeSwap({ sell: "USDC", buy: "SOL", amount: "1", taker: "0xabc" })).rejects.toThrow(/taker/);
    await expect(solSafeSwap({ sell: "USDC", buy: "USDC", amount: "1", taker: TAKER })).rejects.toThrow(/same token/);
  });
});

describe.skipIf(!LIVE)("sol-safe-swap against Jupiter (LIVE=1)", () => {
  it("GO: USDC → SOL builds a guarded transaction for the taker", async () => {
    const r = await solSafeSwap({ sell: "USDC", buy: "SOL", amount: "10", taker: TAKER, maxTradeUsd: "50" });
    console.log(JSON.stringify({ decision: r.decision, reason: r.reason, checks: r.checks }, null, 1));
    expect(r.decision).toBe("GO");
    expect((r as { transaction: { data: string } }).transaction.data.length).toBeGreaterThan(200);
  }, 30000);
});

describe.skipIf(!LIVE)("sol-safe-swap payout guard (LIVE=1)", () => {
  for (const [sell, buy] of [["USDC", "SOL"], ["SOL", "USDC"], ["USDC", "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"]]) {
    it(`${sell} → ${buy}: output goes to the taker's own account`, async () => {
      verdictMock.mockResolvedValue({ verdict: "SAFE", confidence: "high", reasons: [], recommendedMaxSizeUsd: null });
      const r = await solSafeSwap({ sell, buy, amount: sell === "SOL" ? "0.1" : "10", taker: TAKER });
      const c = (r.checks as { rule: string; ok: boolean; detail: string }[]).find((x) => x.rule.startsWith("output lands"));
      console.log(sell, buy, r.decision, c);
      expect(c?.ok).toBe(true);
      expect(r.decision).toBe("GO");
    }, 30000);
  }
});

// ---------------------------------------------------------------------------
// Transaction guard: synthetic v0 transactions shaped like Jupiter's /swap
// output (instruction layouts taken from live lite-api.jup.ag responses).
// ---------------------------------------------------------------------------

const ATTACKER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const P = {
  CB: "ComputeBudget111111111111111111111111111111",
  SYS: "11111111111111111111111111111111",
  TOKEN: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  ATA: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  JUP: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
  EVT: "D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf",
};
const SOL_MINT = "So11111111111111111111111111111111111111112";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

/** An account the builder puts behind an address lookup table instead of the static keys. */
const LUT = (a: string) => ({ lut: a });
type Acc = string | { lut: string };
type Ix = { program: string; accounts?: Acc[]; data: number[] | Uint8Array };

function buildTx(ixs: Ix[], feePayer = TAKER): string {
  const statics: string[] = [feePayer];
  const luts: string[] = [];
  const add = (a: string) => (statics.includes(a) ? statics.indexOf(a) : statics.push(a) - 1);
  for (const ix of ixs) {
    add(ix.program);
    for (const a of ix.accounts ?? []) if (typeof a === "string") add(a);
    for (const a of ix.accounts ?? []) if (typeof a !== "string" && !luts.includes(a.lut)) luts.push(a.lut);
  }
  const idx = (a: Acc) => (typeof a === "string" ? statics.indexOf(a) : statics.length + luts.indexOf(a.lut));
  const message = {
    version: 0,
    header: { numSignerAccounts: 1, numReadonlySignerAccounts: 0, numReadonlyNonSignerAccounts: 0 },
    staticAccounts: statics,
    lifetimeToken: "11111111111111111111111111111111",
    instructions: ixs.map((ix) => ({ programAddressIndex: statics.indexOf(ix.program), accountIndices: (ix.accounts ?? []).map(idx), data: Uint8Array.from(ix.data) })),
    addressTableLookups: luts.length ? [{ lookupTableAddress: P.EVT, writableIndexes: [], readonlyIndexes: luts.map((_, i) => i) }] : [],
  };
  const messageBytes = getCompiledTransactionMessageEncoder().encode(message as never);
  const bytes = getTransactionEncoder().encode({ messageBytes, signatures: { [feePayer]: null } } as never);
  return getBase64Decoder().decode(bytes);
}

const u64 = (n: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return [...b];
};
const ROUTE = [0xe5, 0x17, 0xcb, 0x97, 0x7a, 0xe3, 0xad, 0x2a];
const SHARED = [0xc1, 0x20, 0x9b, 0x33, 0x41, 0xd6, 0x9c, 0x81];
const routeData = (disc: number[], inAmt: bigint, out: bigint, slip = 100, fee = 0) => [...disc, 1, 0, 0, 0, 7, 0, 100, 0, 1, ...u64(inAmt), ...u64(out), slip & 0xff, slip >> 8, fee];

let wsolAta = "";
let usdcAta = "";
beforeAll(async () => {
  wsolAta = await ataOf(TAKER, SOL_MINT);
  usdcAta = await ataOf(TAKER, USDC_MINT);
});

const OUT = 175_474_541n;
const IN = 10_000_000n;
/** USDC → SOL as Jupiter builds it: create wSOL ATA, route into it, close it back to the taker. */
const usdcToSol = (over: { route?: Ix; extra?: Ix[]; close?: Ix } = {}): Ix[] => [
  { program: P.CB, data: [2, 0xc0, 0x5c, 0x15, 0] },
  { program: P.CB, data: [3, 0xd0, 7, 0, 0, 0, 0, 0, 0] },
  { program: P.ATA, accounts: [TAKER, wsolAta, TAKER, LUT(SOL_MINT), P.SYS, P.TOKEN], data: [1] },
  over.route ?? { program: P.JUP, accounts: [P.TOKEN, TAKER, usdcAta, wsolAta, P.JUP, LUT(SOL_MINT), P.JUP, P.EVT, P.JUP], data: routeData(ROUTE, IN, OUT) },
  ...(over.extra ?? []),
  over.close ?? { program: P.TOKEN, accounts: [wsolAta, TAKER, TAKER], data: [9] },
];
const solOpts = () => ({ payoutAccounts: [wsolAta, TAKER], wsolAta, expect: { inAmount: IN.toString(), outAmount: OUT.toString(), slippageBps: 100, platformFeeBps: 0, feeAccount: null } });
const failed = (checks: { rule: string; ok: boolean; detail: string }[]) => checks.filter((c) => !c.ok);

describe("guardSolanaTransaction", () => {
  it("GO: a Jupiter-shaped USDC → SOL transaction passes every check", () => {
    expect(failed(guardSolanaTransaction(buildTx(usdcToSol()), TAKER, solOpts()))).toEqual([]);
  });

  it("GO: SOL → USDC with wrapping (System Transfer into own wSOL ATA + SyncNative) and sharedAccountsRoute", () => {
    const tx = buildTx([
      { program: P.CB, data: [2, 0xc0, 0x5c, 0x15, 0] },
      { program: P.ATA, accounts: [TAKER, wsolAta, TAKER, LUT(SOL_MINT), P.SYS, P.TOKEN], data: [1] },
      { program: P.SYS, accounts: [TAKER, wsolAta], data: [2, 0, 0, 0, ...u64(100_000_000n)] },
      { program: P.TOKEN, accounts: [wsolAta], data: [17] },
      { program: P.ATA, accounts: [TAKER, usdcAta, TAKER, LUT(USDC_MINT), P.SYS, P.TOKEN], data: [1] },
      { program: P.JUP, accounts: [P.TOKEN, P.EVT, TAKER, wsolAta, P.EVT, P.EVT, usdcAta, LUT(SOL_MINT), LUT(USDC_MINT), P.JUP, P.JUP, P.EVT, P.JUP], data: routeData(SHARED, 100_000_000n, 5_664_391n) },
      { program: P.TOKEN, accounts: [wsolAta, TAKER, TAKER], data: [9] },
    ]);
    const c = guardSolanaTransaction(tx, TAKER, { payoutAccounts: [usdcAta], wsolAta, expect: { inAmount: "100000000", outAmount: "5664391", slippageBps: 100, platformFeeBps: 0, feeAccount: null } });
    expect(failed(c)).toEqual([]);
  });

  const refusedBy = (ixs: Ix[], rule: RegExp, detail: RegExp, opts = solOpts()) => {
    const bad = failed(guardSolanaTransaction(buildTx(ixs), TAKER, opts));
    expect(bad.some((c) => rule.test(c.rule) && detail.test(c.detail))).toBe(true);
  };
  const NO_SIDE = /no transfers, approvals or authority changes/;

  it("STOP: a top-level SPL Transfer to an attacker", () => {
    refusedBy(usdcToSol({ extra: [{ program: P.TOKEN, accounts: [usdcAta, ATTACKER, TAKER], data: [3, ...u64(5_000_000n)] }] }), NO_SIDE, /token Transfer/);
  });

  it("STOP: a top-level SPL TransferChecked (Token-2022 too)", () => {
    refusedBy(usdcToSol({ extra: [{ program: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", accounts: [usdcAta, USDC_MINT, ATTACKER, TAKER], data: [12, ...u64(1n), 6] }] }), NO_SIDE, /TransferChecked/);
  });

  it("STOP: a System Transfer of SOL to an attacker", () => {
    refusedBy(usdcToSol({ extra: [{ program: P.SYS, accounts: [TAKER, ATTACKER], data: [2, 0, 0, 0, ...u64(1_000_000_000n)] }] }), NO_SIDE, /System Transfer .* not into your own wSOL/);
  });

  it("STOP: any other System instruction (e.g. CreateAccount)", () => {
    refusedBy(usdcToSol({ extra: [{ program: P.SYS, accounts: [TAKER, ATTACKER], data: [0, 0, 0, 0, ...u64(1n), ...u64(0n), ...Array(32).fill(0)] }] }), NO_SIDE, /System instruction 0/);
  });

  it("STOP: Approve / ApproveChecked to a delegate", () => {
    refusedBy(usdcToSol({ extra: [{ program: P.TOKEN, accounts: [usdcAta, ATTACKER, TAKER], data: [4, ...u64(2n ** 64n - 1n)] }] }), NO_SIDE, /token Approve/);
    refusedBy(usdcToSol({ extra: [{ program: P.TOKEN, accounts: [usdcAta, USDC_MINT, ATTACKER, TAKER], data: [13, ...u64(1n), 6] }] }), NO_SIDE, /ApproveChecked/);
  });

  it("STOP: SetAuthority on the taker's account", () => {
    refusedBy(usdcToSol({ extra: [{ program: P.TOKEN, accounts: [usdcAta, TAKER], data: [6, 2, 1, ...Array(32).fill(7)] }] }), NO_SIDE, /SetAuthority/);
  });

  it("STOP: CloseAccount paying the rent to someone else", () => {
    refusedBy(usdcToSol({ close: { program: P.TOKEN, accounts: [wsolAta, ATTACKER, TAKER], data: [9] } }), NO_SIDE, /CloseAccount pays/);
  });

  it("STOP: an ATA created for someone else", () => {
    refusedBy(usdcToSol({ extra: [{ program: P.ATA, accounts: [TAKER, ATTACKER, ATTACKER, LUT(USDC_MINT), P.SYS, P.TOKEN], data: [1] }] }), NO_SIDE, /creates a token account for/);
  });

  it("STOP: the route pays into an account that is not the taker's", () => {
    const route = { program: P.JUP, accounts: [P.TOKEN, TAKER, usdcAta, ATTACKER, P.JUP, LUT(SOL_MINT), P.JUP, P.EVT, P.JUP], data: routeData(ROUTE, IN, OUT) };
    refusedBy(usdcToSol({ route }), /output lands/, /pays into 9WzD/);
  });

  it("STOP: the route's optional destination override points elsewhere (taker ATA still listed)", () => {
    const route = { program: P.JUP, accounts: [P.TOKEN, TAKER, usdcAta, wsolAta, ATTACKER, LUT(SOL_MINT), P.JUP, P.EVT, P.JUP], data: routeData(ROUTE, IN, OUT) };
    refusedBy(usdcToSol({ route }), /output lands/, /pays into 9WzD/);
  });

  it("STOP: the destination override is behind a lookup table (never falls back to the taker ATA)", () => {
    const route = { program: P.JUP, accounts: [P.TOKEN, TAKER, usdcAta, wsolAta, LUT(ATTACKER), LUT(SOL_MINT), P.JUP, P.EVT, P.JUP], data: routeData(ROUTE, IN, OUT) };
    refusedBy(usdcToSol({ route }), /output lands/, /cannot be read/);
  });

  it("STOP: the destination is behind a lookup table (cannot verify)", () => {
    const route = { program: P.JUP, accounts: [P.TOKEN, TAKER, usdcAta, LUT(wsolAta), P.JUP, LUT(SOL_MINT), P.JUP, P.EVT, P.JUP], data: routeData(ROUTE, IN, OUT) };
    refusedBy(usdcToSol({ route }), /output lands/, /cannot be read/);
  });

  it("STOP: the route instruction disagrees with the quote (slippage widened)", () => {
    const route = { program: P.JUP, accounts: [P.TOKEN, TAKER, usdcAta, wsolAta, P.JUP, LUT(SOL_MINT), P.JUP, P.EVT, P.JUP], data: routeData(ROUTE, IN, OUT, 10000) };
    refusedBy(usdcToSol({ route }), /route matches the quote/, /slippage 10000 bps > 100/);
  });

  it("STOP: an unknown Jupiter instruction", () => {
    refusedBy(usdcToSol({ extra: [{ program: P.JUP, accounts: [TAKER], data: [1, 2, 3, 4, 5, 6, 7, 8] }] }), NO_SIDE, /not an ExactIn route/);
  });
});

describe("quote threshold and amounts", () => {
  it("minimum out must honour the slippage asked", () => {
    expect(thresholdCheck({ outAmount: "175474541", otherAmountThreshold: "173719796" }, 100).ok).toBe(true);
    expect(thresholdCheck({ outAmount: "175474541", otherAmountThreshold: "173719795" }, 100).ok).toBe(true); // 1 unit rounding
    expect(thresholdCheck({ outAmount: "175474541", otherAmountThreshold: "100000000" }, 100).ok).toBe(false);
    expect(thresholdCheck({ outAmount: "175474541", otherAmountThreshold: "0" }, 100).ok).toBe(false);
  });

  it("toBaseUnits refuses more decimals than the mint has", () => {
    expect(toBaseUnits("1.5", 6)).toBe(1_500_000n);
    expect(toBaseUnits("1.500000000", 6)).toBe(1_500_000n);
    expect(() => toBaseUnits("1.0000001", 6, "USDC")).toThrow(/at most 6 decimal places for USDC/);
  });
});

describe("sol-safe-swap end to end (Jupiter mocked)", () => {
  const mockJupiter = (quote: Record<string, unknown>, tx: string) =>
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) =>
      String(url).includes("/quote") ? Response.json(quote) : Response.json({ swapTransaction: tx, lastValidBlockHeight: 1 }),
    );
  const QUOTE = { inputMint: USDC_MINT, outputMint: SOL_MINT, inAmount: "10000000", outAmount: OUT.toString(), otherAmountThreshold: "173719796", routePlan: [] };
  beforeEach(() => {
    delete process.env.SOLANA_PAY_TO;
  });

  it("GO: USDC → SOL", async () => {
    const spy = mockJupiter(QUOTE, buildTx(usdcToSol()));
    const r = await solSafeSwap({ sell: "USDC", buy: "SOL", amount: "10", taker: TAKER });
    spy.mockRestore();
    expect(r.reason).toBe("every check passed");
    expect(r.decision).toBe("GO");
  });

  it("STOP: quote threshold below the slippage asked", async () => {
    const spy = mockJupiter({ ...QUOTE, otherAmountThreshold: "1" }, buildTx(usdcToSol()));
    const r = await solSafeSwap({ sell: "USDC", buy: "SOL", amount: "10", taker: TAKER });
    spy.mockRestore();
    expect(r.decision).toBe("STOP");
    expect(r.reason).toMatch(/minimum out honours 100 bps/);
  });

  it("STOP: an attacker SPL Transfer slipped into the transaction", async () => {
    const spy = mockJupiter(QUOTE, buildTx(usdcToSol({ extra: [{ program: P.TOKEN, accounts: [usdcAta, ATTACKER, TAKER], data: [3, ...u64(5_000_000n)] }] })));
    const r = await solSafeSwap({ sell: "USDC", buy: "SOL", amount: "10", taker: TAKER });
    spy.mockRestore();
    expect(r.decision).toBe("STOP");
    expect(r.transaction).toBeNull();
  });

  it("400: excess decimals are refused before any call", async () => {
    const spy = vi.spyOn(globalThis, "fetch");
    await expect(solSafeSwap({ sell: "USDC", buy: "SOL", amount: "1.0000001", taker: TAKER })).rejects.toThrow(/must be at most 6 decimal places/);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("guardSolanaTransaction: priority fee cap", () => {
  const withBudget = (limit: number, microLamports: bigint): Ix[] => {
    const l = Buffer.alloc(4);
    l.writeUInt32LE(limit);
    return [{ program: P.CB, data: [2, ...l] }, { program: P.CB, data: [3, ...u64(microLamports)] }, ...usdcToSol().slice(2)];
  };
  const fee = (ixs: Ix[]) => guardSolanaTransaction(buildTx(ixs), TAKER, solOpts()).find((c) => c.rule.startsWith("priority fee"))!;
  it("passes Jupiter's usual fee (about 0.00005 SOL)", () => {
    expect(fee(withBudget(75_000, 690_000n)).ok).toBe(true);
  });
  it("refuses a priority fee above 0.005 SOL", () => {
    const c = fee(withBudget(1_400_000, 10_000_000n)); // 0.014 SOL
    expect(c.ok).toBe(false);
    expect(c.detail).toMatch(/0\.014000 SOL priority fee — refused/);
  });
  it("with no unit limit set, prices the fee at Solana's 1.4M ceiling", () => {
    const ixs: Ix[] = [{ program: P.CB, data: [3, ...u64(5_000_000n)] }, ...usdcToSol().slice(2)]; // 0.007 SOL at 1.4M CU
    expect(fee(ixs).ok).toBe(false);
  });
  it("refuses an unknown compute-budget instruction", () => {
    const ixs: Ix[] = [{ program: P.CB, data: [9] }, ...usdcToSol().slice(2)];
    expect(failed(guardSolanaTransaction(buildTx(ixs), TAKER, solOpts())).map((c) => c.detail).join()).toMatch(/compute-budget instruction 9/);
  });
});
