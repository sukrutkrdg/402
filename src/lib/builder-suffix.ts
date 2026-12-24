/**
 * Our Base Builder Code as an ERC-8021 calldata suffix, safe to import in client components
 * (no server-only config). Base's guide: "add the suffix to every transaction your app sends",
 * approvals and revokes included. The server side (builder-attribution.ts) reads the same code
 * from config; this constant is the public value shown on dashboard.base.org.
 */
export const OUR_BUILDER_CODE = "bc_pa0gqlv1";

const MARKER = "80218021802180218021802180218021";

/** The ERC-8021 schema-0 suffix for one code, without 0x. Pure. */
export function erc8021Suffix(code: string): string {
  const bytes = new TextEncoder().encode(code);
  if (bytes.length < 1 || bytes.length > 255) throw new Error("builder code length out of range");
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return hex + bytes.length.toString(16).padStart(2, "0") + "00" + MARKER;
}

/** viem `dataSuffix` for writeContract / sendTransaction. */
export const OUR_DATA_SUFFIX = `0x${erc8021Suffix(OUR_BUILDER_CODE)}` as `0x${string}`;
