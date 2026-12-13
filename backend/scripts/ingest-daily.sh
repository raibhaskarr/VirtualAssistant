#!/bin/bash
# Ingest: runs every 30 min via cron.
# Teams uses a 70-min lookback (slight overlap across 30-min runs) with Graph
# API filtering so it only fetches recently active chats — fast.
# Email and git use a 2-day lookback with dedup to handle late delivery.
#
# Cron:
#   */30 * * * * /home/tsadmin/tradesocio/virtualAssistant/backend/scripts/ingest-daily.sh >> ~/va-ingest.log 2>&1

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$(dirname "$SCRIPT_DIR")"
ENV_FILE="$(dirname "$BACKEND_DIR")/.env"
NODE="node --env-file=$ENV_FILE --import tsx"
SINCE=$(date -d '2 days ago' +%Y-%m-%d 2>/dev/null || date -v-2d +%Y-%m-%d)  # Linux / macOS
# 70 min ago in ISO format for Teams (covers current 30-min window + prior with overlap)
SINCE_TEAMS=$(date -u -d '70 minutes ago' +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -v-70M +%Y-%m-%dT%H:%M:%SZ)

echo "========================================"
echo "VA Ingest — $(date -u '+%Y-%m-%d %H:%M UTC')"
echo "Since (email/git): $SINCE | Teams: last 70 min"
echo "========================================"

cd "$BACKEND_DIR"

echo ""
echo "── Email ──"
$NODE scripts/ingest-email.ts --since "$SINCE" && echo "Email done." || echo "Email failed."

echo ""
echo "── Teams group chats ──"
$NODE scripts/ingest-teams.ts --since "$SINCE_TEAMS" --skip-channels && echo "Teams done." || echo "Teams failed."

echo ""
echo "── Git commits + PRs ──"
$NODE scripts/ingest-git-history.ts --org TradesocioSG --org raibhaskarr --since "$SINCE" && echo "Git done." || echo "Git failed."

echo ""
echo "── Signal processing ──"
$NODE scripts/process-signals.ts --since "$SINCE" && echo "Signals done." || echo "Signals failed."

echo ""
echo "── Standup parsing ──"
$NODE scripts/parse-standup.ts --since "$SINCE" && echo "Standup done." || echo "Standup failed."

echo ""
echo "========================================"
echo "Done — $(date -u '+%Y-%m-%d %H:%M UTC')"
echo "========================================"
