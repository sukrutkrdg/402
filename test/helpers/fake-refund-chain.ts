/** A tiny chain for refund tests: it decodes the signed transfers it is sent, mines on demand, one tx per nonce. */
import { decodeFunctionData, erc20Abi, keccak256, parseTransaction, type Hex } from "viem";

type Tx = { hash: Hex; nonce: number; token: string; to: string; amount: bigint; maxFeePerGas: bigint };

export class FakeRefundChain {
  balance = 100_000_000n;
  mempool: Tx[] = [];
  mined: (Tx & { status: "success" | "reverted" })[] = [];
  baseNonce = 0;
  broadcasts: Hex[] = [];
  /** "ok" | "drop" (error, tx lost) | "lost-reply" (tx accepted, caller sees an error) */
  mode: "ok" | "drop" | "lost-reply" = "ok";
  autoMine = true;
  nextStatus: "success" | "reverted" = "success";
  receiptError = false;

  get nonce() {
    return this.baseNonce + this.mined.length;
  }
  get paid() {
    return this.mined.filter((t) => t.status === "success").map(({ token, to, amount }) => ({ token: token.toLowerCase(), to: to.toLowerCase(), amount }));
  }
  mine() {
    for (;;) {
      const i = this.mempool.findIndex((t) => t.nonce === this.nonce);
      if (i < 0) break;
      const [tx] = this.mempool.splice(i, 1);
      this.mined.push({ ...tx, status: this.nextStatus });
    }
    this.mempool = this.mempool.filter((t) => t.nonce >= this.nonce);
  }
  client() {
    return {
      readContract: async () => this.balance,
      estimateGas: async () => 60_000n,
      estimateFeesPerGas: async () => ({ maxFeePerGas: 1_000_000n, maxPriorityFeePerGas: 100_000n }),
      getTransactionCount: async ({ blockTag }: { blockTag: string }) =>
        blockTag === "pending" ? Math.max(this.nonce, ...this.mempool.map((t) => t.nonce + 1)) : this.nonce,
      getTransactionReceipt: async ({ hash }: { hash: Hex }) => {
        if (this.receiptError) throw new Error("rpc down");
        const t = this.mined.find((m) => m.hash === hash);
        if (!t) throw Object.assign(new Error("not found"), { name: "TransactionReceiptNotFoundError" });
        return { status: t.status };
      },
      sendRawTransaction: async ({ serializedTransaction: raw }: { serializedTransaction: Hex }) => {
        this.broadcasts.push(raw);
        if (this.mode === "drop") throw new Error("rpc timeout");
        const p = parseTransaction(raw);
        const { args } = decodeFunctionData({ abi: erc20Abi, data: p.data! });
        const tx: Tx = { hash: keccak256(raw), nonce: p.nonce ?? 0, token: p.to!, to: String(args![0]), amount: args![1] as bigint, maxFeePerGas: p.maxFeePerGas! };
        if (tx.nonce < this.nonce) throw new Error("nonce too low");
        const same = this.mempool.findIndex((t) => t.nonce === tx.nonce);
        if (same >= 0) {
          if (this.mempool[same].hash === tx.hash) throw new Error("already known");
          if (tx.maxFeePerGas <= this.mempool[same].maxFeePerGas) throw new Error("replacement underpriced");
          this.mempool.splice(same, 1);
        }
        this.mempool.push(tx);
        if (this.autoMine) this.mine();
        if (this.mode === "lost-reply") throw new Error("rpc timeout");
        return tx.hash;
      },
    };
  }
}
