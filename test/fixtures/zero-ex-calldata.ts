/**
 * 0x v2 allowance-holder calldata, built the way the 0x Swap API encodes it:
 * AllowanceHolder.exec(operator = Settler, token, amount, target = Settler, data) whose `data`
 * is Settler.execute((recipient, buyToken, minAmountOut), actions, zid).
 */
import { encodeFunctionData, type Hex } from "viem";
import { ALLOWANCE_HOLDER_ABI, SETTLER_ABI } from "@/lib/safe-swap";

/** A stand-in Settler address (0x rotates the real one; the guard does not pin it). */
export const SETTLER: Hex = "0x5555555555555555555555555555555555555555";

export function settlerExecute(o: { buyToken: string; recipient: string; minOut: bigint }): Hex {
  return encodeFunctionData({
    abi: SETTLER_ABI,
    functionName: "execute",
    // One opaque action and a zid, as 0x sends them; the guard reads only the slippage tuple.
    args: [{ recipient: o.recipient as Hex, buyToken: o.buyToken as Hex, minAmountOut: o.minOut }, ["0x38c9c147"], `0x${"00".repeat(31)}01`],
  });
}

export function zeroExCalldata(o: {
  sellToken: string;
  sellAmount: bigint;
  buyToken: string;
  recipient: string;
  minOut: bigint;
  operator?: string;
  target?: string;
  inner?: Hex;
}): Hex {
  const target = (o.target ?? SETTLER) as Hex;
  return encodeFunctionData({
    abi: ALLOWANCE_HOLDER_ABI,
    functionName: "exec",
    args: [(o.operator ?? target) as Hex, o.sellToken as Hex, o.sellAmount, target, o.inner ?? settlerExecute(o)],
  });
}
