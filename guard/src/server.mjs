/** The JSON-RPC address the agent uses instead of a wallet. Listens on this machine only. */
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

const MAX_BODY = 1_000_000;
const SIGNING = new Set(["eth_sendTransaction", "eth_signTypedData_v4", "personal_sign", "eth_sign", "eth_signTransaction", "eth_sendRawTransaction", "wallet_sendCalls"]);
const READS = new Set(["eth_blockNumber", "eth_call", "eth_estimateGas", "eth_feeHistory", "eth_gasPrice", "eth_getBalance", "eth_getBlockByNumber", "eth_getCode", "eth_getLogs", "eth_getTransactionByHash", "eth_getTransactionCount", "eth_getTransactionReceipt", "eth_maxPriorityFeePerGas"]);
const digest = (s) => createHash("sha256").update(s).digest();

export function startServer({ guard, token, rpcUrl, port = 8402, log = () => {} }) {
  if (!token || token.length < 16) throw new Error("the access token must have at least 16 characters");

  async function answer(body) {
    const id = body?.id ?? null;
    const error = (code, message, data) => ({ jsonrpc: "2.0", id, error: { code, message, ...(data ? { data } : {}) } });
    const ok = (result) => ({ jsonrpc: "2.0", id, result });
    if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.method !== "string") return error(-32600, "send one JSON-RPC request");
    const { method, params = [] } = body;
    if (method === "eth_accounts" || method === "eth_requestAccounts") return ok([guard.address]);
    if (method === "eth_chainId") return ok(`0x${guard.chainId.toString(16)}`);
    if (SIGNING.has(method)) {
      const r = await guard.request({ method, params });
      log(`${r.action.toUpperCase()} ${method}: ${r.reason}${r.approvalId ? ` [${r.approvalId}]` : ""}`);
      if (r.action === "allow") return ok(r.result);
      if (r.action === "hold") return error(-32001, `held for the owner: ${r.reason}`, { approvalId: r.approvalId, reason: r.reason });
      return error(-32000, `refused: ${r.reason}`, { reason: r.reason });
    }
    if (!READS.has(method) || !rpcUrl) return error(-32601, `${method} is not available`);
    const res = await fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }), signal: AbortSignal.timeout(20_000) });
    return res.json();
  }

  const server = createServer((req, res) => {
    const send = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    // The token also keeps web pages open on this machine from talking to the guard.
    const given = String(req.headers.authorization ?? "").replace(/^Bearer /, "");
    if (!timingSafeEqual(digest(given), digest(token))) return send(401, { error: "missing or wrong access token" });
    if (req.method !== "POST") return send(405, { error: "use POST" });
    const chunks = [];
    let size = 0;
    req.on("data", (c) => { size += c.length; if (size > MAX_BODY) req.destroy(); else chunks.push(c); });
    req.on("end", async () => {
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return send(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "not JSON" } }); }
      try { send(200, await answer(body)); } catch { send(200, { jsonrpc: "2.0", id: body?.id ?? null, error: { code: -32603, message: "the guard could not finish this request" } }); }
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}
