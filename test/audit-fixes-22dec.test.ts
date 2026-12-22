import { describe, expect, it } from "vitest";
import { findStockBySymbol } from "@/lib/tokenized-stocks";
import { cardSignatureOk, signedCardUrl } from "@/lib/verdict-card";

describe("stock symbol lookup never resolves to a neighbour", () => {
  it("a ticker that is not on the roster finds nothing (SGC is not Sweetgreen's SGc)", async () => {
    expect(await findStockBySymbol("SGC")).toBeNull();
  });
  it("ticker, exact on-chain symbol and Xc with a lowercase c all resolve", async () => {
    expect((await findStockBySymbol("SG"))?.ticker).toBe("SG");
    expect((await findStockBySymbol("SGc"))?.ticker).toBe("SG");
    expect((await findStockBySymbol("nvda"))?.ticker).toBe("NVDA");
    expect((await findStockBySymbol("NVDAc"))?.ticker).toBe("NVDA");
  });
});

describe("verdict cards are signed", () => {
  it("a card we issue verifies; any edit to what it shows does not", () => {
    process.env.CARD_SIGNING_SECRET = "test-secret";
    const url = new URL(signedCardUrl({ v: "AVOID", addr: "0x1111111111111111111111111111111111111111", conf: "high", reason: "honeypot" }));
    expect(cardSignatureOk(url.searchParams)).toBe(true);
    const forged = new URLSearchParams(url.searchParams);
    forged.set("v", "SAFE");
    expect(cardSignatureOk(forged)).toBe(false);
    const noSig = new URLSearchParams("v=SAFE&addr=0x1111111111111111111111111111111111111111&reason=audited");
    expect(cardSignatureOk(noSig)).toBe(false);
  });
});
