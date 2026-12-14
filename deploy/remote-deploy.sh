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

# --- 4. Restart the user-systemd service. ---
log "restarting virtualassistant.service"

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

log "deploy done; virtualassistant.service is active"
