import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { parsePendingPayment } from "@/lib/pending-payment";

describe("pending onchain payment", () => {
  const payment = {
    hash: `0x${"ab".repeat(32)}`,
    service: "token-risk",
    address: "0x1111111111111111111111111111111111111111",
    label: "Token Risk",
    price: "$0.03",
  };

  it("round-trips a valid stored payment", () => {
    expect(parsePendingPayment(JSON.stringify(payment))).toEqual(payment);
  });

  it("rejects malformed or incomplete stored payments", () => {
    expect(parsePendingPayment(null)).toBeNull();
    expect(parsePendingPayment("not json")).toBeNull();
    expect(parsePendingPayment(JSON.stringify({ ...payment, hash: "0x1234" }))).toBeNull();
    expect(parsePendingPayment(JSON.stringify({ ...payment, service: "" }))).toBeNull();
  });

  it("persists immediately after broadcast, before waiting for a receipt", () => {
    const src = readFileSync(new URL("../src/app/app/page.tsx", import.meta.url), "utf8");
    const send = src.indexOf("eth_sendTransaction");
    const persist = src.indexOf("localStorage.setItem(PENDING_PAYMENT_KEY");
    const wait = src.indexOf("waitForTransactionReceipt");
    expect(send).toBeGreaterThan(-1);
    expect(persist).toBeGreaterThan(send);
    expect(wait).toBeGreaterThan(persist);
    expect(src).toMatch(/localStorage\.removeItem\(PENDING_PAYMENT_KEY\)/);
    expect(src).toMatch(/lastPaid !== null/);
  });
});