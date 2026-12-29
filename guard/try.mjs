// A first look at the guard: `402-guard try`. Makes a throwaway wallet with no money and sends nothing.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeFunctionData, erc20Abi } from "viem";

const here = fileURLToPath(new URL(".", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "guard-try-"));
const token = randomBytes(16).toString("hex");
const SHOP = "0x3333000000000000000000000000000000004444";
const STRANGER = "0x9999000000000000000000000000000000008888";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const policy = { ...JSON.parse(readFileSync(join(here, "examples/base.json"), "utf8")), payees: [SHOP] };
writeFileSync(join(dir, "policy.json"), JSON.stringify(policy));
writeFileSync(join(dir, "key"), randomBytes(32).toString("hex"), { mode: 0o600 });

const guard = spawn(process.execPath, [join(here, "bin/402-guard.mjs"), "start", "--policy", join(dir, "policy.json"), "--port", "8499", "--dir", join(dir, "records"), "--dry-run"], {
  env: { ...process.env, GUARD_KEY_FILE: join(dir, "key"), GUARD_ACCESS_TOKEN: token, GUARD_RPC_URL: process.env.GUARD_RPC_URL ?? "https://mainnet.base.org" },
});
guard.stderr.on("data", (d) => console.error(String(d)));
try {
  await new Promise((ok, no) => {
    guard.stdout.on("data", (d) => String(d).includes("Guarding") && ok());
    guard.on("exit", () => no(new Error("the guard did not start")));
    setTimeout(() => no(new Error("the guard did not start in 30 seconds")), 30_000).unref();
  });
  const send = async (label, functionName, args, auth = token) => {
    const tx = { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName, args }) };
    const res = await fetch("http://127.0.0.1:8499", { method: "POST", headers: { authorization: `Bearer ${auth}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_sendTransaction", params: [tx] }) });
    const body = await res.json();
    console.log(`${label}\n   -> ${body.result ? "ALLOWED (dry run, not sent)" : body.error?.message ?? body.error}\n`);
  };
  await send("1. 10 USDC to a listed shop", "transfer", [SHOP, 10_000_000n]);
  await send("2. 80 USDC to the shop, over the $50 limit", "transfer", [SHOP, 80_000_000n]);
  await send("3. 1 USDC to a stranger", "transfer", [STRANGER, 1_000_000n]);
  await send("4. Unlimited approval for a stranger", "approve", [STRANGER, 2n ** 256n - 1n]);
  await send("5. 1 USDC with a wrong access token", "transfer", [SHOP, 1_000_000n], "wrong");
} finally {
  guard.kill();
  await new Promise((r) => setTimeout(r, 300));
  rmSync(dir, { recursive: true, force: true });
}
