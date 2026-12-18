# MCP Server — Virtual Assistant

The Virtual Assistant exposes an [MCP (Model Context Protocol)](https://modelcontextprotocol.io) server that lets any MCP-compatible AI client (Claude Desktop, Cursor, ChatGPT Actions, custom agents) interact with your team's memory, tickets, todos, and AI agent tasks through a uniform tool interface.

---

## Two Transport Modes

| Transport | File | Use when |
|-----------|------|----------|
| **HTTP (Streamable)** | `mcp.http.ts` | Remote clients — Claude Desktop over HTTP, ChatGPT Actions, CI/CD agents |
| **Stdio** | `mcp.ts` | Local subprocess — Claude Desktop stdio config, shell scripting |

Both expose the same tool catalog. The HTTP transport additionally exposes agent task tools.

---

## Authentication

### HTTP Transport

Every request must carry the server API key in one of two headers:

```
X-Api-Key: <MCP_API_KEY>
```
or
```
Authorization: Bearer <MCP_API_KEY>
```

If neither is present or the key doesn't match `MCP_API_KEY` in `.env`, the server returns `401`.

### User Identity

All tools run as a single server-side user configured via `MCP_USER_EMAIL` in `.env`. Every tool call is scoped to that user's data. There is no per-request user switching — to serve multiple users, run separate server instances.

### Required Environment Variables

| Variable | Description |
|----------|-------------|
| `MCP_API_KEY` | Shared secret for HTTP transport (min 32 chars) |
| `MCP_USER_EMAIL` | Email of the user all tools run as |
| `PUBLIC_URL` | Public base URL, used in OpenAPI spec generation |

---

## HTTP Endpoints

Base path: `/mcp`

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/mcp` | Start a new session or send to an existing one (use `mcp-session-id` header to resume) |
| `GET` | `/mcp` | Continue an existing session (SSE stream) |
| `DELETE` | `/mcp` | Close and clean up a session |
| `GET` | `/openapi.json` | OpenAPI 3.1.0 spec for ChatGPT Custom GPT Actions |

### Session Management

Sessions are stateful and stored in-memory:

- A new `POST` without `mcp-session-id` creates a session and returns `mcp-session-id` in the response header
- Subsequent requests must echo that header to reuse the session
- Sessions are lost on server restart — clients should handle reconnection
- Multi-process deployments need sticky routing (all requests for a session to the same process)

### Claude Desktop Configuration (HTTP)

```json
{
  "mcpServers": {
    "virtual-assistant": {
      "type": "http",
      "url": "https://va.tradesocio.com/mcp",
      "headers": {
        "X-Api-Key": "<MCP_API_KEY>"
      }
    }
  }
}
```

### Claude Desktop Configuration (Stdio)

```json
{
  "mcpServers": {
    "virtual-assistant": {
      "command": "node",
      "args": ["/path/to/virtualAssistant/backend/dist/modules/mcp/mcp.js"],
      "env": {
        "DATABASE_URL": "postgresql://...",
        "MCP_USER_EMAIL": "you@company.com"
      }
    }
  }
}
```

---

## Tool Catalog

### Memory Tools

#### `search_memory`
Semantic search over all captured entries (Teams messages, emails, GitHub activity, meetings, manual entries).

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `query` | string | yes | Natural-language search query (max 2000 chars) |
| `topK` | number | no | Max results to return (default: 10, max: 50) |
| `source` | enum | no | Filter by source: `TEAMS`, `EMAIL`, `GIT`, `MEETING`, `MANUAL`, `API` |
| `tag` | string | no | Filter by tag (max 64 chars) |

**Returns:** Ranked list of matching chunks with relevance score, entry metadata (id, title, source, tags, createdAt), and chunk text (truncated to 400 chars).

---

#### `get_entry`
Fetch the full text and metadata of a specific entry by its UUID.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `id` | string (UUID) | yes | Entry UUID |

**Returns:** Complete entry with full text, source, tags, createdAt, title.

---

#### `list_recent`
List the most recently captured entries, newest first.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `limit` | number | no | Max results (default: 20, max: 100) |

**Returns:** Array of entries with timestamp, id, title, source.

---

### Ticket Tools

#### `create_ticket`
Create a new engineering ticket.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `title` | string | yes | Issue title (max 200 chars) |
| `body` | string | no | Full description / acceptance criteria |
| `issueType` | enum | no | `BUG` \| `FEATURE` \| `ENHANCEMENT` \| `TASK` \| `CHORE` (default: `TASK`) |
| `priority` | enum | no | `LOW` \| `MEDIUM` \| `HIGH` \| `URGENT` (default: `MEDIUM`) |
| `labels` | string[] | no | e.g., `["orms", "investec"]` |
| `milestone` | string | no | Sprint or version label, e.g., `"Q1 2026"` |
| `assigneeEmails` | string[] | no | Email addresses to assign |
| `estimatePoints` | number | no | Story points estimate |

**Returns:** Ticket `number` (human-readable sequential ID), `title`, `id` (UUID for future operations).

---

#### `list_tickets`
List engineering tickets with optional filtering.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `status` | enum | no | `OPEN` \| `IN_PROGRESS` \| `IN_REVIEW` \| `CLOSED` (default: excludes CLOSED) |
| `issueType` | enum | no | `BUG` \| `FEATURE` \| `ENHANCEMENT` \| `TASK` \| `CHORE` |
| `assigneeEmail` | string | no | Filter by assignee email |
| `label` | string | no | Filter by label |
| `limit` | number | no | Max results (default: 50, max: 100) |

**Returns:** Array of tickets with `number`, `title`, `priority`, `status`, `id`.

---

#### `update_ticket`
Update a ticket's fields or add a comment.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `id` | string (UUID) | yes | Ticket UUID (from `create_ticket` or `list_tickets`) |
| `status` | enum | no | `OPEN` \| `IN_PROGRESS` \| `IN_REVIEW` \| `CLOSED` |
| `priority` | enum | no | `LOW` \| `MEDIUM` \| `HIGH` \| `URGENT` |
| `assigneeEmails` | string[] | no | Replace assignees |
| `labels` | string[] | no | Replace labels |
| `milestone` | string | no | Update milestone |
| `linkedPrUrl` | string (URL) | no | Link a GitHub PR URL |
| `linkedBranch` | string | no | Link a branch name |
| `estimatePoints` | number | no | Update story points |
| `comment` | string | no | Add a comment to the ticket |

**Note:** Returns "not found" if the ticket doesn't belong to the current MCP user.

---

### Todo Tools

#### `create_todo`
Add a personal to-do item.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `title` | string | yes | Task description (max 200 chars) |
| `notes` | string | no | Additional notes |
| `assigneeEmail` | string | no | Assign to someone (email or first name) |
| `dueDate` | string | no | ISO date, e.g., `"2026-12-31"` |

**Returns:** Todo `id`, `title`.

---

#### `list_todos`
List to-do items.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `done` | boolean | no | `true` = completed, `false` = pending (default: `false`) |
| `assigneeEmail` | string | no | Filter by assignee |
| `limit` | number | no | Max results (default: 100, max: 200) |

**Returns:** Array with `id`, `title`, done flag, assignee, due date.

---

#### `mark_todo_done`
Mark a to-do as complete.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `id` | string (UUID) | yes | Todo UUID |

---

#### `standup_brief`
Get a standup summary showing what each team member was assigned and their completion status. Run this at the start of every daily standup.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `date` | string | no | ISO date to review (default: yesterday) |

**Returns:** Items grouped by person with pending/completed status and checkmarks.

---

### Agent Task Tools (HTTP transport only)

These tools let an AI client create, monitor, and control the backend AI agent (Claude Code) that makes actual code changes in repositories.

#### `list_repos`
List local git repositories available for agent tasks.

**Returns:** Array of repos with `name`, local `path`, and `remoteUrl` (SSH URLs are converted to HTTPS).

> **Note:** Scans `$HOME` and `$HOME/tradesocio` for directories with `.git` folders. Accepts GitHub URLs for repos not yet cloned — the agent will clone them automatically.

---

#### `list_tasks`
List AI agent tasks, most recent first.

**Returns:** Each task with `number`, `title`, `status`, `repoPath`, and run history (phase, status, branch name, errors).

---

#### `get_task`
Get full details and run history for a specific agent task.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `taskId` | string (UUID) | yes | Task UUID |

**Returns:** Complete task including all runs with stdout/stderr excerpts.

---

#### `create_task`
Create and immediately start an AI agent task on a repository.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `title` | string | yes | Short task title |
| `description` | string | yes | Detailed description of work to do |
| `repoPath` | string | no | Local path (`/home/user/repo`) or GitHub URL (`https://github.com/org/repo`) |
| `agents` | enum[] | no | `claude-code` \| `codex` \| `gemini-cli` (default: `["claude-code"]`) |
| `phase` | enum | no | `plan` (read-only analysis) \| `implement` (make changes) \| `review` (code review). Default: `plan` |
| `ticketId` | string | no | Link to a ticket UUID |

**Phase behaviour:**
- `plan` — agent reads and analyses the codebase, produces a plan. No code changes. Requires explicit approval before implementation.
- `implement` — agent makes code changes, commits, and pushes a branch. Uses `bypassPermissions` mode.
- `review` — agent reads the diff and produces a review report.

**Returns:** Task `number`, `title`, `id`, initial `status`.

---

#### `approve_task`
Approve a plan-phase task to trigger implementation. The agent reads the plan it produced and starts implementing.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `taskId` | string (UUID) | yes | Task UUID (must be in `DONE` state with a succeeded plan run) |
| `comment` | string | no | Optional feedback or instruction to pass to the implement run |

---

#### `send_message`
Send a message or instruction to a running or completed agent task. If the agent is running, it is interrupted and resumed with your message appended.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `taskId` | string (UUID) | yes | Task UUID |
| `message` | string | yes | Message or instruction |

---

#### `stop_task`
Stop a currently running agent task.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `taskId` | string (UUID) | yes | Task UUID |

---

#### `commit_push`
Commit any uncommitted changes in the agent's working branch and push to GitHub.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `taskId` | string (UUID) | yes | Task UUID |

**Returns:** Branch name pushed.

---

#### `create_pr`
Create a GitHub Pull Request from the agent's branch.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `taskId` | string (UUID) | yes | Task UUID |
| `title` | string | yes | PR title |
| `body` | string | no | PR description |
| `baseBranch` | string | yes | Target branch (e.g., `"develop"` or `"main"`) |
| `reviewers` | string[] | no | GitHub usernames to request review |

**Returns:** `prUrl`, `branchName`. If the task is linked to a GitHub issue, the PR body automatically includes `Closes #<issue-number>`.

---

#### `mark_task_complete`
Mark a task as fully complete. This cleans up the local git worktree from disk.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `taskId` | string (UUID) | yes | Task UUID |

---

## Task Status Reference

| Status | Description |
|--------|-------------|
| `QUEUED` | Waiting in the per-user queue; no run started yet |
| `PENDING` | Transitioning — a run is about to start |
| `RUNNING` | Agent is actively executing |
| `PENDING_APPROVAL` | Plan run succeeded with a "proposal" verdict; waiting for user approval before implement |
| `DONE` | All runs completed successfully |
| `FAILED` | Run(s) failed; check individual run errors via `get_task` |

---

## Auto-Queue from GitHub Issues

When a GitHub webhook is configured, the server automatically creates agent tasks for new issues:

- **Issue opened with a body** → task queued automatically
- **Issue assigned to `GITHUB_ASSIGNEE_LOGIN`** (at creation or after) → task queued automatically
- **Comment `/approve [feedback]` on the issue** → triggers implement phase for the queued task

The queue runner processes one task per user at a time (20-second polling interval). After plan completion:
- `VERDICT: trivial` → implementation starts immediately
- `VERDICT: proposal` → task enters `PENDING_APPROVAL`; next queued task starts

---

## OpenAPI / ChatGPT Actions

`GET /openapi.json` returns an OpenAPI 3.1.0 spec covering the REST endpoints for agent tasks and tickets. Use this to configure a [ChatGPT Custom GPT Action](https://platform.openai.com/docs/actions/introduction) or any OpenAPI-aware client.

The spec does not cover the full MCP tool catalog — it documents only the REST API surface that mirrors a subset of MCP tools.

---

## Architecture Notes

- **Vector search:** `search_memory` uses a pgvector-backed embedding store (Voyage AI or OpenAI embeddings). The vector schema is auto-created on first startup in non-production environments.
- **Worktrees:** Each agent run gets an isolated git worktree under `$AGENT_WORKTREE_DIR` (default: `/tmp/va-worktrees`). Worktrees are preserved until `mark_task_complete` is called.
- **Repo cloning:** If `repoPath` is a GitHub URL, the agent clones it to `$AGENT_REPO_DIR/<repo-name>` (default: `~/tradesocio/<repo-name>`) on first use, then reuses and fetches on subsequent runs.
- **Sessions are in-memory:** Lost on server restart. Clients should detect disconnection and reconnect.
