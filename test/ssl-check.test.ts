import { describe, expect, it, vi } from "vitest";

/** ssl-check used to answer authorized: true, and go, for every certificate that had time left. */

const peer = vi.hoisted(() => ({ authorized: true, authorizationError: undefined as string | undefined, days: 90 }));

vi.mock("node:tls", () => ({
  default: {
    connect: (_options: unknown, connected: () => void) => {
      queueMicrotask(connected);
      return {
        ...peer,
        getPeerCertificate: () => ({
          subject: { CN: "b.co" },
          issuer: { CN: "b.co" },
          valid_from: new Date(Date.now() - 400 * 86_400_000).toUTCString(),
          valid_to: new Date(Date.now() + peer.days * 86_400_000).toUTCString(),
        }),
        end: () => {},
        on: () => {},
        setTimeout: () => {},
      };
    },
  },
}));

describe("ssl-check", () => {
  it.each([
    ["go", 90, null],
    ["hold", 10, null],
    ["hold", 90, "DEPTH_ZERO_SELF_SIGNED_CERT"],
    ["stop", -5, "CERT_HAS_EXPIRED"],
  ])("answers %s with %i days left and TLS error %s", async (decision, days, error) => {
    const { sslCheck } = await import("@/lib/business-trust");
    Object.assign(peer, { days, authorized: error === null, authorizationError: error ?? undefined });
    expect(await sslCheck({ host: "b.co" })).toMatchObject({ decision, authorized: error === null, authorizationError: error });
  });
});
