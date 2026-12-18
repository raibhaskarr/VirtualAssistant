#!/usr/bin/env bash
#
# Runs on the dev Azure box as $DEPLOY_USER (expected: tsadmin). Invoked over SSH by
# .github/workflows/deploy.yml — never run this by hand except for debugging.
#
# Convention:
#   - $HOME/AIPlatformNode   — sibling repo the virtualAssistant file: deps resolve against
#   - $HOME/virtualAssistant — this product
#   - $HOME/virtualAssistant/.env — gitignored, set up once by hand; carries DATABASE_URL + keys
#
# Argument: the git SHA the workflow is at. We pin AIPlatformNode to its current `main` tip and
# virtualAssistant to this SHA. Both are hard resets to origin — no local work is expected on this
# box; anything there gets discarded. Fail loudly on anything unexpected.

set -euo pipefail

TARGET_SHA="${1:-}"
if [[ -z "$TARGET_SHA" ]]; then
  echo "usage: remote-deploy.sh <git-sha>" >&2
  exit 2
fi

AIP_DIR="$HOME/AIPlatformNode"
VA_DIR="$HOME/tradesocio/virtualAssistant"
AIP_REPO="https://github.com/raibhaskarr/AIPlatformNode.git"
VA_REPO="https://github.com/raibhaskarr/VirtualAssistant.git"

