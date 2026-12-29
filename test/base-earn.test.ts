import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { encodeFunctionData, erc20Abi, parseAbi, type Hex } from "viem";

const chain = vi.hoisted(() => ({ asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", shares: 997673368388840965n, down: false }));
vi.mock("viem", async (o) => ({
  ...(await o<typeof import("viem")>()),
  createPublicClient: () => ({
    readContract: async ({ functionName }: { functionName: string }) => {
      if (chain.down) throw new Error("rpc down");
      return functionName === "asset" ? chain.asset : chain.shares;
    },
  }),
}));
import { MORPHO_ADAPTER, MORPHO_BUNDLER3, fetchBaseEarnVaults, guardEarnBatchCalls, maxSharesFor, safeEarn, vaultApyPct, type BaseEarnVault } from "@/lib/base-earn";
import { OUR_BUILDER_CODE, OUR_DATA_SUFFIX } from "@/lib/builder-suffix";

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const VAULT = "0x0C7Bca9e3DD98396fFFF130E5E03097e3701e815";
const ROGUE = "0x1111111111111111111111111111111111111111";
const WALLET = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const ONE = 1_000_000n;

const MORPHO: BaseEarnVault = {
  vaultId: "morpho-usdc", provider: "morpho", withdrawalMode: "synchronous",
  asset: { address: USDC, symbol: "USDC", decimals: 6 }, share: { address: VAULT, symbol: "steakUSDC", decimals: 18 }, vaultAddress: VAULT,
  metrics: { tvlUsd: "5000000", apy: { oneDay: { totalBps: 512 } } },
};
const UPSHIFT: BaseEarnVault = { ...MORPHO, vaultId: "upshift-usdc", provider: "upshift", withdrawalMode: "queued", metrics: { tvlUsd: "5000000", apy: { oneDay: { totalBps: 890 } } } };

// What the live API returned for 1 USDC on 2026-12-29.
const DEPOSIT = [
  { to: USDC, value: "0", data: "0x095ea7b30000000000000000000000000c7bca9e3dd98396ffff130e5e03097e3701e81500000000000000000000000000000000000000000000000000000000000f4240" },
  { to: VAULT, value: "0", data: "0x6e553f6500000000000000000000000000000000000000000000000000000000000f4240000000000000000000000000d8da6bf26964af9d7eed9e03e53415d37aa96045" },
];
const APPROVED_SHARES = 0xdea426412fa5ccen;
const MIN_PRICE = 0x38b0ebc4fa236n;
const approve = (spender: string, amount: bigint) => encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender as Hex, amount] });
const deposit = (assets: bigint, to: string) => encodeFunctionData({ abi: parseAbi(["function deposit(uint256,address)"]), args: [assets, to as Hex] });
const ZERO32 = ("0x" + "00".repeat(32)) as Hex;
function withdraw(o: { vault?: string; assets?: bigint; min?: bigint; receiver?: string; owner?: string; skip?: boolean; extra?: boolean; to?: string } = {}) {
  const data = encodeFunctionData({
    abi: parseAbi(["function erc4626Withdraw(address,uint256,uint256,address,address)"]),
    args: [(o.vault ?? VAULT) as Hex, o.assets ?? ONE, o.min ?? MIN_PRICE, (o.receiver ?? WALLET) as Hex, (o.owner ?? WALLET) as Hex],
  });
  const call = { to: (o.to ?? MORPHO_ADAPTER) as Hex, data, value: 0n, skipRevert: o.skip ?? false, callbackHash: ZERO32 };
  return [
    { to: VAULT, value: "0", data: approve(MORPHO_ADAPTER, APPROVED_SHARES) },
    {
      to: MORPHO_BUNDLER3, value: "0",
      data: encodeFunctionData({
        abi: parseAbi(["struct Call { address to; bytes data; uint256 value; bool skipRevert; bytes32 callbackHash; }", "function multicall(Call[] bundle) payable"]),
        args: [o.extra ? [call, call] : [call]],
      }),
    },
  ];
}
const guard = (action: "deposit" | "withdraw", calls: { to: string; value: string; data: string }[]) => {
  const r = guardEarnBatchCalls({ calls, vault: MORPHO, wallet: WALLET, action, assets: ONE, maxShares: maxSharesFor(chain.shares, 50) });
  return r.ok ? "ok" : r.problem;
};

let posted: { url: string; body: Record<string, unknown> }[] = [];
const api = (vaults: BaseEarnVault[], calls: unknown = DEPOSIT, status = 200) => {
  vi.stubGlobal("fetch", vi.fn(async (input: unknown, init?: RequestInit) => {
    if (String(input).includes("/lend/vaults")) return new Response(JSON.stringify({ vaults, nextPageToken: "" }));
    posted.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify(status === 200 ? { from: WALLET, chainId: "0x2105", calls } : { errorMessage: "insufficient token balance" }), { status });
  }));
};

beforeEach(() => {
  posted = [];
  Object.assign(chain, { asset: USDC, shares: 997673368388840965n, down: false });
});
afterEach(() => vi.unstubAllGlobals());

