import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * The MPP rail on Tempo. The challenges are the library's own; the two steps that
 * need the chain (check the signed transfer, send it) are stood in for. Both were
 * run for real on Tempo's test network when this was written.
 */

const run = vi.hoisted(() => ({ handler: async (_p: Record<string, string>): Promise<unknown> => ({ verdict: "SAFE" }), calls: 0 }));
const booked = vi.hoisted(() => ({ settlements: [] as Array<Record<string, unknown>>, revenue: [] as unknown[][] }));
const chain = vi.hoisted(() => ({
  check: null as unknown,
  settle: null as unknown,
  sent: 0,
  validForMs: 25_000,
}));
const kv = vi.hoisted(() => ({ lockError: false }));

vi.mock("@/lib/services", () => ({
  getService: (id: string) =>
    id === "nope"
      ? undefined
      : {
          id,
          name: "Token Verdict — “quick”",
          description: "A check",
          price: "$0.03",
          category: "Onchain",
          params: [{ name: "address", label: "Token", required: true }],
          handler: (p: Record<string, string>) => (run.calls++, run.handler(p)),
        },
}));
vi.mock("@/lib/settlement-log", () => ({ recordSettlement: async (s: Record<string, unknown>) => void booked.settlements.push(s) }));
vi.mock("@/lib/keepalive-economics", () => ({
  isOwnPayer: () => false,
  recordExternalRevenue: async (...a: unknown[]) => void booked.revenue.push(a),
}));
vi.mock("@/lib/usage", () => ({ logUsage: async () => {}, srcHash: (s: string) => `h:${s}` }));
vi.mock("@/lib/health", () => ({ timed: (_: string, f: () => Promise<unknown>) => f(), errorStatus: (m: string) => (/required/.test(m) ? 400 : 500) }));
vi.mock("@/lib/kv", async (orig) => {
  const real = await orig<typeof import("@/lib/kv")>();
  return { ...real, kvSetNxResult: async (k: string, t: number) => (kv.lockError && k.startsWith("mpp:auth:") ? "error" : real.kvSetNxResult(k, t)) };
});
vi.mock("@/lib/mpp-pay", async (orig) => {
  const real = await orig<typeof import("@/lib/mpp-pay")>();
  const { Credential } = await import("mppx");
  return {
    ...real,
    checkMppPayment: async (req: Request) => {
      if (chain.check) throw chain.check;
      const credential = Credential.fromRequest(req);
      return { credential, challengeId: credential.challenge.id, payer: PAYER, validUntil: Date.now() + chain.validForMs };
    },
    settleMppPayment: async () => {
      chain.sent++;
      if (chain.settle) throw chain.settle;
      return { tx: TX, header: "receipt" };
    },
  };
});

const PAY_TO = "0x973a31858f4d2125f48c880542da11a2796f12d6";
const PAYER = "0x1111111111111111111111111111111111111111";
const TX = `0x${"ab".repeat(32)}` as const;

// The first import of the route is slow; keep it out of the first test's time.
beforeAll(async () => {
  await import("@/app/api/mpp/[service]/route");
}, 60_000);
beforeEach(() => {
  booked.settlements.length = 0;
  booked.revenue.length = 0;
  run.calls = 0;
  run.handler = async () => ({ verdict: "SAFE" });
  Object.assign(chain, { check: null, settle: null, sent: 0, validForMs: 25_000 });
  kv.lockError = false;
  vi.stubEnv("MPP_SECRET_KEY", "k".repeat(40));
  vi.stubEnv("PAY_TO_ADDRESS", PAY_TO);
});
afterEach(() => vi.unstubAllEnvs());

