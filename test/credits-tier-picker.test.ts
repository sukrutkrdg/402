import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const states: unknown[] = [];
  const payState: { picker: Array<{ uid: string; name: string }> | null } = { picker: null };
  return {
    states,
    payState,
    PICK_WALLET: Symbol("pick-wallet"),
    payMock: vi.fn(),
    index: 0,
  };
});

vi.mock("react", async (orig) => {
  const actual = await orig<typeof import("react")>();
  return {
    ...actual,
    useEffect: () => {},
    useState: (initial: unknown) => {
      const i = h.index++;
      if (!(i in h.states)) h.states[i] = typeof initial === "function" ? (initial as () => unknown)() : initial;
      const set = (value: unknown) => {
        h.states[i] = typeof value === "function" ? (value as (prev: unknown) => unknown)(h.states[i]) : value;
      };
      return [h.states[i], set] as const;
    },
  };
});
vi.mock("wagmi", () => ({
  useAccount: () => ({ address: "0x1111111111111111111111111111111111111111", isConnected: true }),
  useReadContract: () => ({ data: undefined }),
  useSignMessage: () => ({ signMessageAsync: vi.fn() }),
}));
vi.mock("@/lib/x402-wallet", () => ({
  PICK_WALLET: h.PICK_WALLET,
  useX402Pay: () => ({
    pay: h.payMock,
    picker: h.payState.picker,
    setPicker: (picker: typeof h.payState.picker) => {
      h.payState.picker = picker;
    },
    step: null,
  }),
}));
vi.mock("@/components/OnrampButton", () => ({ default: () => null }));

import CreditsClient from "@/app/credits/CreditsClient";

const tiers = [
  { tier: "0.25", usd: 0.25, credits: 25 },
  { tier: "100", usd: 100, credits: 14000 },
];

function text(node: unknown): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  if (typeof node === "object") {
    const el = node as { props?: { children?: unknown }; children?: unknown };
    return text(el.props?.children ?? el.children);
  }
  return "";
}

function buttons(node: unknown): Array<{ props: { onClick?: () => unknown; children?: unknown } }> {
  if (node === null || node === undefined || typeof node === "boolean") return [];
  if (Array.isArray(node)) return node.flatMap(buttons);
  if (typeof node !== "object") return [];
  const el = node as { type?: unknown; props?: { onClick?: () => unknown; children?: unknown } };
  const own =
    el.type === "button" && el.props
      ? [{ props: el.props as { onClick?: () => unknown; children?: unknown } }]
      : [];
  return [...own, ...buttons(el.props?.children)];
}

function render() {
  h.index = 0;
  return CreditsClient({ tiers });
}

beforeEach(() => {
  h.states.length = 0;
  h.payState.picker = null;
  h.payMock.mockReset();
  h.payMock.mockResolvedValue(h.PICK_WALLET);
});

describe("credit pack wallet picker", () => {
  it("resumes the selected tier instead of falling back to the first tier", async () => {
    let tree = render();
    const selected = buttons(tree).find((b) => text(b).includes("$100"));
    expect(selected).toBeTruthy();
    await selected!.props.onClick!();

    h.payState.picker = [{ uid: "wallet-1", name: "Test Wallet" }];
    tree = render();
    const wallet = buttons(tree).find((b) => text(b).includes("Test Wallet"));
    expect(wallet).toBeTruthy();
    await wallet!.props.onClick!();

    expect(h.payMock).toHaveBeenLastCalledWith(
      "/api/x402/buy-credits?tier=100",
      expect.objectContaining({ uid: "wallet-1" }),
      100, // the price on the button: the x402 client refuses more than $1 without it
    );
  });
});