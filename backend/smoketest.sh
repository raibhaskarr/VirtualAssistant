#!/usr/bin/env bash
#
# End-to-end smoke test for Sprint 4's exit criterion:
#   - capture an entry via POST /entries
#   - search for it via GET /search
#   - verify provenance is returned
#
# Prereqs: docker-compose up (from repo root) has started Postgres+pgvector; migrations run.
# Not run under `npm test` — this hits a real server + DB.
#
# Usage:
#   BASE=http://localhost:3030 ./smoketest.sh
#
set -euo pipefail
BASE="${BASE:-http://localhost:3030}"

echo "--- 1. Health check ---"
curl -sf "$BASE/api/health" | tee /tmp/va-health.json
echo

echo "--- 2. Capture entry ---"
CAPTURE=$(curl -sf -X POST "$BASE/api/entries" \
  -H 'content-type: application/json' \
  -d '{
    "text": "Decision: AIPlatformNode owns execution only. Prompts, schemas, and business validation stay in each product forever. See ADR 0001.",
    "title": "Platform ownership boundary",
    "source": "API",
    "tags": ["adr", "aiplatform"]
  }')
echo "$CAPTURE" | tee /tmp/va-capture.json
ENTRY_ID=$(echo "$CAPTURE" | node -e "let s=''; process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).entry.id))")
echo "entry id: $ENTRY_ID"
echo

echo "--- 3. Get entry by id ---"
curl -sf "$BASE/api/entries/$ENTRY_ID" | tee /tmp/va-get.json
echo

echo "--- 4. Search ---"
SEARCH=$(curl -sf "$BASE/api/search?q=what%20owns%20prompts%20in%20the%20platform%3F&topK=3")
echo "$SEARCH" | tee /tmp/va-search.json
echo

echo "--- 5. Verify provenance ---"
echo "$SEARCH" | node -e "
let s=''; process.stdin.on('data',d=>s+=d).on('end',()=>{
  const r = JSON.parse(s);
  if (!r.hits || r.hits.length === 0) { console.error('no hits'); process.exit(1); }
  const top = r.hits[0];
  if (!top.entry || !top.entry.id) { console.error('hit missing entry'); process.exit(1); }
  if (!top.chunk || typeof top.chunk.text !== 'string') { console.error('hit missing chunk'); process.exit(1); }
  if (typeof top.score !== 'number') { console.error('hit missing score'); process.exit(1); }
  console.log('✓ top hit shape OK: entryId=' + top.entry.id + ', score=' + top.score);
});
"
echo
echo "✓ smoke test passed"
