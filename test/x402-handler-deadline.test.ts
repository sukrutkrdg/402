import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { CREDIT_HANDLER_DEADLINE_MS, X402_HANDLER_DEADLINE_MS, runCreditHandler } from "@/lib/credit-deadline";

/**
 * The x402 rail settles on the response, after the handler. A handler that hung
 * to maxDuration was killed by the platform: not charged, but the buyer got a bare
 * 504 with no reason. The paid handler now races a deadline and answers with a
 * status withX402 never settles, saying so.
 */
const route = readFileSync(new URL("../src/app/api/x402/[service]/route.ts", import.meta.url), "utf8");
const code = route.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
const paidHandler = code.slice(code.indexOf("const handler = async (request: NextRequest)"), code.indexOf("const inputSchema ="));
const maxDuration = Number(code.match(/export const maxDuration = (\d+)/)?.[1]) * 1000;

describe("x402 handler deadline", () => {
  it("sits below maxDuration and below the credit deadline, leaving time to settle", () => {
    expect(X402_HANDLER_DEADLINE_MS).toBeLessThan(CREDIT_HANDLER_DEADLINE_MS);
    expect(maxDuration - X402_HANDLER_DEADLINE_MS).toBeGreaterThanOrEqual(10_000);
  });

  it("the paid handler runs under it and answers a timeout with an unsettled 504", () => {
    expect(paidHandler).toMatch(/runCreditHandler\([\s\S]*X402_HANDLER_DEADLINE_MS/);
    const branch = paidHandler.slice(paidHandler.indexOf("if (run.timedOut)"), paidHandler.indexOf("handlerErrorResponse(run.error"));
    expect(branch).toMatch(/status: 504/);
    expect(branch).toMatch(/charged: false/);
  });

  it("a handler that never finishes ends at the deadline", async () => {
    const out = await runCreditHandler(() => new Promise(() => {}), async () => {}, 20);
    expect(out).toMatchObject({ ok: false, timedOut: true });
  });
});
