#!/bin/bash
# Daily ingest: picks up new emails, Teams group chats, and git commits.
# Runs with a 2-day lookback so nothing slips if the job runs slightly late.
# Dedup logic in each script ensures no duplicates from the overlap.
#
# Cron (runs at 06:00 server time daily):
#   0 6 * * * /home/tsadmin/tradesocio/virtualAssistant/backend/scripts/ingest-daily.sh >> /var/log/va-ingest.log 2>&1

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$(dirname "$SCRIPT_DIR")"
ENV_FILE="$(dirname "$BACKEND_DIR")/.env"
NODE="node --env-file=$ENV_FILE --import tsx"
SINCE=$(date -d '2 days ago' +%Y-%m-%d 2>/dev/null || date -v-2d +%Y-%m-%d)  # Linux / macOS

echo "========================================"
echo "VA Daily Ingest — $(date -u '+%Y-%m-%d %H:%M UTC')"
echo "Since: $SINCE"
echo "========================================"

cd "$BACKEND_DIR"

echo ""
echo "── Email ──"
$NODE scripts/ingest-email.ts --since "$SINCE" && echo "Email done." || echo "Email failed."

echo ""
echo "── Teams group chats ──"
$NODE scripts/ingest-teams.ts --since "$SINCE" --skip-channels && echo "Teams done." || echo "Teams failed."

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
