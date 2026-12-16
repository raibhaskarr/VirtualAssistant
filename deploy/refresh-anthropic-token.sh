#!/usr/bin/env bash
# Fetches a 1-hour Anthropic Bearer token via Azure Managed Identity + Key Vault,
# writes ANTHROPIC_API_KEY to .env for direct SDK calls in the backend, then
# restarts the service — UNLESS an agent run is currently RUNNING in the DB
# (restarting mid-run would kill the subprocess and leave the run stuck).
# Called by the systemd timer every 50 minutes.
set -euo pipefail

VA_DIR="$HOME/tradesocio/virtualAssistant"
ENV_FILE="$VA_DIR/.env"

AZURE_TENANT="acc2ef4a-3b56-4d7a-b1df-5fc2175719c3"
AZURE_CLIENT_ID="8dbe1e9d-e4ab-43e2-8f67-531def63971d"
KV_URL="https://kv-anthropic-va.vault.azure.net"
KV_SECRET_NAME="anthropic-app-client-secret"
ANTHROPIC_ORG_ID="e45983b4-f2f4-406e-8d73-8f46b1fc9e2f"
ANTHROPIC_WS_ID="wrkspc_0138dk6bZ1dpwxa3NgiXe1tm"
ANTHROPIC_RULE_ID="fdrl_01XXYZKmYkpX2jmT3hPiwv38"

log() { printf '[%s] anthropic-token-refresh: %s\n' "$(date -u +%H:%M:%S)" "$*"; }

log "fetching MI token for Key Vault"
KV_MI_RESP=$(curl -s \
  "http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource=https://vault.azure.net" \
  -H "Metadata: true")
KV_MI_TOKEN=$(echo "$KV_MI_RESP" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d['access_token'])" 2>/dev/null) \
  || { log "ERROR: failed to get MI token: $KV_MI_RESP"; exit 1; }

log "reading client secret from Key Vault"
KV_RESP=$(curl -s \
  "${KV_URL}/secrets/${KV_SECRET_NAME}?api-version=7.4" \
  -H "Authorization: Bearer ${KV_MI_TOKEN}")
CLIENT_SECRET=$(echo "$KV_RESP" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d['value'])" 2>/dev/null) \
  || { log "ERROR: failed to read KV secret: $KV_RESP"; exit 1; }

log "getting Azure client_credentials token (1 hour)"
AZ_RESP=$(curl -s -X POST \
  "https://login.microsoftonline.com/${AZURE_TENANT}/oauth2/v2.0/token" \
  -d "grant_type=client_credentials" \
  -d "client_id=${AZURE_CLIENT_ID}" \
  -d "client_secret=${CLIENT_SECRET}" \
  -d "scope=api://${AZURE_CLIENT_ID}/.default")
AZURE_TOKEN=$(echo "$AZ_RESP" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d['access_token'])" 2>/dev/null) \
  || { log "ERROR: failed to get Azure token: $AZ_RESP"; exit 1; }

log "exchanging for Anthropic Bearer token"
ANTH_RESP=$(curl -s -X POST "https://api.anthropic.com/v1/oauth/token" \
  -H "Content-Type: application/json" \
  -d "{
    \"grant_type\": \"urn:ietf:params:oauth:grant-type:jwt-bearer\",
    \"assertion\": \"${AZURE_TOKEN}\",
    \"federation_rule_id\": \"${ANTHROPIC_RULE_ID}\",
    \"organization_id\": \"${ANTHROPIC_ORG_ID}\",
    \"workspace_id\": \"${ANTHROPIC_WS_ID}\"
  }")
ANTHROPIC_TOKEN=$(echo "$ANTH_RESP" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d['access_token'])" 2>/dev/null) \
  || { log "ERROR: failed to get Anthropic token: $ANTH_RESP"; exit 1; }

# ── Write token to .env for the backend Anthropic SDK ────────────────────────
# NOTE: ~/.claude/.credentials.json is NOT touched here. The claude CLI uses
# CLAUDE_USE_SUBSCRIPTION=true with the existing subscription credentials
# (which have a long-lived refresh token). This MI token is only for direct
# Anthropic SDK calls in the backend (tickets AI, signal grouping, etc.).
log "writing ANTHROPIC_API_KEY to .env"
if grep -q "^ANTHROPIC_API_KEY=" "${ENV_FILE}" 2>/dev/null; then
  sed -i "s|^ANTHROPIC_API_KEY=.*|ANTHROPIC_API_KEY=${ANTHROPIC_TOKEN}|" "${ENV_FILE}"
else
  echo "ANTHROPIC_API_KEY=${ANTHROPIC_TOKEN}" >> "${ENV_FILE}"
fi

# Restart the service to pick up the new token — but wait for any running agent to finish first.
# Restarting mid-run kills the agent subprocess and leaves its DB record stuck as RUNNING.
# We wait up to 10 min (30s intervals). If still running after that, we restart anyway
# (the agent is likely already stuck from a prior killed restart).
if [[ -f "$ENV_FILE" ]]; then
  _DB_URL=$(grep "^DATABASE_URL=" "$ENV_FILE" | cut -d= -f2- | tr -d '"')
fi

check_running() {
  if [[ -n "${_DB_URL:-}" ]]; then
    psql "$_DB_URL" -t -c 'SELECT COUNT(*) FROM "AgentRun" WHERE status = '\''RUNNING'\'';' 2>/dev/null | tr -d ' \n'
  else
    echo "0"
  fi
}

WAIT_SECS=0
MAX_WAIT=600
while true; do
  RUNNING_COUNT=$(check_running) || RUNNING_COUNT=0
  [[ "$RUNNING_COUNT" -eq 0 ]] && break
  if [[ "$WAIT_SECS" -ge "$MAX_WAIT" ]]; then
    log "agent still RUNNING after ${MAX_WAIT}s — likely stuck from a prior restart; restarting anyway"
    break
  fi
  log "waiting for $RUNNING_COUNT active agent run(s) to finish (${WAIT_SECS}s elapsed)…"
  sleep 30
  WAIT_SECS=$((WAIT_SECS + 30))
done

log "restarting virtualassistant.service"
systemctl --user restart virtualassistant

log "done — token valid ~55 min, next refresh in 50 min"
