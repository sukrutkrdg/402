#!/usr/bin/env bash
# Daily distribution scoreboard for x402 Bazaar.
# Are our plugins live? Is the hero healthy? Are we in the framework directories yet?
# Usage: bash scripts/check-distribution.sh   (gh optional, used for PR/repo checks)
set -u
PASS=0; FAIL=0
ok(){ printf "  \033[32m✅ %s\033[0m\n" "$1"; PASS=$((PASS+1)); }
bad(){ printf "  \033[31m❌ %s\033[0m\n" "$1"; FAIL=$((FAIL+1)); }
# target: an aspirational goal (framework we want to be in) — not a health failure.
won(){ printf "  \033[32m🏆 %s\033[0m\n" "$1"; }
todo(){ printf "  \033[33m🎯 %s\033[0m\n" "$1"; }
sec(){ printf "\n\033[1m== %s ==\033[0m\n" "$1"; }

TOKEN="0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed" # DEGEN, used as a live probe

sec "Framework plugins (the battleground)"
[ "$(npm view x402-bazaar-agentkit version 2>/dev/null)" != "" ] \
  && ok "npm x402-bazaar-agentkit@$(npm view x402-bazaar-agentkit version 2>/dev/null) (AgentKit)" \
  || bad "x402-bazaar-agentkit NOT on npm"
