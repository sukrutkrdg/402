# Redis / Valkey migration

`src/lib/kv.ts` can use either:

- `REDIS_URL` (`redis://` or `rediss://`) through `ioredis`, or
- `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` through Upstash REST.

`REDIS_URL` takes precedence. Unset it to fall back to Upstash. `KV_ANALYTICS=off` works with both drivers. Upstash's per-instance command soft budget is not applied to a fixed-cost Redis.

## Before switching

1. Use a managed Valkey/Redis with TLS and a connection limit suitable for Vercel serverless functions, or run one on a VPS. A `rediss://` URL is recommended.
2. Decide whether old analytics are worth copying. Usage/health/live-feed keys can be dropped; credit balances, fleet state, alerts, watchlists, replay guards, and index keys are product state.
3. Put writes into maintenance mode or stop the app while copying money/quota state. Dual-writing to both stores is not implemented.
4. Export every key with its type and TTL. Preserve strings, hashes, sets, lists, and sorted sets. Do not use `KEYS *` against a production database; iterate with `SCAN`.
5. Restore into the new Redis, then verify:
   - every key count and TTL,
   - every credit balance and fleet child policy,
   - alert/watchlist membership,
   - a sample of rate-limit/replay keys that are safe to lose.
6. Set `REDIS_URL` in Vercel production and redeploy. Confirm `/api/health`, `/api/status`, `/api/leaderboard`, a 402 challenge, a credit balance read, and an alert read before reopening traffic.
7. Keep the old Upstash database read-only until the new store has served real traffic. Roll back by removing `REDIS_URL` and redeploying.

## Operational notes

- `ioredis` keeps a module-level connection per warm serverless instance. Set the provider's max-client limit accordingly and watch connection counts after deploys.
- `EVAL` batches are used for multi-command analytics writes. They are atomic but do not roll back earlier writes if a later command in the script errors.
- Fixed-cost Redis avoids per-command billing; it does not remove the need for backups, TTLs, or monitoring.
- If only analytics are moved, keep Upstash for money/quota keys and leave `KV_ANALYTICS=off`; the code does not yet support per-key routing between two stores.