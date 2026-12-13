import { beforeEach, describe, expect, it, vi } from "vitest";

const { state, walletContractsMock } = vi.hoisted(() => ({
  state: {
    multicall: [] as Array<{ status: "success"; result: unknown } | { status: "failure"; error: Error }>,
    readMode: "ok" as "ok" | "seizeDown",
    policyCalls: 0,
  },
  walletContractsMock: vi.fn(),
}));

vi.mock("viem", async (orig) => {
  const actual = await orig<typeof import("viem")>();
  return {
    ...actual,
    createPublicClient: () => ({
      multicall: async () => state.multicall,
      readContract: async ({ functionName }: { functionName: string }) => {
        if (functionName === "isB20") return true;
        if (functionName === "policyId") {
          state.policyCalls++;
          if (state.readMode === "seizeDown" && state.policyCalls >= 2) throw new Error("fetch failed");
          return 0n;
        }
        throw new Error(`unexpected read ${functionName}`);
      },
    }),
  };
});
vi.mock("@/lib/alchemy", () => ({ walletTokenContracts: walletContractsMock }));
vi.mock("@/lib/tokenized-stocks", () => ({
  readScheduledMultiplier: vi.fn(),
  describeScheduledMultiplier: vi.fn(),
  TOKENIZED_STOCKS: [],
}));

import { b20FreezeCheck, b20Portfolio } from "@/lib/b20-safety";

const TOKEN = "0xb200000000000000000000000000000000000001";
const WALLET = "0x1111111111111111111111111111111111111111";
const ok = (result: unknown) => ({ status: "success" as const, result });
const fail = () => ({ status: "failure" as const, error: new Error("execution reverted") });

beforeEach(() => {
  state.readMode = "ok";
  state.policyCalls = 0;
  state.multicall = [
    ok(10n ** 30n), ok("SEIZ"), fail(), ok(0n), ok(0n), ok(false), ok(false),
    ok(false), ok(0n), ok(0n), ok(true), ok(7n), ok(0n), ok(false),
  ];
  walletContractsMock.mockResolvedValue([TOKEN]);
});

describe("B20 Cobalt seize reads", () => {
  it("does not turn a failed seize-policy RPC read into clear", async () => {
    state.readMode = "seizeDown";
    const r = (await b20FreezeCheck({ token: TOKEN, wallet: WALLET })) as {
      verdict?: string;
      degraded?: boolean;
    };
    expect(r.verdict).toBe("unknown");
    expect(r.degraded).toBe(true);
  });

  it("counts an armed seizeWithMemo policy as seizable and high risk in a portfolio", async () => {
    const r = (await b20Portfolio({ wallet: WALLET })) as unknown as {
      verdict: string;
      holdings: Array<{ seizable: boolean; risk: string }>;
    };
    expect(r.holdings[0].seizable).toBe(true);
    expect(r.holdings[0].risk).toBe("high");
    expect(r.verdict).toBe("exposed");
  });
});