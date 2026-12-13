#!/bin/bash
# Vercel "Ignored Build Step": exit 0 skips the build, exit 1 builds.
# In the month to 2026-10-17, 108 of 295 production builds were for commits
# that touched no deployed code (tests, docs, markdown, the MCP/SDK packages),
# and build minutes were a fifth of the Vercel bill.

if git log -1 --pretty=%B | grep -qF "[skip ci]"; then
  echo "skip: [skip ci] commit"
  exit 0
fi

prev="${VERCEL_GIT_PREVIOUS_SHA:-}"
head="${VERCEL_GIT_COMMIT_SHA:-$(git rev-parse HEAD)}"

# A redeploy of the commit that is already live (dashboard "Redeploy", or a
# Deploy Hook) changes no files by definition: the only reason to do it is to
# pick up new environment variables. Skipping it silently kept rotated Upstash
# credentials out of production twice (2026-11 and 2026-12-13), so always build.
if [ -n "$prev" ] && [ "$prev" = "$head" ]; then
  echo "build: redeploy of the live commit (env change)"
  exit 1
fi

# Env changed since the live production build (e.g. rotated Upstash token)?
# Then build even if no file changed. The redeploy above only catches a redeploy
# of the live commit; this catches the common case where the latest commit was
# itself skipped (docs-only), so the redeployed commit differs from the live one.
if [ "${VERCEL_ENV:-}" = "production" ]; then
  live_fp=$(curl -fsS --max-time 5 "${LIVE_HEALTH_URL:-https://402.com.tr/api/health}" 2>/dev/null \
    | grep -o '"envFp":"[0-9a-f]*"' | cut -d'"' -f4)
  cur_fp=$(node scripts/env-fingerprint.mjs 2>/dev/null)
  if [ -z "$live_fp" ] || [ -z "$cur_fp" ] || [ "$live_fp" != "$cur_fp" ]; then
    echo "build: env fingerprint changed or unknown (live=${live_fp:-none} now=${cur_fp:-none})"
    exit 1
  fi
fi

# Escape hatch: set FORCE_BUILD=1 in the project env to disable skipping.
if [ "${FORCE_BUILD:-}" = "1" ]; then
  echo "build: FORCE_BUILD=1"
  exit 1
fi
# No previous deploy, or it is outside the shallow clone: build to be safe.
if [ -z "$prev" ] || ! git cat-file -e "$prev^{commit}" 2>/dev/null; then
  echo "build: previous deploy commit unavailable"
  exit 1
fi

if git diff --quiet "$prev" HEAD -- . \
  ':(exclude)test' ':(exclude)docs' ':(exclude).github' \
  ':(exclude)mcp' ':(exclude)sdk' ':(exclude)skill' \
  ':(exclude)examples' ':(exclude)integrations' ':(exclude)*.md'; then
  echo "skip: no deployed files changed since $prev"
  exit 0
fi

echo "build: deployed files changed"
exit 1
