import { describe, it, expect, vi, beforeEach } from "vitest";
import { encodeAbiParameters, encodeEventTopics, parseAbiItem, verifyMessage } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

vi.mock("server-only", () => ({}));

const { kvMock, creditsMock, refundMetaMock, chain, settleMock, rlMock } = vi.hoisted(() => ({
  kvMock: {
    kvConfigured: vi.fn(() => true),
    kvGetResult: vi.fn(async (_k: string) => ({ ok: true as const, value: null as string | null })),
    kvSetNx: vi.fn(),
    kvSetNxResult: vi.fn(),
    kvDel: vi.fn(async (_k: string) => {}),
    kvSetChecked: vi.fn(async (_k: string, _v: string, _ttl?: number) => ({ ok: true })),
  },
  creditsMock: { mintCredits: vi.fn(), linkCreditOwner: vi.fn(async () => {}) },
  refundMetaMock: vi.fn(async () => {}),
  chain: { receipt: null as unknown, head: 100n, blockTs: 0n, blockFail: false },
  settleMock: vi.fn(async () => {}),
  rlMock: vi.fn(async () => ({ ok: true, retryAfterMs: 0 })),
}));
vi.mock("@/lib/kv", () => kvMock);
vi.mock("@/lib/credit-refund", () => ({ recordCreditPurchaseMeta: refundMetaMock }));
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
  it("sells nothing under 1 USDC and adds +1c tag bonus only when roundUpTag is set", () => {
    expect(creditsForPayment(990_000n)).toBeNull();
    expect(creditsForPayment(5_004_821n, false)).toEqual({ cents: 550, paidUsd: 5, tier: "5" });
    expect(creditsForPayment(5_004_821n, true)).toEqual({ cents: 551, paidUsd: 5, tier: "5" });
    expect(creditsForPayment(5_000_000n, true)).toEqual({ cents: 550, paidUsd: 5, tier: "5" });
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

  it("mints nothing when the claimed mark cannot be written, and frees the payment for a retry", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    kvMock.kvSetChecked.mockResolvedValue({ ok: false });
    const signature = await account.signMessage({ message: ethCreditClaimMessage(HASH) });
    expect((await post({ txHash: HASH, signature })).status).toBe(503);
    expect(creditsMock.mintCredits).not.toHaveBeenCalled();
    expect(kvMock.kvDel).toHaveBeenCalledWith(`ethcredit:tx:${HASH}`);
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it("marks the payment as claimed before it mints, and never frees it afterwards", async () => {
    settleMock.mockRejectedValueOnce(new Error("late failure"));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const signature = await account.signMessage({ message: ethCreditClaimMessage(HASH) });
    expect((await post({ txHash: HASH, signature })).status).toBe(500);
    expect(kvMock.kvSetChecked.mock.invocationCallOrder[0]).toBeLessThan(creditsMock.mintCredits.mock.invocationCallOrder[0]);
    expect(kvMock.kvDel).not.toHaveBeenCalled();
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

  it("supports signature-free pre-order creation and claiming without personal_sign", async () => {
    const storedOrders = new Map<string, string>();
    kvMock.kvSetChecked.mockImplementation(async (k: string, v: string) => {
      storedOrders.set(k, v);
      return { ok: true };
    });
    kvMock.kvGetResult.mockImplementation(async (k: string) => ({
      ok: true as const,
      value: storedOrders.get(k) ?? null,
    }));
    kvMock.kvDel.mockImplementation(async (k: string) => {
      storedOrders.delete(k);
    });

    const { POST: postOrder } = await import("@/app/api/credits/ethereum/order/route");
    const { NextRequest } = await import("next/server");
    const orderRes = await postOrder(
      new NextRequest("https://402.com.tr/api/credits/ethereum/order", {
        method: "POST",
        body: JSON.stringify({ sender: account.address, usd: 5 }),
      }),
    );
    expect(orderRes.status).toBe(200);
    const orderJson = await orderRes.json();
    expect(orderJson.orderId).toMatch(/^[0-9a-f]{24}$/);
    expect(orderJson.orderSecret).toMatch(/^eos_[0-9a-f]{48}$/);
    const exactMicro = BigInt(orderJson.exactAmountBaseUnits);
    expect(exactMicro).toBeGreaterThan(5_000_000n);
    expect(exactMicro).toBeLessThan(5_010_000n);

    // Wrong secret is rejected BEFORE locking ethcredit:tx:<hash>
    kvMock.kvSetNxResult.mockClear();
    const badSecretRes = await post({
      txHash: HASH,
      orderId: orderJson.orderId,
      orderSecret: "eos_" + "f".repeat(48),
    });
    expect(badSecretRes.status).toBe(401);
    expect(kvMock.kvSetNxResult).not.toHaveBeenCalled();

    // A transfer older than the order -> 401: it proves nothing about who sent it
    chain.receipt = { status: "success", blockNumber: 90n, to: ETH_USDC, logs: [transferLog(account.address, PAYTO, exactMicro)] };
    chain.blockTs = BigInt(Math.floor(Date.now() / 1000) - 60);
    const tooOld = await post({ txHash: HASH, orderId: orderJson.orderId, orderSecret: orderJson.orderSecret });
    expect(tooOld.status).toBe(401);
    expect((await tooOld.json()).error).toMatch(/after it was created/);
    chain.blockTs = BigInt(Math.floor(Date.now() / 1000));

    // Wrong sender on-chain -> 401 and releases txHash lock
    const stranger = privateKeyToAccount(generatePrivateKey());
    chain.receipt = { status: "success", blockNumber: 90n, to: ETH_USDC, logs: [transferLog(stranger.address, PAYTO, exactMicro)] };
    const wrongSender = await post({ txHash: HASH, orderId: orderJson.orderId, orderSecret: orderJson.orderSecret });
    expect(wrongSender.status).toBe(401);
    expect(creditsMock.mintCredits).not.toHaveBeenCalled();

    // Wrong micro-unit amount -> 402 and does not consume payment
    chain.receipt = { status: "success", blockNumber: 90n, to: ETH_USDC, logs: [transferLog(account.address, PAYTO, 5_000_000n)] };
    const wrongAmt = await post({ txHash: HASH, orderId: orderJson.orderId, orderSecret: orderJson.orderSecret });
    expect(wrongAmt.status).toBe(402);
    expect(creditsMock.mintCredits).not.toHaveBeenCalled();

    // Exact match from registered sender -> mints 551c (+1c tag bonus, $5.00 principal) with zero signature
    chain.receipt = { status: "success", blockNumber: 90n, to: ETH_USDT, logs: [transferLog(account.address, PAYTO, exactMicro, ETH_USDT)] };
    creditsMock.mintCredits.mockResolvedValueOnce({ creditToken: "ck_" + "9".repeat(36), balanceUsd: 5.51 });
    const claimRes = await post({ txHash: HASH, orderId: orderJson.orderId, orderSecret: orderJson.orderSecret });
    expect(claimRes.status).toBe(200);
    const claimed = await claimRes.json();
    expect(claimed.claimMethod).toBe("order");
    expect(claimed.asset).toBe("USDT");
    expect(creditsMock.mintCredits).toHaveBeenCalledWith(551, 5);
    expect(refundMetaMock).toHaveBeenCalledWith(
      claimed.creditToken,
      expect.objectContaining({
        paidCents: 500,
        mintedCents: 551,
        payer: account.address.toLowerCase(),
        network: "eip155:1",
        asset: "USDT",
        verified: true,
      }),
    );

    // Order is single-use (deleted after successful claim)
    const reuseOrder = await post({
      txHash: "0x" + "cd".repeat(32),
      orderId: orderJson.orderId,
      orderSecret: orderJson.orderSecret,
    });
    expect(reuseOrder.status).toBe(404);
  });

  it("validates pre-order inputs and handles tag exhaustion / storage outage", async () => {
    const { POST: postOrder } = await import("@/app/api/credits/ethereum/order/route");
    const { NextRequest } = await import("next/server");
    const req = (b: unknown) =>
      postOrder(new NextRequest("https://402.com.tr/api/credits/ethereum/order", { method: "POST", body: JSON.stringify(b) }));

    expect((await req({ sender: "0x123", usd: 5 })).status).toBe(400);
    expect((await req({ sender: "0x0000000000000000000000000000000000000000", usd: 5 })).status).toBe(400);
    expect((await req({ sender: account.address, usd: 0.5 })).status).toBe(400);
    expect((await req({ sender: account.address, usd: 5.123 })).status).toBe(400);

    kvMock.kvSetNxResult.mockResolvedValue("held");
    expect((await req({ sender: account.address, usd: 5 })).status).toBe(409);

    kvMock.kvSetNxResult.mockResolvedValue("error");
    expect((await req({ sender: account.address, usd: 5 })).status).toBe(503);
  });
});
