import { describe, expect, it, vi } from "vitest";

/** ssl-check used to answer authorized: true for every certificate, trusted or not. */

const peer = vi.hoisted(() => ({ authorized: true, authorizationError: undefined as string | undefined }));

vi.mock("node:tls", () => ({
  default: {
    connect: (_options: unknown, connected: () => void) => {
      queueMicrotask(connected);
      return {
        ...peer,
        getPeerCertificate: () => ({
          subject: { CN: "b.co" },
          issuer: { CN: "b.co" },
          valid_from: new Date(Date.now() - 86_400_000).toUTCString(),
          valid_to: new Date(Date.now() + 90 * 86_400_000).toUTCString(),
        }),
        end: () => {},
        on: () => {},
        setTimeout: () => {},
      };
    },
  },
}));

describe("ssl-check", () => {
  it("says a certificate is authorized only when the TLS check passed", async () => {
    const { sslCheck } = await import("@/lib/business-trust");
    expect(await sslCheck({ host: "b.co" })).toMatchObject({ authorized: true, authorizationError: null, decision: "go" });
    Object.assign(peer, { authorized: false, authorizationError: "DEPTH_ZERO_SELF_SIGNED_CERT" });
    expect(await sslCheck({ host: "b.co" })).toMatchObject({ authorized: false, authorizationError: "DEPTH_ZERO_SELF_SIGNED_CERT" });
  });
});
