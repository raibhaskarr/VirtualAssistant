# virtualAssistant

Phase B of the [AIPlatformNode](https://github.com/raibhaskarr/AIPlatformNode) plan: a thin
capture + search product that dog-foods the platform's embedding / chunking / vector-store / RAG
primitives (Sprints 1–2.5).

**What it is (Sprint 4):** an Express HTTP API + MCP server over Postgres + pgvector. You POST text
and it gets chunked, embedded, and stored. You GET `/search?q=...` and you get ranked chunks with
provenance back to the source entry. An MCP server exposes the same surface as `search_memory`,
`get_entry`, `list_recent` tools you can register in Claude Code on the same laptop.

**What it is not (yet):** no web UI (Sprint 5), no ingestors (Phase C), no auth (local-only in
Phase B, M365 OAuth before the Azure move).

## Repo layout

```
virtualAssistant/
├── backend/                    HTTP API + MCP server + Prisma
│   ├── prisma/schema.prisma    Entry + AuditLog (chunks live in AIPlatformNode-managed vector table)
│   ├── src/
│   │   ├── config/             env, logger, Prisma + pg.Pool
│   │   ├── modules/
│   │   │   ├── entries/        ai.service (platform facade), entries.service, entries.routes
│   │   │   ├── health/         GET /api/health
│   │   │   └── mcp/            stdio MCP server
│   │   ├── app.ts              Express app factory
│   │   └── server.ts           HTTP server bootstrap
│   └── smoketest.sh            curl-level E2E (capture → search → verify provenance)
├── docker-compose.dev.yml      Postgres 16 + pgvector
├── .env.example
└── README.md                   (this file)
```

Depends on a **sibling checkout** of AIPlatformNode at `../../AIPlatformNode` (relative to repo
root). Per AIPlatformNode's `docs/versioning-and-releases.md` guidance, packages are consumed via
`file:` paths — not published to npm yet. If AIPlatformNode lives elsewhere on your box, update the
`file:` paths in `backend/package.json`.

## First-time setup

```bash
# 0. Prereqs
# - Node 22.3+, Docker, a built AIPlatformNode sibling checkout
(cd ../../AIPlatformNode && npm install && npm run build)

# 1. Local DB
docker compose -f docker-compose.dev.yml up -d
# wait for healthcheck; then:

# 2. Env + deps + migrations
cp .env.example .env         # fill in ANTHROPIC/OPENAI/VOYAGE keys if you have them
npm install
npm run migrate

# 3. Dev server
npm run dev
# HTTP server on http://localhost:3030

# 4. (optional) E2E smoke test — in another terminal
./backend/smoketest.sh

# 5. (optional) MCP server for Claude Code integration
npm run mcp
# registration: see backend/src/modules/mcp/mcp.ts top-of-file comment
```

## HTTP API

- `GET  /api/health` — DB + embedding dimensions, uptime.
- `POST /api/entries` — body: `{ text, title?, source: WEB|MCP|API|CLI, tags?, metadata? }`. Returns
  the created Entry; chunking + embedding happens in-request (small latency cost, strong
  consistency).
- `GET  /api/entries/:id` — fetch by UUID.
- `GET  /api/entries?limit=20` — recent entries, newest first.
- `GET  /api/search?q=...&topK=10&source=&tag=` — semantic search. Returns
  `{ query, hits: [{ score, entry, chunk }] }`.

## Embedding provider selection

Decided at startup by `backend/src/modules/entries/ai.service.ts`:

1. If `VOYAGE_API_KEY` is set → `voyage-3` (1024d).
2. Else if `OPENAI_API_KEY` is set → `text-embedding-3-small` (1536d).
3. Else → `FakeEmbeddingProvider` (1536d, deterministic hash — dev only; semantic quality is
   near-random).

**Dimension strategy:** one embedding provider per deployment. Switching providers after capturing
data requires re-indexing (drop + recreate the `va_chunks` table, then rebuild via a backfill job
not shipped in Sprint 4).

## Ownership (per ADR 0001)

Every prompt, zod schema, and per-feature failure policy lives in `backend/src/modules/*` — the
platform never owns these. In Sprint 4 there are no LLM prompts because capture/search is a
structured path, not a generative one; Sprint 5+ features (like `summarize_entries`) will add
prompts into this product, not AIPlatformNode.

## Current status

- ✅ Sprint 4 — backend + facade + capture/search/get routes + MCP + smoketest
- ⏭ Sprint 5 — web UI (Vite + React + Tailwind), tag autocomplete, dog-food target: 50+ entries

See `../../AIPlatformNode/HANDOFF-virtualassistant-plan.md` for the full phased plan.
