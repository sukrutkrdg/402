/**
 * Run a credit-paid handler under a deadline, refunding the debit if it fails.
 *
 * The credit rail debits before the handler runs and refunds only when the
 * handler throws. A handler that simply keeps going past the function's
 * maxDuration never throws: the platform kills the invocation after the debit
 * and the refund line never runs, so the caller paid for nothing. Racing the
 * handler against a deadline below maxDuration turns that into an ordinary
 * failure, so the refund runs while there is still time left to run it.
 *
 * A handler that finishes after the deadline is ignored: its result is dropped
 * and its rejection swallowed, so only one response is ever built.
 */

/** Below the route's maxDuration (60s), leaving room for the refund and the response. */
export const CREDIT_HANDLER_DEADLINE_MS = 50_000;

/**
 * The x402 rail settles AFTER the handler, on the response, so a handler that
 * hangs to maxDuration is killed before settlement: the buyer is not charged but
 * gets a bare platform 504. Its deadline is shorter than the credit one so the
 * facilitator settlement of an answer that lands just in time still fits.
 */
export const X402_HANDLER_DEADLINE_MS = 45_000;

export class CreditDeadlineError extends Error {
  constructor(public readonly ms: number) {
    super(`Handler did not finish within ${Math.round(ms / 1000)}s`);
    this.name = "CreditDeadlineError";
  }
}

export type CreditRunOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; timedOut: boolean; error: unknown };

export async function runCreditHandler<T>(
  run: () => Promise<T>,
  refund: () => Promise<unknown>,
  ms: number = CREDIT_HANDLER_DEADLINE_MS,
): Promise<CreditRunOutcome<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new CreditDeadlineError(ms)), ms);
  });
  let work: Promise<T>;
  try {
    work = Promise.resolve(run());
  } catch (err) {
    work = Promise.reject(err);
  }
  // A late rejection after the deadline won must not surface as unhandled.
  work.catch(() => {});
  try {
    const data = await Promise.race([work, deadline]);
    return { ok: true, data };
  } catch (error) {
    await refund();
    return { ok: false, timedOut: error instanceof CreditDeadlineError, error };
  } finally {
    clearTimeout(timer);
  }
}
