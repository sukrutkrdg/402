/**
 * Paying from Tempo over MPP, in words: the one source for every page and
 * machine-readable file that says how to pay us. The payment itself is in
 * `mpp-pay.ts`, which pages must not import (it pulls in the whole library).
 */

/** USDC.e on Tempo, 6 decimals. */
export const TEMPO_USDC = "0x20C000000000000000000000b9537d11c60E8b50";
export const TEMPO_NETWORK = "eip155:4217";

/** Sold elsewhere only: a credit pack mints a balance and is tied to the x402 settlement. */
const NOT_SOLD_HERE: ReadonlySet<string> = new Set(["buy-credits"]);
export const soldOverMpp = (serviceId: string) => !NOT_SOLD_HERE.has(serviceId);

/** The signing key for our challenges, or null while it is missing or too short (the route then answers 503). */
export function mppSecret(env: Record<string, string | undefined> = process.env): string | null {
  const key = env.MPP_SECRET_KEY?.trim();
  return key && Buffer.byteLength(key) >= 32 ? key : null;
}

/** Nothing may offer Tempo while the route cannot take the payment. */
export const mppOn = () => mppSecret() !== null;

const TERMS =
  "Same services and prices as /api/x402 (all but buy-credits). Needs USDC.e on Tempo and an MPP client such as mppx. The transfer is sent only after the service has answered: errors and refusals are not charged. Tempo's network fee, far below a cent, is on the payer.";

/** The whole paying client, for the pages that show code. */
export const tempoSnippet = (url: string) => `import { Mppx, tempo } from "mppx/client"; // npm i mppx viem
import { privateKeyToAccount } from "viem/accounts";

const account = privateKeyToAccount(process.env.AGENT_PRIVATE_KEY); // holds USDC.e on Tempo
Mppx.create({ methods: [tempo.charge({ account })] }); // fetch now pays by itself

const res = await fetch("${url}");
console.log(await res.json());`;

/** Entry for `networks` in /.well-known/x402. Null when off. */
export function tempoNetwork(site: string, payTo?: string) {
  if (!mppOn()) return null;
  return { chain: "Tempo", network: TEMPO_NETWORK, asset: TEMPO_USDC, ...(payTo ? { payTo } : {}), settlement: "mpp-charge", endpoint: `${site}/api/mpp/{service}` };
}

/** Block for /.well-known/x402 under payment.tempo, and for the partner kit. Null when off. */
export function tempoFunding(site: string) {
  return mppOn() ? { how: "MPP (Machine Payments Protocol) on Tempo", summary: TERMS, endpoint: `${site}/api/mpp/{service}` } : null;
}

/** One sentence for agent manifests. Empty when off. */
export function tempoHint(site: string): string {
  return mppOn() ? ` Money on Tempo? Call the same services over HTTP at ${site}/api/mpp/{service} and pay in USDC.e over MPP.` : "";
}

/** Plain-text block for /llms.txt. Empty when off. */
export function tempoFundingLines(site: string): string[] {
  if (!mppOn()) return [];
  return [
    "## Agents on Tempo (MPP)",
    `- Call ${site}/api/mpp/<service> with the same parameters as ${site}/api/x402/<service>. The 402 answer carries a \`WWW-Authenticate: Payment\` challenge (method tempo, intent charge, USDC.e ${TEMPO_USDC} on ${TEMPO_NETWORK}). Example: ${site}/api/mpp/web-search?query=tempo+stablecoin`,
    `- ${TERMS}`,
    "- In code: `npm i mppx viem`, then `Mppx.create({ methods: [tempo.charge({ account })] })` from `mppx/client` makes `fetch` pay by itself. A signature is valid for about 25 seconds: sign right before you send.",
    "- These routes take MPP payments only: no free call and no x-credit-token there. For those use /api/x402.",
    "",
  ];
}
