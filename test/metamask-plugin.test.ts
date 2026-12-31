import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CHAINS, checkToken, EXIT, PINNED_KEY, serviceUrl } from "../metamask/src/check.js";
import { PINNED_KEY as GUARD_KEY } from "../guard/src/token-check.mjs";
import { getService } from "@/lib/services";

const TOKEN = "0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed";
const MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
const key = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
const now = 1_800_000_000_000;

type Answer = { data?: object; at?: number; url?: string; tamper?: boolean; status?: number; body?: object };
const seen: { url: string; headers: Record<string, string> }[] = [];
const site = (a: Answer = {}) => async (url: string, init: { headers: Record<string, string> }) => {
  seen.push({ url, headers: init.headers });
  const body = JSON.stringify(a.body ?? { data: { address: TOKEN, verdict: "SAFE", confidence: "high", headline: "Fine.", reasons: [], ...a.data } });
  const msg = ["402.com.tr/response-signature/v1", "GET", a.url ?? url, new Date(a.at ?? now).toISOString(), "n", `sha256:${crypto.createHash("sha256").update(body).digest("hex")}`].join("\n");
  return new Response(a.tamper ? body.replace("CAUTION", "SAFE") : body, { status: a.status ?? 200, headers: { "x-sig-msg": Buffer.from(msg).toString("base64"), "x-sig": crypto.sign(null, Buffer.from(msg), privateKey).toString("base64") } });
};
const check = (a: Answer = {}, o: object = {}, input = { chain: "8453", token: TOKEN }) => checkToken(input, { fetcher: site(a), key, now: () => now, ...o } as never);

describe("MetaMask Agent Wallet plugin", () => {
  it("gives the signed verdict, and asks for the free check", async () => {
    expect(await check({ data: { verdict: "CAUTION", recommendedMaxSizeUsd: 3043, reasons: ["a\nb\u202e"] } })).toMatchObject({ verdict: "CAUTION", maxSizeUsd: 3043, reasons: ["a b"] });
    expect(seen.at(-1)).toEqual({ url: `https://402.com.tr/api/x402/token-verdict?address=${TOKEN.toLowerCase()}`, headers: { "x-402-free": "1" } });
    await check({}, { creditToken: "ck_test" });
    expect(seen.at(-1)!.headers).toEqual({ "x-credit-token": "ck_test" });
    expect(await check({ data: { mint: MINT } }, {}, { chain: "solana", token: MINT })).toMatchObject({ verdict: "SAFE", chain: "solana" });
  });

  it.each<[string, Answer, string]>([
    ["a changed answer", { data: { verdict: "CAUTION" }, tamper: true }, "BAZAAR_SIGNATURE"],
    ["an old answer", { at: now - 600_000 }, "BAZAAR_SIGNATURE"],
    ["an answer signed for another token", { url: "https://402.com.tr/api/x402/token-verdict?address=0x1" }, "BAZAAR_SIGNATURE"],
    ["another token in the answer", { data: { address: MINT } }, "BAZAAR_NO_ANSWER"],
    ["an unknown verdict", { data: { verdict: "UNKNOWN" } }, "BAZAAR_NO_ANSWER"],
    ["a server error", { status: 503 }, "BAZAAR_NO_ANSWER"],
    ["a payment request", { status: 402 }, "BAZAAR_PAYMENT_NEEDED"],
    ["a preview without a verdict", { body: { preview: true, data: { verdictLocked: true } } }, "BAZAAR_PAYMENT_NEEDED"],
  ])("gives no verdict for %s", async (_name, answer, code) => {
    await expect(check(answer)).rejects.toMatchObject({ code });
  });

  it("does not take a signature by another key, or a dead connection, for an answer", async () => {
    await expect(check({}, { key: PINNED_KEY })).rejects.toMatchObject({ code: "BAZAAR_SIGNATURE" });
    await expect(check({}, { fetcher: async () => { throw new Error("down"); } })).rejects.toMatchObject({ code: "BAZAAR_UNREACHABLE" });
  });

  it("sends nothing when the chain or the address is wrong", () => {
    for (const [chain, token] of [["8453", "DEGEN"], ["8453", MINT], ["solana", TOKEN], ["7", TOKEN], ["toString", TOKEN], ["8453", `${TOKEN}&x=1`]]) expect(() => serviceUrl(chain, token)).toThrow();
  });

  it("covers every chain we sell a verdict for, with the key the guard trusts", () => {
    for (const prefix of Object.values(CHAINS)) expect(getService(`${prefix}token-verdict`), prefix).toBeTruthy();
    expect(Object.keys(CHAINS)).toHaveLength(15);
    expect(PINNED_KEY).toBe(GUARD_KEY);
    expect([EXIT.SAFE, EXIT.CAUTION && EXIT.AVOID && EXIT.NO_ANSWER ? 1 : 0]).toEqual([0, 1]);
  });

  it("asks the wallet for nothing, and ships the manifest that mm needs", () => {
    const read = (f: string) => JSON.parse(readFileSync(`metamask/${f}`, "utf8"));
    const pkg = read("package.json");
    expect([pkg.mm.capabilities, pkg.mm.commands[0].capabilities, pkg.mm.commands[0].dataAccess]).toEqual([[], [], []]);
    const manifest = read("oclif.manifest.json");
    expect(manifest.version).toBe(pkg.version);
    expect(Object.keys(manifest.commands)).toEqual(pkg.mm.commands.map((c: { id: string }) => c.id));
  });
});
