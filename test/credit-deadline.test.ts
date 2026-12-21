import { describe, it, expect, vi, afterEach } from "vitest";
import { runCreditHandler, CREDIT_HANDLER_DEADLINE_MS, CreditDeadlineError } from "@/lib/credit-deadline";

/**
 * A credit call is debited before its handler runs. A handler that runs past
 * the function's maxDuration is killed by the platform, so the refund after a
 * throw never happens. The deadline makes it throw in time.
 */
afterEach(() => vi.useRealTimers());

describe("runCreditHandler", () => {
  it("sits below the route's maxDuration", async () => {
    const { readFileSync } = await import("node:fs");
    const route = readFileSync("src/app/api/x402/[service]/route.ts", "utf8");
    const max = Number(route.match(/export const maxDuration = (\d+)/)?.[1]);
    expect(max).toBeGreaterThan(0);
    expect(CREDIT_HANDLER_DEADLINE_MS).toBeLessThan(max * 1000);
    expect(route).toMatch(/runCreditHandler\(/);
  });

  it("refunds a handler that never finishes, and ignores it when it finally does", async () => {
    vi.useFakeTimers();
    const refund = vi.fn(async () => {});
    let finishLate: (v: string) => void = () => {};
    const slow = () => new Promise<string>((resolve) => (finishLate = resolve));

    const pending = runCreditHandler(slow, refund);
    await vi.advanceTimersByTimeAsync(CREDIT_HANDLER_DEADLINE_MS - 1);
    expect(refund).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    const outcome = await pending;

    expect(outcome.ok).toBe(false);
    expect(outcome.ok === false && outcome.timedOut).toBe(true);
    expect(outcome.ok === false && outcome.error).toBeInstanceOf(CreditDeadlineError);
    expect(refund).toHaveBeenCalledTimes(1);

    // The late result changes nothing: no second refund, no second outcome.
    finishLate("late");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(refund).toHaveBeenCalledTimes(1);
  });

  it("swallows a late rejection after the deadline", async () => {
    vi.useFakeTimers();
    const refund = vi.fn(async () => {});
    let failLate: (e: Error) => void = () => {};
    const pending = runCreditHandler(() => new Promise<never>((_, reject) => (failLate = reject)), refund, 1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect((await pending).ok).toBe(false);
    failLate(new Error("upstream died late"));
    await vi.advanceTimersByTimeAsync(0);
    expect(refund).toHaveBeenCalledTimes(1);
  });

  it("refunds a handler that throws, without calling it a timeout", async () => {
    const refund = vi.fn(async () => {});
    const outcome = await runCreditHandler(async () => {
      throw new Error("upstream unavailable");
    }, refund);
    expect(outcome).toMatchObject({ ok: false, timedOut: false });
    expect(refund).toHaveBeenCalledTimes(1);
  });

  it("does not refund a handler that finishes in time", async () => {
    const refund = vi.fn(async () => {});
    const outcome = await runCreditHandler(async () => ({ verdict: "ok" }), refund);
    expect(outcome).toEqual({ ok: true, data: { verdict: "ok" } });
    expect(refund).not.toHaveBeenCalled();
  });
});
