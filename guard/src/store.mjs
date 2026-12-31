/** What was spent, which wallets sellers were paid at, what waits for the owner, and what the owner approved. Plain files. */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DAY = 86_400;
const APPROVAL_SECONDS = 900;
const MAX_HELD = 100;
const ID = /^[0-9a-f]{16}$/;

const write = (file, value) => {
  writeFileSync(`${file}.tmp`, value, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
};

export const requestId = (request) => createHash("sha256").update(JSON.stringify([request.method, request.params])).digest("hex").slice(0, 16);

export function openStore(dir) {
  for (const d of ["", "held", "approved"]) mkdirSync(join(dir, d), { recursive: true, mode: 0o700 });
  const file = join(dir, "spent.json");
  // A damaged file throws here: starting again from zero would reset the limits.
  let rows = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  const sellersFile = join(dir, "sellers.json");
  const readSellers = () => (existsSync(sellersFile) ? JSON.parse(readFileSync(sellersFile, "utf8")) : []);
  readSellers();
  const path = (kind, id) => {
    if (!ID.test(id)) throw new Error("not a request id");
    return join(dir, kind, id);
  };
  const store = {
    spent(now) {
      const total = { payments: 0n, x402: 0n, swaps: 0n };
      for (const r of rows) if (r.at > now - DAY) total[r.bucket] += BigInt(r.usd);
      return total;
    },
    record(spend, now) {
      rows = [...rows.filter((r) => r.at > now - DAY), { at: now, bucket: spend.bucket, usd: String(spend.usd) }];
      write(file, JSON.stringify(rows));
    },
    /** Read again each time: guards for other networks may share this folder. */
    sellerWallets: (network, site) => readSellers().filter((r) => r.network === network && r.site === site).map((r) => r.wallet),
    rememberSeller(network, { site, wallet }) {
      if (!store.sellerWallets(network, site).includes(wallet)) write(sellersFile, JSON.stringify([...readSellers(), { network, site, wallet }], null, 2));
    },
    hold(request, reason, now) {
      const id = requestId(request);
      if (!existsSync(path("held", id)) && store.held().length >= MAX_HELD) throw new Error("too many requests already wait for the owner");
      write(path("held", id), JSON.stringify({ id, at: now, reason, request }, null, 2));
      return id;
    },
    held: () => readdirSync(join(dir, "held")).filter((id) => ID.test(id)).map((id) => JSON.parse(readFileSync(path("held", id), "utf8"))),
    approve(id, now) {
      if (!existsSync(path("held", id))) throw new Error(`nothing is waiting under ${id}`);
      write(path("approved", id), String(now));
    },
    deny(id) {
      for (const kind of ["held", "approved"]) rmSync(path(kind, id), { force: true });
    },
    isApproved(request, now) {
      const p = path("approved", requestId(request));
      return existsSync(p) && now - Number(readFileSync(p, "utf8")) < APPROVAL_SECONDS;
    },
    /** One approval signs one request. */
    use: (request) => store.deny(requestId(request)),
  };
  return store;
}