PYPI_V=$(curl -s https://pypi.org/pypi/langchain-x402bazaar/json | grep -o '"version":"[^"]*"' | head -1 | grep -o '[0-9][0-9.]*')
[ -n "$PYPI_V" ] \
  && ok "PyPI langchain-x402bazaar@$PYPI_V (LangChain)" \
  || bad "langchain-x402bazaar NOT on PyPI"
[ "$(npm view x402-bazaar-mcp version 2>/dev/null)" != "" ] \
  && ok "npm x402-bazaar-mcp (MCP server)" || bad "x402-bazaar-mcp NOT on npm"

sec "Are we in the framework DIRECTORIES yet? (targets, not failures)"
for repo in "coinbase/agentkit" "elizaos/eliza" "crewAIInc/crewAI-tools"; do
  n=$(gh search code --repo "$repo" "x402-bazaar" 2>/dev/null | grep -ci x402 || true)
  if [ "${n:-0}" -gt 0 ] 2>/dev/null; then won "IN $repo"; else todo "not in $repo yet — open a PR"; fi
done

sec "Hero endpoint (token-verdict)"
V=$(curl -s "https://402.com.tr/api/x402/token-verdict?address=$TOKEN&free=1" | grep -o '"verdict":"[^"]*"' | head -1)
[ -n "$V" ] && ok "free call -> ${V}" || bad "free call returned nothing"
A=$(curl -s "https://402.com.tr/api/x402/token-verdict?address=$TOKEN" | grep -o '"amount":"[0-9]*"' | head -1)
[ "$A" = '"amount":"30000"' ] && ok "402 challenge priced \$0.03 ($A)" || bad "402 price wrong: $A"
curl -s "https://402.com.tr/api/x402/token-verdict?address=$TOKEN" | grep -q 'bc_pa0gqlv1' \
  && ok "builder-code attribution in challenge" || bad "builder-code missing from challenge"
curl -s -o /dev/null -w '%{content_type}' "https://402.com.tr/brand/verdict?v=SAFE" | grep -q image/png \
  && ok "verdict share-card renders PNG" || bad "verdict card broken"

sec "Site + listings"
for p in "" app terms privacy agents; do
  c=$(curl -s -o /dev/null -w '%{http_code}' "https://402.com.tr/$p")
  [ "$c" = "200" ] && ok "/$p -> 200" || bad "/$p -> $c"
done
curl -s https://402.com.tr/ | grep -q "The agent calls token-verdict" \
  && ok "homepage features token-verdict" || bad "homepage no longer features token-verdict"
[ "$(curl -s -o /dev/null -w '%{http_code}' https://x402-list.com/services/402-com-tr-agent-apis)" = "200" ] \
  && ok "x402-list listing live" || bad "x402-list listing missing"

sec "Bankr x402 Cloud (token-verdict proxy)"
# Local only: the credit token lives outside the repo; the Bankr CLI reads ~/.bankr/config.json.
BK_DIR="${BANKR_X402_DIR:-$HOME/Desktop/402-proof/bankr-x402}"
BK_URL="https://x402.bankr.bot/0xa13ac0cedee89fd26b4b60f0371cae0ed48017bf/token-verdict?address=$TOKEN"
[ "$(curl -s -m 20 -o /dev/null -w '%{http_code}' "$BK_URL")" = "402" ] && ok "Bankr endpoint answers 402" || bad "Bankr endpoint not answering 402"
if [ -f "$BK_DIR/.secret/credit-token" ]; then
  BAL=$(curl -s -m 20 -H "x-credit-token: $(cat "$BK_DIR/.secret/credit-token")" https://402.com.tr/api/credits/balance | grep -o '"balanceUsd":[0-9.]*' | cut -d: -f2)
  if [ -z "$BAL" ]; then bad "Bankr proxy credit balance unreadable"
  elif awk "BEGIN{exit !($BAL < 0.30)}"; then bad "Bankr proxy credits LOW: \$$BAL (buy a new pack, then bankr x402 env set X402B_CREDIT_TOKEN=...)"
  else ok "Bankr proxy credits \$$BAL"; fi
else todo "Bankr credit token file not found ($BK_DIR/.secret/credit-token)"; fi
if command -v bankr >/dev/null 2>&1; then
  SALES=$(bankr x402 list 2>/dev/null | grep -o 'token-verdict.*in sales' | head -1)
  [ -n "$SALES" ] && ok "Bankr sales: $SALES" || todo "Bankr sales unreadable (bankr login?)"
  bankr x402 search "honeypot check" 2>/dev/null | grep -q '0xa13ac0cedee89fd26b4b60f0371cae0ed48017bf' \
    && won "Bankr marketplace lists our token-verdict" || todo "Bankr marketplace: not discoverable yet"
fi

sec "Discovery (where agents find us)"
# CDP Bazaar search: are we in the top 6 for what buyers type? (best: token-verdict itself)
for q in "token safety" "honeypot check" "rug check" "is this token safe"; do
  enc=$(printf '%s' "$q" | sed 's/ /%20/g')
  res=$(curl -s -m 20 "https://api.cdp.coinbase.com/platform/v2/x402/discovery/search?query=$enc&limit=6")
  ours=$(printf '%s' "$res" | grep -o '402.com.tr/api/x402/[a-z0-9-]*' | sed 's#.*/##' | sort -u | tr '\n' ' ')
  if printf '%s' "$ours" | grep -qw token-verdict; then won "Bazaar '$q': token-verdict in top 6";
  elif [ -n "$ours" ]; then ok "Bazaar '$q': ours in top 6 ($ours) - goal: token-verdict";
  else todo "Bazaar '$q': none of ours in top 6"; fi
done
# vet402: WARN until they pay-test us (free re-measure asked 25 Dec)
V4=$(curl -s -m 20 'https://vet402.com/api/v1/check?url=https://402.com.tr/api/x402/token-verdict' | grep -o '"recommendation":"[A-Z]*"' | head -1)
case "$V4" in *ALLOW*) won "vet402 $V4";; "") todo "vet402 check unreadable";; *) todo "vet402 $V4 (goal ALLOW)";; esac
# Public verdict track record (cron 04:30 UTC)
curl -s -m 20 https://402.com.tr/accuracy | grep -q 'Recording started' \
  && todo "/accuracy: no measured tokens yet" || ok "/accuracy shows measured tokens"
# Official MCP Registry + agent cards
MV=$(curl -s -m 20 'https://registry.modelcontextprotocol.io/v0/servers?search=tr.com.402' | grep -o '"version":"[^"]*"' | head -1)
[ -n "$MV" ] && ok "MCP Registry tr.com.402/x402-bazaar $MV" || bad "MCP Registry entry missing"
for w in agent-card.json agent-registration.json; do
  [ "$(curl -s -o /dev/null -w '%{http_code}' "https://402.com.tr/.well-known/$w")" = "200" ] && ok "/.well-known/$w" || bad "/.well-known/$w missing"
done

printf "\n\033[1mHEALTH: %d ✅  /  %d ❌\033[0m   (🎯 items above = growth targets, open a PR)\n" "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ] && echo "Health all green. Advance one 🎯 target today (see memory: 402-growth-dashboard)." || echo "Fix the ❌ above first — something that was live went down."
