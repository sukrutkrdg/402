import { createHmac } from "node:crypto";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const run = vi.hoisted(() => ({ handler: async (_p: Record<string, string>): Promise<unknown> => ({ verdict: "SAFE" }) }));
const booked = vi.hoisted(() => ({ settlements: [] as Array<Record<string, unknown>>, revenue: [] as unknown[][] }));

vi.mock("@/lib/services", () => ({
  getService: (id: string) => ({
    id,
    name: "Token Verdict",
    description: "A check",
    price: "$0.03",
    category: "Onchain",
    params: [{ name: "address", label: "Token", required: true }],
    handler: (p: Record<string, string>) => run.handler(p),
  }),
}));
vi.mock("@/lib/settlement-log", () => ({ recordSettlement: async (s: Record<string, unknown>) => void booked.settlements.push(s) }));
vi.mock("@/lib/keepalive-economics", () => ({
  isOwnPayer: () => false,
  recordExternalRevenue: async (...a: unknown[]) => void booked.revenue.push(a),
}));
vi.mock("@/lib/usage", () => ({ logUsage: async () => {}, srcHash: (s: string) => `h:${s}` }));
vi.mock("@/lib/health", () => ({ timed: (_: string, f: () => Promise<unknown>) => f(), errorStatus: (m: string) => (/required/.test(m) ? 400 : 500) }));

const PAY_TO = "0x973a31858f4d2125f48c880542da11a2796f12d6";
const PAYER = "0x1111111111111111111111111111111111111111";
const TX = `0x${"ab".repeat(32)}`;
const ENV = { OKX_API_KEY: "k", OKX_SECRET_KEY: "s3cret", OKX_PASSPHRASE: "p", PAY_TO_ADDRESS: PAY_TO };

let calls: Array<{ path: string; init: RequestInit }> = [];
let settle: Record<string, unknown>;
let status: Record<string, unknown>;

