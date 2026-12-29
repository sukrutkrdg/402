import { describe, it, expect, vi } from "vitest";
import { encodeAbiParameters, encodeEventTopics, parseAbiItem, type PublicClient } from "viem";
import { buildErc5792Batch, simulateSwapBundle, type SimQuoteShape } from "@/lib/evm-bundle-sim";

const TAKER = "0x973a31858f4d2125f48c880542da11a2796f12d6";
const SPENDER = "0x0000000000001ff3684f28c67538d4d072c22734";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const TOKEN = "0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed";
const DEAD = "0x000000000000000000000000000000000000dead";
const POOL = "0x1111111111111111111111111111111111111111";

const TRANSFER = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
function transferLog(token: string, from: string, to: string, amount: bigint) {
  return {
    address: token,
    topics: encodeEventTopics({
      abi: [TRANSFER],
      eventName: "Transfer",
      args: { from: from as `0x${string}`, to: to as `0x${string}` },
    }) as string[],
    data: encodeAbiParameters([{ type: "uint256" }], [amount]),
  };
}

function makeQuote(over: Partial<SimQuoteShape> = {}): SimQuoteShape {
  return {
    sell: { symbol: "USDC", address: USDC, amountBaseUnits: "10000000" },
    buy: { symbol: "MEME", address: TOKEN, amountBaseUnits: "5000", minAmountBaseUnits: "4900" },
    needsApproval: null,
    insufficientBalance: false,
    transaction: {
      chainId: 8453,
      from: TAKER,
      to: SPENDER,
      data: "0x12345678",
      value: "0",
    },
    ...over,
  };
}

describe("buildErc5792Batch — atomic Smart Wallet batching", () => {
  it("builds a 1-call batch when no approval is needed and attaches Base capabilities", () => {
    const batch = buildErc5792Batch(makeQuote(), TAKER);
    expect(batch.version).toBe("2.0.0");
    expect(batch.chainId).toBe("0x2105");
    expect(batch.atomicRequired).toBe(true);
    expect(batch.calls).toHaveLength(1);
    expect(batch.calls[0]).toEqual({ to: SPENDER, data: "0x12345678", value: "0x0" });
    expect(batch.capabilities.dataSuffix.value).toMatch(/^0x.*80218021802180218021802180218021$/);
    expect(batch.capabilities.paymasterService).toEqual({ optional: true });
  });

  it("builds a 3-call atomic batch [resetApprove(0), approve, swap] for Ethereum L1 USDT", () => {
    const batch = buildErc5792Batch(
      makeQuote({
        needsApproval: {
          token: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
          spender: SPENDER,
          resetToZeroFirst: true,
        },
        transaction: { chainId: 1, from: TAKER, to: SPENDER, data: "0xabcdef", value: "0" },
      }),
      TAKER,
    );
    expect(batch.chainId).toBe("0x1");
    expect(batch.calls).toHaveLength(3);
    // Call 0: approve(spender, 0)
    expect(batch.calls[0].data.startsWith("0x095ea7b3")).toBe(true);
    expect(batch.calls[0].data.endsWith("0".repeat(64))).toBe(true);
    // Call 1: approve(spender, 10000000)
    expect(batch.calls[1].data.startsWith("0x095ea7b3")).toBe(true);
    // Call 2: swap
    expect(batch.calls[2].data).toBe("0xabcdef");
    expect(batch.capabilities.paymasterService).toBeUndefined();
  });
});