describe("the call check", () => {
  it("passes the live deposit and a live-shaped withdrawal", () => {
    expect(guard("deposit", DEPOSIT)).toBe("ok");
    expect(guard("withdraw", withdraw())).toBe("ok");
  });
  it("refuses a deposit that is not exactly what was asked", () => {
    const act = { to: VAULT, value: "0", data: deposit(ONE, WALLET) };
    expect(guard("deposit", [{ to: USDC, value: "0", data: approve(VAULT, (1n << 256n) - 1n) }, act])).toMatch(/exceeding/);
    expect(guard("deposit", [{ to: USDC, value: "0", data: approve(ROGUE, ONE) }, act])).toMatch(/unexpected spender/);
    expect(guard("deposit", [{ ...act, data: deposit(ONE, ROGUE) }])).toMatch(/not your wallet/);
    expect(guard("deposit", [{ ...act, data: deposit(2n * ONE, WALLET) }])).toMatch(/not the 1000000 requested/);
    expect(guard("deposit", [{ ...act, to: ROGUE }])).toMatch(/unknown contract/);
    expect(guard("deposit", [{ ...act, value: "1" }])).toMatch(/native ETH/);
    // An approval on the share token used to pass unread.
    expect(guard("deposit", [{ to: VAULT, value: "0", data: approve(ROGUE, (1n << 256n) - 1n) }, act])).toMatch(/unknown contract/);
    expect(guard("deposit", [{ ...act, data: approve(ROGUE, ONE) }])).toMatch(/cannot|can decode|not a deposit/);
  });
  it("refuses a withdrawal that pays someone else, costs more or does more", () => {
    expect(guard("withdraw", withdraw({ receiver: ROGUE }))).toMatch(/not your wallet/);
    expect(guard("withdraw", withdraw({ owner: ROGUE }))).toMatch(/not your wallet/);
    expect(guard("withdraw", withdraw({ vault: ROGUE }))).toMatch(/from vault/);
    expect(guard("withdraw", withdraw({ assets: 5n }))).toMatch(/not the 1000000/);
    expect(guard("withdraw", withdraw({ min: 1n }))).toMatch(/worse share price/);
    expect(guard("withdraw", withdraw({ extra: true }))).toMatch(/other than one/);
    expect(guard("withdraw", withdraw({ to: ROGUE }))).toMatch(/other than one/);
    expect(guard("withdraw", withdraw({ skip: true }))).toMatch(/skipped failure/);
    const [a, b] = withdraw();
    expect(guard("withdraw", [{ ...a, data: approve(MORPHO_ADAPTER, (1n << 256n) - 1n) }, b])).toMatch(/exceeding/);
  });
});

describe("safe-earn", () => {
  it("picks the immediate-exit vault over a higher queued one and returns a batch", async () => {
    api([UPSHIFT, MORPHO]);
    const res = await safeEarn({ wallet: WALLET, amount: "1" });
    expect(res.decision).toBe("GO");
    expect(res.vault?.vaultId).toBe("morpho-usdc");
    expect(posted[0].body).toMatchObject({ address: WALLET, assets: "1000000", builderCode: OUR_BUILDER_CODE });
    expect(res.erc5792Batch?.capabilities).toEqual({ dataSuffix: { value: OUR_DATA_SUFFIX, optional: true } });
    expect(res).toHaveProperty("warning"); // simulation does not run in unit tests, and the answer says so
  });
  it("builds a withdrawal", async () => {
    api([MORPHO], withdraw());
    const res = await safeEarn({ wallet: WALLET, amount: "1", action: "withdraw", vaultId: "morpho-usdc" });
    expect(res.decision).toBe("GO");
    expect(posted[0].body).toMatchObject({ maxSlippageBps: 50 });
  });
  it("finds a vault by asset address, in any case", async () => {
    api([MORPHO]);
    expect((await safeEarn({ wallet: WALLET, amount: "1", asset: USDC.toLowerCase() })).decision).toBe("GO");
  });
  it.each([
    ["a queued vault", { ...UPSHIFT }, "liquidity_lock_guard"],
    ["paused deposits", { ...MORPHO, depositsPaused: true }, "vault_paused"],
  ])("stops on %s named by the caller", async (_n, v, rule) => {
    api([v]);
    expect(await safeEarn({ wallet: WALLET, amount: "1", vaultId: v.vaultId })).toMatchObject({ decision: "STOP", policyRule: rule, calls: null, erc5792Batch: null });
    expect(posted).toHaveLength(0);
  });
  it("does not pick a tiny vault by itself", async () => {
    api([{ ...MORPHO, metrics: { ...MORPHO.metrics, tvlUsd: "900" } }]);
    await expect(safeEarn({ wallet: WALLET, amount: "1" })).rejects.toThrow(/not charged/);
    expect(await safeEarn({ wallet: WALLET, amount: "1", vaultId: "morpho-usdc" })).toMatchObject({ decision: "GO", smallVault: expect.stringContaining("$900") });
  });
  it("stops when the vault contract holds another asset, and never guesses when it cannot be read", async () => {
    api([MORPHO]);
    chain.asset = ROGUE;
    expect((await safeEarn({ wallet: WALLET, amount: "1" })).decision).toBe("STOP");
    chain.down = true;
    await expect(safeEarn({ wallet: WALLET, amount: "1" })).rejects.toThrow(/not charged/);
  });
  it("passes on the API's own reason", async () => {
    api([MORPHO], [], 422);
    await expect(safeEarn({ wallet: WALLET, amount: "1" })).rejects.toThrow(/insufficient token balance/);
  });
  it("reads every page of vaults", async () => {
    vi.stubGlobal("fetch", vi.fn(async (u: unknown) => new Response(JSON.stringify(String(u).includes("pageToken=p2") ? { vaults: [MORPHO] } : { vaults: [UPSHIFT], nextPageToken: "p2" }))));
    expect((await fetchBaseEarnVaults()).map((v) => v.vaultId)).toEqual(["upshift-usdc", "morpho-usdc"]);
    expect(vaultApyPct(MORPHO)).toBe(5.12);
  });
});