// The first import of the route is slow; keep it out of the first test's time.
beforeAll(async () => {
  await import("@/app/api/okx/[service]/route");
}, 60_000);
beforeEach(() => {
  vi.resetModules();
  calls = [];
  booked.settlements.length = 0;
  booked.revenue.length = 0;
  run.handler = async () => ({ verdict: "SAFE" });
  settle = { success: true, status: "success", transaction: TX, network: "eip155:196", payer: PAYER };
  status = { success: true, status: "pending" };
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const path = String(url).replace("https://web3.okx.com/api/v6/pay/x402", "");
    calls.push({ path, init });
    const data = path === "/supported"
      ? { kinds: [{ x402Version: 2, scheme: "exact", network: "eip155:196" }], extensions: [], signers: {} }
      : path === "/verify"
        ? { isValid: true, payer: PAYER }
        : path === "/settle"
          ? settle
          : status;
    return new Response(JSON.stringify({ code: "0", data }), { status: 200 });
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const at = async (service: string, headers: Record<string, string> = {}, query = "?address=0xabc") => {
  const { GET } = await import("@/app/api/okx/[service]/route");
  return GET(new NextRequest(`https://402.com.tr/api/okx/${service}${query}`, { headers }), { params: Promise.resolve({ service }) });
};
const terms = (res: Response) => JSON.parse(Buffer.from(res.headers.get("payment-required")!, "base64").toString("utf8"));
let nonce = 0;
async function pay(service = "token-verdict") {
  const t = terms(await at(service));
  const payload = {
    x402Version: 2,
    resource: t.resource,
    accepted: t.accepts[0],
    payload: {
      signature: "0x00",
      authorization: { from: PAYER, to: PAY_TO, value: t.accepts[0].amount, validAfter: "0", validBefore: "9999999999", nonce: `0x${String(++nonce).padStart(64, "0")}` },
    },
  };
  return at(service, { "payment-signature": Buffer.from(JSON.stringify(payload)).toString("base64") });
}
const paths = () => calls.map((c) => c.path.split("?")[0]);

describe("OKX.AI rail: the challenge", () => {
  it("asks for USDT0 on X Layer and nothing else", async () => {
    const res = await at("token-verdict", {}, "");
    expect(res.status).toBe(402);
    const t = terms(res);
    expect(t.resource.url).toBe("https://402.com.tr/api/okx/token-verdict");
    expect(t.accepts).toHaveLength(1);
    expect(t.accepts[0]).toMatchObject({
      scheme: "exact",
      network: "eip155:196",
      asset: "0x779ded0c9e1022225f8e0630b35a9b54be713736",
      amount: "30000",
      payTo: PAY_TO,
      extra: { name: "USD₮0", version: "1" },
    });
    const body = await res.json();
    expect(body.accepts).toEqual(t.accepts);
    expect(JSON.stringify(body)).not.toContain("/api/x402/");
    expect(body.input.note).not.toContain("POST");
  });

  it("serves only the listed services, and is off without keys", async () => {
    expect((await at("buy-credits")).status).toBe(404);
    vi.stubEnv("OKX_PASSPHRASE", "");
    expect((await at("token-verdict")).status).toBe(503);
    expect(calls).toHaveLength(0);
  });
});

describe("OKX.AI rail: a paid call", () => {
  it("delivers and books a settled payment", async () => {
    const res = await pay();
    expect(res.status).toBe(200);
    expect((await res.json()).data.verdict).toBe("SAFE");
    expect(paths()).toEqual(["/supported", "/verify", "/settle"]);
    expect(JSON.parse(String(calls[2].init.body)).syncSettle).toBe(true);
    expect(booked.settlements[0]).toMatchObject({ service: "token-verdict", tx: TX, network: "eip155:196", payer: PAYER });
    expect(booked.revenue[0]).toEqual([30, "token-verdict", PAYER, "xlayer"]);
  });

  it("never settles an error or a refusal", async () => {
    run.handler = async () => { throw new Error("address is required"); };
    expect((await pay()).status).toBe(400);
    run.handler = async () => ({ verdict: "UNKNOWN", receipt: { refundable: true } });
    expect((await pay()).status).toBe(502);
    expect(paths()).not.toContain("/settle");
    expect(booked.settlements).toHaveLength(0);
  });

  it("withholds the result when the chain never confirms the payment", async () => {
    const { OkxFacilitator } = await import("@/lib/okx-pay");
    const f = new OkxFacilitator({ apiKey: "k", secretKey: "s", passphrase: "p" }, 1);
    settle = { ...settle, status: "pending" };
    const args = [{} as never, {} as never] as const;
    expect(await f.settle(...args)).toMatchObject({ success: false, errorReason: "settlement_unconfirmed" });
    status = { success: true, status: "success" };
    expect(await f.settle(...args)).toMatchObject({ success: true, status: "success", transaction: TX });
    status = { success: false, status: "failed", errorReason: "reverted" };
    expect(await f.settle(...args)).toMatchObject({ success: false, errorReason: "reverted" });
  });

  it("does not deliver when OKX reports a failed settlement", async () => {
    settle = { success: false, errorReason: "insufficient_funds", transaction: "", network: "eip155:196" };
    const res = await pay();
    expect(res.status).toBe(402);
    expect(await res.text()).not.toContain("SAFE");
    expect(booked.settlements).toHaveLength(0);
  });
});

describe("OKX.AI rail: the OKX client", () => {
  it("signs each request the OKX way", async () => {
    await at("token-verdict");
    const h = calls[0].init.headers as Record<string, string>;
    const want = createHmac("sha256", "s3cret").update(`${h["OK-ACCESS-TIMESTAMP"]}GET/api/v6/pay/x402/supported`).digest("base64");
    expect(h["OK-ACCESS-SIGN"]).toBe(want);
  });

  it("treats an error code inside an HTTP 200 as a failure", async () => {
    const { OkxFacilitator } = await import("@/lib/okx-pay");
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ code: "50111", msg: "Invalid key", data: {} })));
    await expect(new OkxFacilitator({ apiKey: "k", secretKey: "s", passphrase: "p" }).getSupported()).rejects.toThrow("50111");
  });
});