log() { printf '[%s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }

log "deploying virtualAssistant @ $TARGET_SHA"

# --- 0. Ensure gh CLI is installed (one-time; no-op if already present). ---
if ! command -v gh &>/dev/null; then
  log "installing gh CLI"
  curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
    | sudo dd of=/usr/share/keyrings/githubcli-archive-keyring.gpg 2>/dev/null
  sudo chmod go+r /usr/share/keyrings/githubcli-archive-keyring.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
    | sudo tee /etc/apt/sources.list.d/github-cli.list > /dev/null
  sudo apt-get update -q
  sudo apt-get install -y gh
  log "gh installed: $(gh --version | head -1)"
else
  log "gh already installed: $(gh --version | head -1)"
fi

# --- 1. AIPlatformNode sibling. Clone on first run; hard-reset to latest main otherwise. ---
if [[ ! -d "$AIP_DIR/.git" ]]; then
  log "cloning AIPlatformNode into $AIP_DIR"
  git clone "$AIP_REPO" "$AIP_DIR"
else
  log "updating AIPlatformNode"
  git -C "$AIP_DIR" fetch --prune origin
  git -C "$AIP_DIR" reset --hard origin/main
  git -C "$AIP_DIR" clean -fd
fi

log "building AIPlatformNode"
(
  cd "$AIP_DIR"
  npm ci --no-audit --no-fund
  npm run build
)

# --- 2. virtualAssistant. Hard-reset to the SHA the workflow is deploying. ---
if [[ ! -d "$VA_DIR/.git" ]]; then
  log "cloning virtualAssistant into $VA_DIR"
  mkdir -p "$(dirname "$VA_DIR")"
  git clone "$VA_REPO" "$VA_DIR"
fi

log "resetting virtualAssistant to $TARGET_SHA"
git -C "$VA_DIR" fetch --prune origin
git -C "$VA_DIR" reset --hard "$TARGET_SHA"
git -C "$VA_DIR" clean -fd -e '.env' -e 'pgdata/'

# --- 3. Install, generate, migrate, build. ---

# Install ALL deps (including devDependencies) BEFORE loading .env.
# Loading .env sets NODE_ENV=production which makes `npm ci` skip devDeps,
# causing `tsc` to be missing at build time.
log "installing deps"
(
  cd "$VA_DIR"
  npm ci --no-audit --no-fund
)

# Load .env AFTER npm ci so DATABASE_URL is available to Prisma CLI.
# (systemd loads it at runtime automatically; this script runs outside systemd.)
if [[ -f "$VA_DIR/.env" ]]; then
  set -a
  # shellcheck source=/dev/null
  . "$VA_DIR/.env"
  set +a
  log "loaded $VA_DIR/.env"
else
  log "WARNING: $VA_DIR/.env not found — prisma migrate may fail"
fi

log "prisma generate"
( cd "$VA_DIR/backend" && npx prisma generate )

log "prisma migrate deploy"
( cd "$VA_DIR/backend" && npx prisma migrate deploy )

log "build backend"
( cd "$VA_DIR/backend" && npm run build )

log "build frontend"
( cd "$VA_DIR/frontend" && npm run build )

# --- 3c. Fetch Anthropic API token via Azure Managed Identity + Key Vault. ---
# The token is valid for 1 hour; a systemd timer (installed in step 4) refreshes it every 50 min.
fetch_anthropic_token() {
  local AZURE_TENANT="acc2ef4a-3b56-4d7a-b1df-5fc2175719c3"
  local AZURE_CLIENT_ID="8dbe1e9d-e4ab-43e2-8f67-531def63971d"
  local KV_URL="https://kv-anthropic-va.vault.azure.net"
  local KV_SECRET_NAME="anthropic-app-client-secret"
  local ANTHROPIC_ORG_ID="e45983b4-f2f4-406e-8d73-8f46b1fc9e2f"
  local ANTHROPIC_WS_ID="wrkspc_0138dk6bZ1dpwxa3NgiXe1tm"
  local ANTHROPIC_RULE_ID="fdrl_01XXYZKmYkpX2jmT3hPiwv38"
  local ENV_FILE="$VA_DIR/.env"

  log "fetching MI token for Key Vault"
  local KV_MI_RESP KV_MI_TOKEN
  KV_MI_RESP=$(curl -s \
    "http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource=https://vault.azure.net" \
    -H "Metadata: true")
  KV_MI_TOKEN=$(echo "$KV_MI_RESP" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d['access_token'])" 2>/dev/null) \
    || { log "WARNING: could not get MI token — skipping Anthropic token fetch"; return 0; }

  log "reading client secret from Key Vault"
  local KV_RESP CLIENT_SECRET
  KV_RESP=$(curl -s "${KV_URL}/secrets/${KV_SECRET_NAME}?api-version=7.4" \
    -H "Authorization: Bearer ${KV_MI_TOKEN}")
  CLIENT_SECRET=$(echo "$KV_RESP" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d['value'])" 2>/dev/null) \
    || { log "WARNING: could not read Key Vault secret — skipping Anthropic token fetch"; return 0; }

  log "getting Azure client_credentials token"
  local AZ_RESP AZURE_TOKEN
  AZ_RESP=$(curl -s -X POST \
    "https://login.microsoftonline.com/${AZURE_TENANT}/oauth2/v2.0/token" \
    -d "grant_type=client_credentials" \
    -d "client_id=${AZURE_CLIENT_ID}" \
    -d "client_secret=${CLIENT_SECRET}" \
    -d "scope=api://${AZURE_CLIENT_ID}/.default")
  AZURE_TOKEN=$(echo "$AZ_RESP" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d['access_token'])" 2>/dev/null) \
    || { log "WARNING: could not get Azure token — skipping Anthropic token fetch"; return 0; }

  log "exchanging for Anthropic API token"
  local ANTH_RESP ANTHROPIC_TOKEN
  ANTH_RESP=$(curl -s -X POST "https://api.anthropic.com/v1/oauth/token" \
    -H "Content-Type: application/json" \
    -d "{\"grant_type\":\"urn:ietf:params:oauth:grant-type:jwt-bearer\",\"assertion\":\"${AZURE_TOKEN}\",\"federation_rule_id\":\"${ANTHROPIC_RULE_ID}\",\"organization_id\":\"${ANTHROPIC_ORG_ID}\",\"workspace_id\":\"${ANTHROPIC_WS_ID}\"}")
  ANTHROPIC_TOKEN=$(echo "$ANTH_RESP" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d['access_token'])" 2>/dev/null) \
    || { log "WARNING: Anthropic token exchange failed — skipping"; return 0; }

  # ~/.claude/.credentials.json is NOT touched — the claude CLI uses
  # CLAUDE_USE_SUBSCRIPTION=true with existing subscription credentials.
  # This MI token is only for direct Anthropic SDK calls in the backend.

  # Write to DB so the backend can read it dynamically without a restart.
  # The migration has already run at this point, so SystemSetting exists.
  local DB_URL EXPIRES_AT CREDENTIALS_JSON
  DB_URL=$(grep "^DATABASE_URL=" "${ENV_FILE}" 2>/dev/null | cut -d= -f2- | tr -d '"') || true
  if [[ -n "$DB_URL" ]]; then
    EXPIRES_AT=$(date -u -d '+55 minutes' '+%Y-%m-%dT%H:%M:%SZ')
    CREDENTIALS_JSON="{\"token\":\"${ANTHROPIC_TOKEN}\",\"expiresAt\":\"${EXPIRES_AT}\"}"
    log "writing token to DB (expires ${EXPIRES_AT})"
    psql "$DB_URL" -c "
      INSERT INTO \"SystemSetting\" (key, value, \"updatedAt\")
      VALUES ('anthropic_credentials', '${CREDENTIALS_JSON}', NOW())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, \"updatedAt\" = NOW();
    " || log "WARNING: could not write token to DB (psql failed)"
  fi

  log "writing ANTHROPIC_API_KEY to .env (cold-start fallback)"
  if grep -q "^ANTHROPIC_API_KEY=" "${ENV_FILE}" 2>/dev/null; then
    sed -i "s|^ANTHROPIC_API_KEY=.*|ANTHROPIC_API_KEY=${ANTHROPIC_TOKEN}|" "${ENV_FILE}"
  else
    echo "ANTHROPIC_API_KEY=${ANTHROPIC_TOKEN}" >> "${ENV_FILE}"
  fi
  export ANTHROPIC_API_KEY="$ANTHROPIC_TOKEN"
  log "Anthropic token written to DB and .env (valid ~55 min)"
}

fetch_anthropic_token

# --- 4. Restart the user-systemd service. ---
log "restarting virtualassistant.service"

# systemctl --user requires a D-Bus session; non-interactive shells (GitHub Actions runner) don't
# have one automatically. Set the well-known paths so systemd can find the user bus.
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
export DBUS_SESSION_BUS_ADDRESS="unix:path=${XDG_RUNTIME_DIR}/bus"

# Kill any manually-started (nohup) server holding port 3030 so systemd can bind.
if fuser 3030/tcp >/dev/null 2>&1; then
  log "killing process on port 3030 (manual nohup server)"
  fuser -k 3030/tcp || true
  sleep 1
fi

# Reload in case the unit file itself changed in this deploy.
systemctl --user daemon-reload
systemctl --user restart virtualassistant

sleep 2
if ! systemctl --user is-active --quiet virtualassistant; then
  log "service failed to come up — last 40 lines of log:"
  journalctl --user -u virtualassistant -n 40 --no-pager || true
  exit 3
fi

# Install/update the token-refresh timer (copies unit files from the repo into the user systemd dir).
SYSTEMD_USER_DIR="$HOME/.config/systemd/user"
mkdir -p "$SYSTEMD_USER_DIR"
cp "$VA_DIR/deploy/virtualassistant-token-refresh.service" "$SYSTEMD_USER_DIR/"
cp "$VA_DIR/deploy/virtualassistant-token-refresh.timer"   "$SYSTEMD_USER_DIR/"
chmod +x "$VA_DIR/deploy/refresh-anthropic-token.sh"
systemctl --user daemon-reload
systemctl --user enable --now virtualassistant-token-refresh.timer
log "token-refresh timer enabled (fires every 50 min)"

log "deploy done; virtualassistant.service is active"