describe("simulateSwapBundle — stateful eth_simulateV1 zero-day honeypot & revert checks", () => {
  it("passes when approval, swap (>= minOut), and post-buy transfer probe all succeed", async () => {
    const request = vi.fn(async () => [
      {
        calls: [
          { status: "0x1", logs: [] }, // approval
          { status: "0x1", logs: [transferLog(TOKEN, POOL, TAKER, 4950n)] }, // swap (>= 4900 minOut)
          { status: "0x1", logs: [transferLog(TOKEN, TAKER, DEAD, 490n)] }, // post-buy transfer (490 / 490 = 0% tax)
        ],
      },
    ]);
    const client = () => ({ request }) as unknown as PublicClient;

    const res = await simulateSwapBundle({
      client,
      quote: makeQuote({ needsApproval: { token: USDC, spender: SPENDER } }),
      taker: TAKER,
      buyMajor: false,
      forceRun: true,
    });

    expect(res.ran).toBe(true);
    expect(res.ok).toBe(true);
    expect(res.stepsSimulated).toBe(3);
    expect(res.receivedBaseUnits).toBe("4950");
    expect(res.postBuyTransferOk).toBe(true);
  });

  it("STOPs a zero-day buyer-lock honeypot whose post-buy transfer reverts in the same block", async () => {
    const request = vi.fn(async () => [
      {
        calls: [
          { status: "0x1", logs: [transferLog(TOKEN, POOL, TAKER, 5000n)] }, // buy succeeds!
          { status: "0x0", error: { message: "execution reverted: TradingLocked" } }, // immediate transfer out reverts!
        ],
      },
    ]);
    const client = () => ({ request }) as unknown as PublicClient;

    const res = await simulateSwapBundle({
      client,
      quote: makeQuote(),
      taker: TAKER,
      buyMajor: false,
      forceRun: true,
    });

    expect(res.ran).toBe(true);
    expect(res.ok).toBe(false);
    expect(res.failedStep).toBe("post_buy_transfer");
    expect(res.detail).toMatch(/buyer-lock honeypot/);
  });

  it("STOPs a hidden buy-tax token that delivers less than minOut to taker, or a heavy post-buy transfer tax", async () => {
    // Case A: swap delivers 3000 < 4900 minOut
    const underClient = () =>
      ({
        request: vi.fn(async () => [
          {
            calls: [
              { status: "0x1", logs: [transferLog(TOKEN, POOL, TAKER, 3000n)] },
              { status: "0x1", logs: [transferLog(TOKEN, TAKER, DEAD, 490n)] },
            ],
          },
        ]),
      }) as unknown as PublicClient;
    const under = await simulateSwapBundle({ client: underClient, quote: makeQuote(), taker: TAKER, buyMajor: false, forceRun: true });
    expect(under.ok).toBe(false);
    expect(under.failedStep).toBe("swap");
    expect(under.detail).toMatch(/below required minimum/);

    // Case B: post-buy transfer loses 90% (sent 490, recipient got 49)
    const taxClient = () =>
      ({
        request: vi.fn(async () => [
          {
            calls: [
              { status: "0x1", logs: [transferLog(TOKEN, POOL, TAKER, 5000n)] },
              { status: "0x1", logs: [transferLog(TOKEN, TAKER, DEAD, 49n)] },
            ],
          },
        ]),
      }) as unknown as PublicClient;
    const taxed = await simulateSwapBundle({ client: taxClient, quote: makeQuote(), taker: TAKER, buyMajor: false, forceRun: true });
    expect(taxed.ok).toBe(false);
    expect(taxed.failedStep).toBe("post_buy_transfer");
    expect(taxed.detail).toMatch(/lost 90% to a transfer tax/);
  });

  it("reports a light transfer tax, refuses 20% and more, and refuses a buy that logs no delivery", async () => {
    const run = (buyLogs: unknown[], probeLogs: unknown[]) =>
      simulateSwapBundle({
        client: () => ({ request: vi.fn(async () => [{ calls: [{ status: "0x1", logs: buyLogs }, { status: "0x1", logs: probeLogs }] }]) }) as unknown as PublicClient,
        quote: makeQuote(),
        taker: TAKER,
        buyMajor: false,
        forceRun: true,
      });
    const bought = [transferLog(TOKEN, POOL, TAKER, 5000n)];
    expect(await run(bought, [transferLog(TOKEN, TAKER, DEAD, 441n)])).toMatchObject({ ok: true, postBuyTransferTaxPct: 10 });
    expect((await run(bought, [transferLog(TOKEN, TAKER, DEAD, 441n)])).detail).toMatch(/10%/);
    expect(await run(bought, [transferLog(TOKEN, TAKER, DEAD, 270n)])).toMatchObject({ ok: false, failedStep: "post_buy_transfer" });
    expect(await run(bought, [])).toMatchObject({ ok: true, postBuyTransferOk: null, postBuyTransferTaxPct: null });
    const none = await run([], [transferLog(TOKEN, TAKER, DEAD, 490n)]);
    expect(none).toMatchObject({ ran: true, ok: false, failedStep: "swap" });
    expect(none.detail).toMatch(/delivery is unproven/);
  });

  it("degrades cleanly (ran=false, ok=true) when an RPC does not support eth_simulateV1", async () => {
    const client = () =>
      ({
        request: vi.fn(async () => {
          throw new Error("Method eth_simulateV1 not found");
        }),
      }) as unknown as PublicClient;
    const res = await simulateSwapBundle({ client, quote: makeQuote(), taker: TAKER, buyMajor: true, forceRun: true });
    expect(res.ran).toBe(false);
    expect(res.ok).toBe(true);
  });
});