const call = async (service: string, init: { headers?: Record<string, string>; method?: string; body?: string } = {}, query = "?address=0xabc") => {
  const route = await import("@/app/api/mpp/[service]/route");
  const req = new NextRequest(`https://402.com.tr/api/mpp/${service}${query}`, init);
  return (init.method === "POST" ? route.POST : route.GET)(req, { params: Promise.resolve({ service }) });
};
/** A payment for a fresh challenge, as a client would send it. */
async function signed(service = "token-verdict") {
  const { Challenge, Credential } = await import("mppx");
  const res = await call(service);
  const challenge = Challenge.fromResponse(res);
  return { authorization: Credential.serialize(Credential.from({ challenge, payload: { type: "transaction", signature: "0x76" } })) };
}
const terms = (res: Response) => {
  const h = res.headers.get("www-authenticate")!;
  return { header: h, request: JSON.parse(Buffer.from(/request="([^"]+)"/.exec(h)![1], "base64url").toString("utf8")) };
};

describe("MPP rail: the challenge", () => {
  it("asks for USDC.e on Tempo, to our wallet, and says how to call", async () => {
    const res = await call("token-verdict", {}, "");
    expect(res.status).toBe(402);
    const { header, request } = terms(res);
    expect(header).toMatch(/^Payment /);
    expect(header).toContain('realm="402.com.tr"');
    expect(request).toMatchObject({ amount: "30000", methodDetails: { chainId: 4217, supportedModes: ["pull"] } });
    expect(request.currency.toLowerCase()).toBe("0x20c000000000000000000000b9537d11c60e8b50");
    expect(request.recipient.toLowerCase()).toBe(PAY_TO);
    const body = await res.json();
    expect(body).toMatchObject({ status: 402, service: "token-verdict", price: "$0.03" });
    expect(JSON.stringify(body)).not.toContain("/api/x402/");
    expect(run.calls).toBe(0);
  });

  it("gives every caller a challenge of its own", async () => {
    const ids = await Promise.all([call("token-verdict"), call("token-verdict")]).then((r) => r.map((x) => /id="([^"]+)"/.exec(terms(x).header)![1]));
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("answers as the MPP host there, and a challenge from one address is not for the other", async () => {
    const res = await call("token-verdict", { headers: { host: "mpp.402.com.tr" } });
    expect(terms(res).header).toContain('realm="mpp.402.com.tr"');
    expect(JSON.stringify(await res.json())).toContain("https://mpp.402.com.tr/api/mpp/token-verdict");
    const other = await call("token-verdict", { headers: { host: "evil.example" } });
    expect(terms(other).header).toContain('realm="402.com.tr"');
  });

  it("is off without a proper key, and sells no credit packs", async () => {
    expect((await call("buy-credits")).status).toBe(404);
    expect((await call("nope")).status).toBe(404);
    vi.stubEnv("MPP_SECRET_KEY", "too-short");
    expect((await call("token-verdict")).status).toBe(503);
  });

  it("uses the test network only away from the live site", async () => {
    const { mppNetwork } = await import("@/lib/mpp-pay");
    vi.stubEnv("MPP_TESTNET", "1");
    expect(mppNetwork()).toBe("eip155:42431");
    vi.stubEnv("VERCEL_ENV", "production");
    expect(mppNetwork()).toBe("eip155:4217");
  });
});

describe("MPP rail: a paid call", () => {
  it("delivers and books a settled payment", async () => {
    const res = await call("token-verdict", { headers: await signed() });
    expect(res.status).toBe(200);
    expect((await res.json()).data.verdict).toBe("SAFE");
    expect(res.headers.get("payment-receipt")).toBe("receipt");
    expect(res.headers.get("cache-control")).toContain("private");
    expect(booked.settlements[0]).toMatchObject({ service: "token-verdict", tx: TX, network: "eip155:4217", payer: PAYER, rail: "mpp" });
    expect(booked.revenue[0]).toEqual([30, "token-verdict", PAYER, "tempo"]);
  });

  it("takes the parameters from a JSON body too", async () => {
    let got: unknown;
    run.handler = async (p) => ((got = p), { verdict: "SAFE" });
    const headers = { ...(await signed()), "content-type": "application/json" };
    expect((await call("token-verdict", { method: "POST", headers, body: '{"address":"0xdef"}' }, "")).status).toBe(200);
    expect(got).toMatchObject({ address: "0xdef" });
    // A broken body still gets the price first, and with a payment it costs nothing.
    expect((await call("token-verdict", { method: "POST", body: "{" }, "")).status).toBe(402);
    expect((await call("token-verdict", { method: "POST", headers: await signed(), body: "{" }, "")).status).toBe(400);
    expect(chain.sent).toBe(1);
  });

  it("never takes the money for an error or a refusal, and the payment stays usable", async () => {
    const headers = await signed();
    run.handler = async () => { throw new Error("address is required"); };
    expect((await call("token-verdict", { headers })).status).toBe(400);
    run.handler = async () => ({ verdict: "UNKNOWN", receipt: { refundable: true } });
    expect((await call("token-verdict", { headers })).status).toBe(502);
    expect(chain.sent).toBe(0);
    run.handler = async () => ({ verdict: "SAFE" });
    expect((await call("token-verdict", { headers })).status).toBe(200);
    expect(chain.sent).toBe(1);
  });

  it("runs the service once for copies of one payment", async () => {
    const headers = await signed();
    const all = await Promise.all([1, 2, 3].map(() => call("token-verdict", { headers })));
    expect(all.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect((await call("token-verdict", { headers })).status).toBe(409);
    expect(run.calls).toBe(1);
    expect(chain.sent).toBe(1);
  });

  it("withholds the answer when the transfer fails", async () => {
    const { Errors } = await import("mppx");
    chain.settle = new Errors.VerificationFailedError({ reason: "transaction reverted" });
    const res = await call("token-verdict", { headers: await signed() });
    expect(res.status).toBe(402);
    const text = await res.text();
    expect(text).not.toContain("SAFE");
    expect(text).toContain("transaction reverted");
    expect(booked.settlements).toHaveLength(0);
  });

  it("asks for the same payment again when its outcome is unknown, and then delivers", async () => {
    const { Errors } = await import("mppx");
    const headers = await signed();
    chain.settle = new Errors.BroadcastOutcomeUnknownError({ cause: new Error("timeout"), transactionHash: TX });
    const first = await call("token-verdict", { headers });
    expect(first.status).toBe(402);
    expect(first.headers.get("www-authenticate")).toBeNull(); // a new challenge here would make the client pay twice
    expect((await first.json()).type).toContain("payment-outcome-unknown");
    chain.settle = null;
    chain.validForMs = -1; // by now the transfer could no longer be sent, only looked up
    expect((await call("token-verdict", { headers })).status).toBe(200);
  });

  it.each(["error", "refusal"])("keeps the original answer for a retry after an unknown outcome when the service would now return a %s", async (failure) => {
    const { Errors } = await import("mppx");
    const headers = await signed();
    chain.settle = new Errors.BroadcastOutcomeUnknownError({ cause: new Error("timeout"), transactionHash: TX });
    expect((await call("token-verdict", { headers })).status).toBe(402);
    chain.settle = null;
    chain.validForMs = -1;
    run.handler = async () => {
      if (failure === "error") throw new Error("upstream down");
      return { verdict: "UNKNOWN", receipt: { refundable: true } };
    };
    const other = await call("token-verdict", { headers }, "?address=0xdef");
    expect(other.status).toBe(409);
    expect(await other.text()).not.toContain("SAFE");
    const retry = await call("token-verdict", { headers });
    expect(retry.status).toBe(200);
    expect((await retry.json()).data.verdict).toBe("SAFE");
    expect(retry.headers.get("payment-receipt")).toBe("receipt");
    expect(run.calls).toBe(1);
    expect(booked.settlements).toHaveLength(1);
    expect((await call("token-verdict", { headers })).status).toBe(409);
  });

  it("does not store a credential answer, and does not say an unknown payment was not charged", async () => {
    const { kvGet } = await import("@/lib/kv");
    const { Credential } = await import("mppx");
    const { createHash } = await import("node:crypto");
    run.handler = async () => ({ tokens: ["private-token"] });
    const headers = await signed("secure-token");
    chain.settle = new Error("fetch failed");
    expect((await call("secure-token", { headers })).status).toBe(402);
    const credential = Credential.deserialize(headers.authorization);
    const mark = createHash("sha256").update(credential.challenge.id).digest("hex").slice(0, 32);
    expect(await kvGet(`mpp:sent:${mark}`)).toBe("1");
    chain.settle = null;
    run.handler = async () => ({ verdict: "UNKNOWN", receipt: { refundable: true } });
    const retry = await call("secure-token", { headers });
    expect(retry.status).toBe(402);
    expect(retry.headers.get("www-authenticate")).toBeNull();
    const body = await retry.json();
    expect(body.type).toContain("payment-outcome-unknown");
    expect(body.charged).not.toBe(false);
  });

  it("does not claim the money stayed when the node or KV went away while sending", async () => {
    chain.settle = new Error("fetch failed");
    const res = await call("token-verdict", { headers: await signed() });
    expect(res.status).toBe(402);
    expect(res.headers.get("www-authenticate")).toBeNull();
    const body = await res.json();
    expect(body.type).toContain("payment-outcome-unknown");
    expect(JSON.stringify(body)).not.toContain("SAFE");
  });

  it("does not start a service that could not be paid for in time", async () => {
    chain.validForMs = 5_000;
    const res = await call("token-verdict", { headers: await signed() });
    expect(res.status).toBe(402);
    expect(res.headers.get("www-authenticate")).toMatch(/^Payment /);
    expect(run.calls).toBe(0);
  });

  it("stops a service that outlasts the payment", async () => {
    chain.validForMs = 7_100;
    run.handler = () => new Promise(() => {});
    const res = await call("token-verdict", { headers: await signed() });
    expect(res.status).toBe(504);
    expect(chain.sent).toBe(0);
  }, 10_000);

  it("explains a bad payment, and keeps our own failures apart from it", async () => {
    const { Errors } = await import("mppx");
    chain.check = new Errors.VerificationFailedError({ reason: "amount mismatch" });
    const bad = await call("token-verdict", { headers: await signed() });
    expect(bad.status).toBe(402);
    expect((await bad.json()).detail).toContain("amount mismatch");
    chain.check = new Error("fetch failed https://rpc.example/key");
    const ours = await call("token-verdict", { headers: await signed() });
    expect(ours.status).toBe(503);
    expect(await ours.text()).not.toContain("rpc.example");
    expect(run.calls).toBe(0);
  });

  it("takes no payment while the lock cannot be written", async () => {
    kv.lockError = true;
    expect((await call("token-verdict", { headers: await signed() })).status).toBe(503);
    expect(run.calls).toBe(0);
    expect(chain.sent).toBe(0);
  });
});
