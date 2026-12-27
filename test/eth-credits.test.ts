import { describe, it, expect, vi, beforeEach } from "vitest";
import { encodeAbiParameters, encodeEventTopics, parseAbiItem, verifyMessage } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

vi.mock("server-only", () => ({}));

const { kvMock, creditsMock, chain, settleMock, rlMock } = vi.hoisted(() => ({
  kvMock: {
    kvConfigured: vi.fn(() => true),
    kvSetNx: vi.fn(),
    kvSetNxResult: vi.fn(),
    kvDel: vi.fn(async () => {}),
    kvSetChecked: vi.fn(async () => ({ ok: true })),
  },
  creditsMock: { mintCredits: vi.fn(), linkCreditOwner: vi.fn(async () => {}) },
  chain: { receipt: null as unknown, head: 100n, blockTs: 0n, blockFail: false },
  settleMock: vi.fn(async () => {}),
  rlMock: vi.fn(async () => ({ ok: true, retryAfterMs: 0 })),
}));
vi.mock("@/lib/kv", () => kvMock);
vi.mock("@/lib/rate-limit", () => ({ clientIp: () => "1.2.3.4", rateLimitKv: rlMock }));
vi.mock("@/lib/settlement-log", () => ({ recordSettlement: settleMock }));
vi.mock("@/lib/config", () => ({ getConfig: () => ({ payTo: PAYTO }), getSiteUrl: () => "https://402.com.tr" }));
vi.mock("@/lib/credits", async (orig) => ({ ...(await orig<typeof import("@/lib/credits")>()), ...creditsMock }));
vi.mock("viem", async (orig) => {
  const real = await orig<typeof import("viem")>();
  return {
    ...real,
    createPublicClient: () => ({
      getTransactionReceipt: async () => {
        if (!chain.receipt) throw new Error("not found");
        return chain.receipt;
      },
      getBlockNumber: async () => {
        if (chain.blockFail) throw new Error("rpc down");
        return chain.head;
      },
      getBlock: async () => {
        if (chain.blockFail) throw new Error("rpc down");
        return { timestamp: chain.blockTs };
      },
      verifyMessage: (a: Parameters<typeof real.verifyMessage>[0]) => real.verifyMessage(a),
    }),
  };
});

const PAYTO = "0x973a31858f4d2125f48c880542da11a2796f12d6";
const ETH_DAI = "0x6b175474e89094c44da98b954eedeac495271d0f";
import { readEthPayment, creditsForPayment, ethCreditClaimMessage, ETH_USDC, ETH_USDT } from "@/lib/eth-credits";

const TRANSFER = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
const transferLog = (from: string, to: string, micro: bigint, token = ETH_USDC) => ({
  address: token,
  topics: encodeEventTopics({ abi: [TRANSFER], eventName: "Transfer", args: { from: from as `0x${string}`, to: to as `0x${string}` } }) as string[],
  data: encodeAbiParameters([{ type: "uint256" }], [micro]),
});
const HASH = "0x" + "ab".repeat(32);

describe("readEthPayment", () => {
  const payer = "0x1111111111111111111111111111111111111111";
  it("sums one sender's USDC or USDT transfers to payTo, and rejects mixed assets", () => {
    const r = readEthPayment({ status: "success", logs: [transferLog(payer, PAYTO, 3_000_000n), transferLog(payer, PAYTO, 2_000_000n)] }, PAYTO);
    expect(r).toEqual({ ok: true, payer, paidMicro: 5_000_000n, asset: "USDC" });
    const usdt = readEthPayment({ status: "success", logs: [transferLog(payer, PAYTO, 5_000_000n, ETH_USDT)] }, PAYTO);
    expect(usdt).toEqual({ ok: true, payer, paidMicro: 5_000_000n, asset: "USDT" });
    const mixed = readEthPayment({ status: "success", logs: [transferLog(payer, PAYTO, 3_000_000n, ETH_USDC), transferLog(payer, PAYTO, 2_000_000n, ETH_USDT)] }, PAYTO);
    expect(mixed.ok).toBe(false);
  });
  it("ignores other tokens and other recipients", () => {
    const r = readEthPayment({ status: "success", logs: [transferLog(payer, PAYTO, 9n, ETH_DAI), transferLog(payer, payer, 9n)] }, PAYTO);
    expect(r.ok).toBe(false);
  });
  it("refuses two payers, a failed tx, an x402 settlement and Permit2", () => {
    const two = readEthPayment({ status: "success", logs: [transferLog(payer, PAYTO, 1n), transferLog("0x2222222222222222222222222222222222222222", PAYTO, 1n)] }, PAYTO);
    expect(two.ok).toBe(false);
    expect(readEthPayment({ status: "reverted", logs: [transferLog(payer, PAYTO, 5_000_000n)] }, PAYTO).ok).toBe(false);
    const auth = { address: ETH_USDC, topics: ["0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5"], data: "0x" };
    expect(readEthPayment({ status: "success", logs: [transferLog(payer, PAYTO, 5_000_000n), auth] }, PAYTO).ok).toBe(false);
    expect(readEthPayment({ status: "success", to: "0x000000000022d473030f116ddee9f6b43ac78ba3", logs: [transferLog(payer, PAYTO, 5_000_000n)] }, PAYTO).ok).toBe(false);
    expect(readEthPayment({ status: "success", to: ETH_USDC, logs: [transferLog(payer, PAYTO, 5_000_000n), { address: "0x402085c248eea27d92e8b30b2c58ed07f9e20001", topics: [], data: "0x" }] }, PAYTO).ok).toBe(false);
  });
  it("ignores AuthorizationUsed emitted by a non-accepted token", () => {
    const otherAuth = { address: ETH_DAI, topics: ["0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5"], data: "0x" };
    expect(readEthPayment({ status: "success", logs: [transferLog(payer, PAYTO, 5_000_000n), otherAuth] }, PAYTO)).toEqual({ ok: true, payer, paidMicro: 5_000_000n, asset: "USDC" });
  });
});

