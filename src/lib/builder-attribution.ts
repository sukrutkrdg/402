/**
 * ERC-8021 attribution on the swap transactions we hand out.
 *
 * Base attributes onchain activity to the app that brought it by a Builder Code
 * appended to the calldata ("Builders on Base", 22 Dec 2026: people, balances
 * and flow are credited to apps, shown on dashboard.base.org). Our code was only
 * on x402 payments, so every swap routed through /swap and safe-swap counted for
 * nobody.
 *
 * Schema 0: codes (ASCII, comma-joined) ∥ codesLength (1 byte) ∥ schemaId 0x00 ∥
 * the 16-byte ERC-8021 marker. Contracts read their arguments by offset, so the
 * trailing bytes change nothing: verified 2026-12-23 with eth_call on the LCX
 * Liberty DEX router (Base) and 0x AllowanceHolder (same address on every
 * chain), identical results with and without the suffix.
 */
import { getConfig } from "@/lib/config";

const MARKER = "80218021802180218021802180218021";

/** The suffix for one Builder Code, without 0x. */
export function builderSuffix(code: string): string {
  const hex = Buffer.from(code, "ascii").toString("hex");
  const len = hex.length / 2;
  if (len < 1 || len > 255) throw new Error("builder code length out of range");
  return hex + len.toString(16).padStart(2, "0") + "00" + MARKER;
}

function ourSuffix(): string | null {
  try {
    const code = getConfig().appBuilderCode;
    return code ? builderSuffix(code) : null;
  } catch {
    return null;
  }
}

/** Calldata with our Builder Code appended once. Idempotent; never touches empty data. */
export function withBuilderCode(data: string): string {
  const s = ourSuffix();
  if (!s || !/^0x[0-9a-fA-F]*$/.test(data) || data.length <= 2) return data;
  return data.toLowerCase().endsWith(s) ? data : data + s;
}

/** Calldata with our Builder Code removed, so the guards decode exactly what the router built. */
export function stripBuilderCode(data: string): string {
  const s = ourSuffix();
  if (!s || typeof data !== "string") return data;
  return data.toLowerCase().endsWith(s) ? data.slice(0, data.length - s.length) : data;
}
