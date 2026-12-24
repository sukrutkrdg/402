import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
vi.mock("@/lib/kv", () => ({ kvGet: vi.fn(async () => null), kvSet: vi.fn(async () => undefined) }));
import { goPlusGetJson, resetGoPlusAuth } from "@/lib/goplus-auth";

/**
 * GoPlus reports a used-up app quota as HTTP 200 + an error code. Production
 * (app key set) failed 17 services that way while local (anonymous) worked.
 */
describe("goPlusGetJson", () => {
  beforeEach(() => {
    resetGoPlusAuth();
    vi.stubEnv("GOPLUS_APP_KEY", "k");
    vi.stubEnv("GOPLUS_APP_SECRET", "s");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
  const tokenCall = ok({ code: 1, result: { access_token: "tok", expires_in: 3600 } });

  it("falls back to the anonymous quota when our token is refused with 200 + too many requests", async () => {
    const calls: Array<Record<string, string> | undefined> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { headers?: Record<string, string> }) => {
      if (url.endsWith("/api/v1/token")) return tokenCall;
      calls.push(init?.headers);
      return init?.headers?.authorization ? ok({ code: 4029, message: "too many requests" }) : ok({ code: 1, result: { x: 1 } });
    }));
    const j = await goPlusGetJson("https://api.gopluslabs.io/api/v1/token_security/42161?contract_addresses=0xabc");
    expect(j?.code).toBe(1);
    expect(calls[0]?.authorization).toBe("tok");
    expect(calls[1]?.authorization).toBeUndefined();
  });

  it("retries once more after a rate limit, and returns the error body when nothing answers", async () => {
    vi.stubEnv("GOPLUS_APP_SECRET", "");
    const f = vi.fn(async () => ok({ code: 4029, message: "too many requests" }));
    vi.stubGlobal("fetch", f);
    const j = await goPlusGetJson("https://api.gopluslabs.io/x");
    expect(j?.code).toBe(4029);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("does not retry a served answer", async () => {
    vi.stubEnv("GOPLUS_APP_SECRET", "");
    const f = vi.fn(async () => ok({ code: 2, result: [] }));
    vi.stubGlobal("fetch", f);
    expect((await goPlusGetJson("https://api.gopluslabs.io/x"))?.code).toBe(2);
    expect(f).toHaveBeenCalledTimes(1);
  });
});