describe("creditsForPayment", () => {
  it("applies the bonus of the largest pack reached, to every cent", () => {
    expect(creditsForPayment(1_000_000n)).toEqual({ cents: 100, paidUsd: 1, tier: "1" });
    expect(creditsForPayment(5_000_000n)).toEqual({ cents: 550, paidUsd: 5, tier: "5" });
    expect(creditsForPayment(7_000_000n)).toEqual({ cents: 770, paidUsd: 7, tier: "5" });
    expect(creditsForPayment(20_000_000n)?.cents).toBe(2400);
    expect(creditsForPayment(50_000_000n)?.cents).toBe(6500);
    expect(creditsForPayment(250_000_000n)?.cents).toBe(37500);
  });
  it("avoids floating-point truncation on the 100 tier (+40%)", () => {
    expect(creditsForPayment(102_450_000n)).toEqual({ cents: 14343, paidUsd: 102.45, tier: "100" });
    expect(creditsForPayment(102_500_000n)).toEqual({ cents: 14350, paidUsd: 102.5, tier: "100" });
  });
  it("sells nothing under 1 USDC", () => {
    expect(creditsForPayment(990_000n)).toBeNull();
  });
});

describe("POST /api/credits/ethereum", () => {
  const account = privateKeyToAccount(generatePrivateKey());
  const post = async (body: unknown) => {
    const { POST } = await import("@/app/api/credits/ethereum/route");
    const { NextRequest } = await import("next/server");
    return POST(new NextRequest("https://402.com.tr/api/credits/ethereum", { method: "POST", body: JSON.stringify(body) }));
  };

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.ETH_CREDITS;
    kvMock.kvConfigured.mockReturnValue(true);
    kvMock.kvSetNx.mockResolvedValue(true);
    kvMock.kvSetNxResult.mockResolvedValue("acquired");
    kvMock.kvSetChecked.mockResolvedValue({ ok: true });
    rlMock.mockResolvedValue({ ok: true, retryAfterMs: 0 });
    creditsMock.mintCredits.mockResolvedValue({ creditToken: "ck_" + "0".repeat(36), balanceUsd: 5.5 });
    chain.receipt = { status: "success", blockNumber: 90n, to: ETH_USDC, logs: [transferLog(account.address, PAYTO, 5_000_000n)] };
    chain.head = 100n;
    chain.blockTs = BigInt(Math.floor(Date.now() / 1000) - 60);
    chain.blockFail = false;
  });

  it("GET returns instructions and respects the ETH_CREDITS=off kill switch", async () => {
    const { GET } = await import("@/app/api/credits/ethereum/route");
    const ok = GET();
    expect(ok.status).toBe(200);
    const info = await ok.json();
    expect(info.network).toBe("eip155:1");
    expect(info.payTo).toBe(PAYTO);

    process.env.ETH_CREDITS = "off";
    expect(GET().status).toBe(404);
  }, 60_000);

  it("mints credits for the paying wallet's signed claim, once", async () => {
    const signature = await account.signMessage({ message: ethCreditClaimMessage(HASH) });
    expect(await verifyMessage({ address: account.address, message: ethCreditClaimMessage(HASH), signature })).toBe(true);
    const res = await post({ txHash: HASH, signature });
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.creditToken).toMatch(/^ck_/);
    expect(creditsMock.mintCredits).toHaveBeenCalledWith(550, 5);
    expect(creditsMock.linkCreditOwner).toHaveBeenCalledWith(account.address.toLowerCase(), j.creditToken);
    expect(settleMock).toHaveBeenCalledWith(expect.objectContaining({ network: "eip155:1", tx: HASH, price: "$5.00" }));

    kvMock.kvSetNxResult.mockResolvedValue("held");
    expect((await post({ txHash: HASH, signature })).status).toBe(409);
  }, 60_000);

  it("returns 503 on KV lock error instead of 409 already claimed", async () => {
    kvMock.kvSetNxResult.mockResolvedValue("error");
    const signature = await account.signMessage({ message: ethCreditClaimMessage(HASH) });
    expect((await post({ txHash: HASH, signature })).status).toBe(503);
    expect(creditsMock.mintCredits).not.toHaveBeenCalled();
  });

  it("returns 404 when disabled, 503 without KV, and 429 when rate limited", async () => {
    const signature = await account.signMessage({ message: ethCreditClaimMessage(HASH) });
    process.env.ETH_CREDITS = "off";
    expect((await post({ txHash: HASH, signature })).status).toBe(404);
    delete process.env.ETH_CREDITS;

    kvMock.kvConfigured.mockReturnValue(false);
    expect((await post({ txHash: HASH, signature })).status).toBe(503);
    kvMock.kvConfigured.mockReturnValue(true);

    rlMock.mockResolvedValue({ ok: false, retryAfterMs: 5000 });
    expect((await post({ txHash: HASH, signature })).status).toBe(429);
  });

  it("releases the lock when tx is missing, RPC fails, or mintCredits throws", async () => {
    const signature = await account.signMessage({ message: ethCreditClaimMessage(HASH) });
    chain.receipt = null;
    expect((await post({ txHash: HASH, signature })).status).toBe(400);
    expect(kvMock.kvDel).toHaveBeenCalledTimes(1);

    chain.receipt = { status: "success", blockNumber: 90n, to: ETH_USDC, logs: [transferLog(account.address, PAYTO, 5_000_000n)] };
    chain.blockFail = true;
    expect((await post({ txHash: HASH, signature })).status).toBe(503);
    expect(kvMock.kvDel).toHaveBeenCalledTimes(2);

    chain.blockFail = false;
    creditsMock.mintCredits.mockRejectedValueOnce(new Error("kv write failed"));
    expect((await post({ txHash: HASH, signature })).status).toBe(503);
    expect(kvMock.kvDel).toHaveBeenCalledTimes(3);
  });

  it("still returns 200 if writing the claimed mark fails twice after minting", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    kvMock.kvSetChecked.mockResolvedValue({ ok: false });
    const signature = await account.signMessage({ message: ethCreditClaimMessage(HASH) });
    expect((await post({ txHash: HASH, signature })).status).toBe(200);
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it("refuses a signature from another wallet and does not consume the payment", async () => {
    const other = privateKeyToAccount(generatePrivateKey());
    const res = await post({ txHash: HASH, signature: await other.signMessage({ message: ethCreditClaimMessage(HASH) }) });
    expect(res.status).toBe(401);
    expect(creditsMock.mintCredits).not.toHaveBeenCalled();
    expect(kvMock.kvDel).toHaveBeenCalled();
  });

  it("asks to wait for confirmations, and refuses a stale payment", async () => {
    const signature = await account.signMessage({ message: ethCreditClaimMessage(HASH) });
    chain.head = 91n;
    expect((await post({ txHash: HASH, signature })).status).toBe(400);
    chain.head = 100n;
    chain.blockTs = BigInt(Math.floor(Date.now() / 1000) - 2 * 86400);
    expect((await post({ txHash: HASH, signature })).status).toBe(400);
    expect(creditsMock.mintCredits).not.toHaveBeenCalled();
  });

  it("refuses under 1 USDC and a malformed hash", async () => {
    chain.receipt = { status: "success", blockNumber: 90n, logs: [transferLog(account.address, PAYTO, 500_000n)] };
    const signature = await account.signMessage({ message: ethCreditClaimMessage(HASH) });
    expect((await post({ txHash: HASH, signature })).status).toBe(402);
    expect((await post({ txHash: "0x12", signature })).status).toBe(400);
  });
});
