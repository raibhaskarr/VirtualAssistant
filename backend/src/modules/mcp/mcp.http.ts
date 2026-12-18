import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { Router, type Request, type Response } from "express";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { EntrySource } from "@prisma/client";
import { env } from "../../config/env";
import { logger } from "../../config/logger";
import { getUserByEmail } from "../auth/auth.service";
import { ensureVectorSchema } from "../entries/ai.service";
import { getEntry, listRecent, search, type SearchHit } from "../entries/entries.service";
import { createTicket, listTickets, updateTicket, addComment, getTicket } from "../tickets/tickets.service";
import { createTodo, listTodos, markTodoDone, getTodosForStandup } from "../tickets/todos.service";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  createAgentTask,
  listAgentTasks,
  getAgentTask,
  approveAgentTask,
  stopAgentTask,
  sendAgentMessage,
  markTaskComplete,
  createPrForTask,
  commitAndPushTask,
} from "../agent/agent.service";

const execFileAsync = promisify(execFile);

// ── Tool definitions ──────────────────────────────────────────────────────────

const TOOLS = [
  // ── Memory
  {
    name: "search_memory",
    description: "Semantic search over your captured entries (Teams, email, git, meetings). Returns ranked chunks with provenance.",
    inputSchema: { type: "object", properties: { query: { type: "string" }, topK: { type: "number" }, source: { type: "string", enum: Object.values(EntrySource) }, tag: { type: "string" } }, required: ["query"] },
  },
  {
    name: "get_entry",
    description: "Fetch the full text and metadata of a specific entry by its UUID.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
  {
    name: "list_recent",
    description: "List your most recently captured entries, newest first.",
    inputSchema: { type: "object", properties: { limit: { type: "number" } } },
  },
  // ── Tickets
  {
    name: "create_ticket",
    description: "Create a new engineering ticket (bug, feature, task, chore).",
    inputSchema: { type: "object", properties: { title: { type: "string" }, body: { type: "string" }, issueType: { type: "string", enum: ["BUG", "FEATURE", "ENHANCEMENT", "TASK", "CHORE"] }, priority: { type: "string", enum: ["LOW", "MEDIUM", "HIGH", "URGENT"] }, labels: { type: "array", items: { type: "string" } }, milestone: { type: "string" }, assigneeEmails: { type: "array", items: { type: "string" } }, estimatePoints: { type: "number" } }, required: ["title"] },
  },
  {
    name: "list_tickets",
    description: "List engineering tickets. Filter by status, type, assignee, or label.",
    inputSchema: { type: "object", properties: { status: { type: "string", enum: ["OPEN", "IN_PROGRESS", "IN_REVIEW", "CLOSED"] }, issueType: { type: "string", enum: ["BUG", "FEATURE", "ENHANCEMENT", "TASK", "CHORE"] }, assigneeEmail: { type: "string" }, label: { type: "string" }, limit: { type: "number" } } },
  },
  {
    name: "update_ticket",
    description: "Update a ticket's status, priority, assignees, labels, or add a comment.",
    inputSchema: { type: "object", properties: { id: { type: "string" }, status: { type: "string", enum: ["OPEN", "IN_PROGRESS", "IN_REVIEW", "CLOSED"] }, priority: { type: "string", enum: ["LOW", "MEDIUM", "HIGH", "URGENT"] }, assigneeEmails: { type: "array", items: { type: "string" } }, labels: { type: "array", items: { type: "string" } }, milestone: { type: "string" }, linkedPrUrl: { type: "string" }, estimatePoints: { type: "number" }, comment: { type: "string" } }, required: ["id"] },
  },
  // ── Todos
  {
    name: "create_todo",
    description: "Add a personal to-do item.",
    inputSchema: { type: "object", properties: { title: { type: "string" }, notes: { type: "string" }, assigneeEmail: { type: "string" }, dueDate: { type: "string" } }, required: ["title"] },
  },
  {
    name: "list_todos",
    description: "List to-do items. By default shows only open/pending items.",
    inputSchema: { type: "object", properties: { done: { type: "boolean" }, assigneeEmail: { type: "string" }, limit: { type: "number" } } },
  },
  {
    name: "mark_todo_done",
    description: "Mark a to-do item as done.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
  {
    name: "standup_brief",
    description: "Get a standup summary: what each team member was assigned and whether it is done.",
    inputSchema: { type: "object", properties: { date: { type: "string" } } },
  },
  // ── Agent tasks
  {
    name: "list_tasks",
    description: "List your AI agent tasks (most recent first). Shows status, phase, and runs.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_task",
    description: "Get full details and run history for a specific agent task.",
    inputSchema: { type: "object", properties: { taskId: { type: "string" } }, required: ["taskId"] },
  },
  {
    name: "create_task",
    description: "Create and immediately start an AI agent task on a repository. The agent will plan or implement the given description.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short title for the task." },
        description: { type: "string", description: "Detailed description of what the agent should do." },
        repoPath: { type: "string", description: "Local path or GitHub URL of the repo to work on." },
        agents: { type: "array", items: { type: "string", enum: ["claude-code", "codex", "gemini-cli"] }, description: "Which agents to use. Default: ['claude-code']." },
        phase: { type: "string", enum: ["plan", "implement", "review"], description: "plan = read-only analysis; implement = make changes; review = code review." },
        ticketId: { type: "string", description: "Link to a ticket UUID (optional)." },
      },
      required: ["title", "description"],
    },
  },
  {
    name: "approve_task",
    description: "Approve a plan-phase task to trigger implementation. Optionally add a comment/instruction.",
    inputSchema: { type: "object", properties: { taskId: { type: "string" }, comment: { type: "string" } }, required: ["taskId"] },
  },
  {
    name: "send_message",
    description: "Send a message or instruction to an agent task. If the agent is running, it will be interrupted and resumed with your message.",
    inputSchema: { type: "object", properties: { taskId: { type: "string" }, message: { type: "string" } }, required: ["taskId", "message"] },
  },
  {
    name: "stop_task",
    description: "Stop a currently running agent task.",
    inputSchema: { type: "object", properties: { taskId: { type: "string" } }, required: ["taskId"] },
  },
  {
    name: "mark_task_complete",
    description: "Mark an agent task as complete (DONE).",
    inputSchema: { type: "object", properties: { taskId: { type: "string" } }, required: ["taskId"] },
  },
  {
    name: "create_pr",
    description: "Create a GitHub Pull Request from a completed agent task's branch.",
    inputSchema: { type: "object", properties: { taskId: { type: "string" }, title: { type: "string" }, body: { type: "string" }, baseBranch: { type: "string", description: "Target branch e.g. main or develop." }, reviewers: { type: "array", items: { type: "string" } } }, required: ["taskId", "title", "baseBranch"] },
  },
  {
    name: "commit_push",
    description: "Commit any uncommitted changes in the agent's worktree and push the branch to GitHub.",
    inputSchema: { type: "object", properties: { taskId: { type: "string" } }, required: ["taskId"] },
  },
  {
    name: "list_repos",
    description: "List local git repositories available for agent tasks.",
    inputSchema: { type: "object", properties: {} },
  },
];

// ── Helpers ───────────────────────────────────────────────────────────────────

function truncate(s: string, max: number) { return s.length <= max ? s : s.slice(0, max) + "…"; }
function formatHit(hit: SearchHit) {
  return `• [${hit.score.toFixed(4)}] ${hit.entry.id}${hit.entry.title ? ` — ${hit.entry.title}` : ""} (${hit.entry.source})\n  ${truncate(hit.chunk.text, 400)}`;
}
function formatTask(t: { number: number; id: string; title: string; status: string; runs: { phase: string; status: string }[] }) {
  const phases = t.runs.map((r) => `${r.phase}:${r.status}`).join(", ");
  return `#${t.number} [${t.status}] ${t.title} (id=${t.id}${phases ? `, runs=${phases}` : ""})`;
}

// ── MCP server factory ────────────────────────────────────────────────────────

function buildServer(userId: string): Server {
  const server = new Server(
    { name: "virtualAssistant", version: "0.1.0" },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: args } = req.params;
    const a = (args ?? {}) as Record<string, unknown>;
    try {
      switch (name) {
        // ── Memory
        case "search_memory": {
          const hits = await search({ query: String(a["query"]), topK: a["topK"] as number | undefined, source: a["source"] as EntrySource | undefined, tag: a["tag"] as string | undefined, userId });
          return { content: [{ type: "text", text: hits.length === 0 ? `No results for "${a["query"]}".` : `${hits.length} result(s):\n\n${hits.map(formatHit).join("\n\n")}` }] };
        }
        case "get_entry": {
          const entry = await getEntry(String(a["id"]), userId);
          if (!entry) return { content: [{ type: "text", text: `Entry ${a["id"]} not found.` }] };
          return { content: [{ type: "text", text: `${entry.id}${entry.title ? ` — ${entry.title}` : ""}\nsource=${entry.source} created=${entry.createdAt.toISOString()}\n\n${entry.text}` }] };
        }
        case "list_recent": {
          const entries = await listRecent(Number(a["limit"] ?? 20), userId);
          return { content: [{ type: "text", text: entries.length === 0 ? "No entries." : entries.map((e) => `• ${e.createdAt.toISOString().slice(0, 10)} ${e.id}${e.title ? ` — ${e.title}` : ""} (${e.source})`).join("\n") }] };
        }
        // ── Tickets
        case "create_ticket": {
          const ticket = await createTicket({ title: String(a["title"]), body: a["body"] as string | undefined, issueType: a["issueType"] as never, priority: a["priority"] as never, labels: a["labels"] as string[] | undefined, milestone: a["milestone"] as string | undefined, assigneeEmails: a["assigneeEmails"] as string[] | undefined, estimatePoints: a["estimatePoints"] as number | undefined, userId });
          return { content: [{ type: "text", text: `Ticket created: #${ticket.number} "${ticket.title}" (id=${ticket.id})` }] };
        }
        case "list_tickets": {
          const tickets = await listTickets({ status: a["status"] as never, issueType: a["issueType"] as never, assigneeEmail: a["assigneeEmail"] as string | undefined, label: a["label"] as string | undefined, limit: a["limit"] as number | undefined, userId });
          return { content: [{ type: "text", text: tickets.length === 0 ? "No tickets." : tickets.map((t) => `#${t.number} [${t.priority}][${t.status}] ${t.title} (id=${t.id})`).join("\n") }] };
        }
        case "update_ticket": {
          const id = String(a["id"]);
          const existing = await getTicket(id);
          if (!existing || existing.userId !== userId) return { content: [{ type: "text", text: `Ticket ${id} not found.` }] };
          await updateTicket(id, { status: a["status"] as never, priority: a["priority"] as never, assigneeEmails: a["assigneeEmails"] as string[] | undefined, labels: a["labels"] as string[] | undefined, milestone: a["milestone"] as string | undefined, linkedPrUrl: a["linkedPrUrl"] as string | undefined, estimatePoints: a["estimatePoints"] as number | undefined });
          if (a["comment"]) await addComment(id, (await getUserByEmail(env.MCP_USER_EMAIL!))!.email, String(a["comment"]));
          return { content: [{ type: "text", text: `Ticket ${id} updated.${a["comment"] ? " Comment added." : ""}` }] };
        }
        // ── Todos
        case "create_todo": {
          const todo = await createTodo({ userId, title: String(a["title"]), notes: a["notes"] as string | undefined, assigneeEmail: a["assigneeEmail"] as string | undefined, dueDate: a["dueDate"] ? new Date(String(a["dueDate"])) : undefined, source: "MANUAL" });
          return { content: [{ type: "text", text: `Todo created: "${todo.title}" (id=${todo.id})` }] };
        }
        case "list_todos": {
          const todos = await listTodos({ userId, done: a["done"] as boolean | undefined, assigneeEmail: a["assigneeEmail"] as string | undefined, limit: a["limit"] as number | undefined });
          return { content: [{ type: "text", text: todos.length === 0 ? "No todos." : todos.map((t) => `• [${t.id.slice(0, 8)}]${t.done ? " ✓" : ""}${t.assigneeEmail ? ` → ${t.assigneeEmail}` : ""} ${t.title}`).join("\n") }] };
        }
        case "mark_todo_done": {
          await markTodoDone(String(a["id"]));
          return { content: [{ type: "text", text: `Todo ${a["id"]} marked done.` }] };
        }
        case "standup_brief": {
          const date = a["date"] ? new Date(String(a["date"])) : new Date(Date.now() - 86400000);
          const todos = await getTodosForStandup(userId, date);
          if (todos.length === 0) return { content: [{ type: "text", text: `No standup actions for ${date.toISOString().slice(0, 10)}.` }] };
          const byPerson = new Map<string, typeof todos>();
          for (const t of todos) { const k = t.assigneeEmail ?? "Unassigned"; if (!byPerson.has(k)) byPerson.set(k, []); byPerson.get(k)!.push(t); }
          const lines = [`Standup for ${date.toISOString().slice(0, 10)}:`];
          for (const [p, ts] of byPerson) { lines.push(`\n${p}:`); ts.forEach((t) => lines.push(`  ${t.done ? "✓" : "○"} ${t.title}`)); }
          return { content: [{ type: "text", text: lines.join("\n") }] };
        }
        // ── Agent tasks
        case "list_tasks": {
          const tasks = await listAgentTasks(userId);
          return { content: [{ type: "text", text: tasks.length === 0 ? "No agent tasks." : tasks.map(formatTask).join("\n") }] };
        }
        case "get_task": {
          const task = await getAgentTask(String(a["taskId"]), userId);
          if (!task) return { content: [{ type: "text", text: `Task ${a["taskId"]} not found.` }] };
          const runs = task.runs.map((r) => `  run ${r.id.slice(0, 8)} [${r.phase}:${r.status}]${r.branchName ? ` branch=${r.branchName}` : ""}${r.error ? ` err=${r.error}` : ""}`).join("\n");
          return { content: [{ type: "text", text: `#${task.number} ${task.title}\nstatus=${task.status} repo=${task.repoPath}\n\n${task.description}\n\nRuns:\n${runs || "  (none)"}` }] };
        }
        case "create_task": {
          const agents = (a["agents"] as string[] | undefined)?.length ? (a["agents"] as string[]) : ["claude-code"];
          const task = await createAgentTask({ userId, title: String(a["title"]), description: String(a["description"]), repoPath: a["repoPath"] as string | undefined, agents: agents as never, phase: (a["phase"] as never) ?? "plan", ticketId: a["ticketId"] as string | undefined });
          return { content: [{ type: "text", text: `Task created: #${task.number} "${task.title}" (id=${task.id}, status=${task.status})` }] };
        }
        case "approve_task": {
          const task = await approveAgentTask(String(a["taskId"]), userId, a["comment"] as string | undefined);
          return { content: [{ type: "text", text: `Task ${task.id} approved — implementation started.` }] };
        }
        case "send_message": {
          const { task } = await sendAgentMessage(String(a["taskId"]), userId, String(a["message"]));
          return { content: [{ type: "text", text: `Message sent to task ${task.id}. New run started.` }] };
        }
        case "stop_task": {
          await stopAgentTask(String(a["taskId"]), userId);
          return { content: [{ type: "text", text: `Task ${a["taskId"]} stopped.` }] };
        }
        case "mark_task_complete": {
          const task = await markTaskComplete(String(a["taskId"]), userId);
          return { content: [{ type: "text", text: `Task ${task.id} marked complete.` }] };
        }
        case "create_pr": {
          const result = await createPrForTask(String(a["taskId"]), userId, { title: String(a["title"]), body: a["body"] as string | undefined, baseBranch: String(a["baseBranch"]), reviewers: a["reviewers"] as string[] | undefined });
          return { content: [{ type: "text", text: `PR created: ${result.prUrl} (branch=${result.branchName})` }] };
        }
        case "commit_push": {
          const result = await commitAndPushTask(String(a["taskId"]), userId);
          return { content: [{ type: "text", text: `Committed and pushed branch ${result.branchName}.` }] };
        }
        case "list_repos": {
          const homeDir = os.homedir();
          const searchRoots = [homeDir, path.join(homeDir, "tradesocio")];
          const seen = new Set<string>();
          const repos: { name: string; repoPath: string; remoteUrl: string | null }[] = [];
          for (const root of searchRoots) {
            try {
              for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
                if (!entry.isDirectory()) continue;
                const full = path.join(root, entry.name);
                if (seen.has(full) || !fs.existsSync(path.join(full, ".git"))) continue;
                seen.add(full);
                let remoteUrl: string | null = null;
                try {
                  const { stdout } = await execFileAsync("git", ["-C", full, "remote", "get-url", "origin"], { timeout: 3000 });
                  remoteUrl = stdout.trim().replace(/^git@github\.com:/, "https://github.com/").replace(/\.git$/, "");
                } catch { /* no remote */ }
                repos.push({ name: entry.name, repoPath: full, remoteUrl });
              }
            } catch { /* dir may not exist */ }
          }
          return { content: [{ type: "text", text: repos.length === 0 ? "No repos found." : repos.map((r) => `• ${r.name}: ${r.repoPath}${r.remoteUrl ? ` (${r.remoteUrl})` : ""}`).join("\n") }] };
        }
        default:
          return { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true };
      }
    } catch (err) {
      logger.error({ err, tool: name }, "mcp http tool call failed");
      return { content: [{ type: "text", text: `Error in ${name}: ${(err as Error).message}` }], isError: true };
    }
  });

  return server;
}

// ── Express router ────────────────────────────────────────────────────────────

const mcpSessions = new Map<string, StreamableHTTPServerTransport>();

// Warm up vector schema so search_memory works immediately
ensureVectorSchema().catch(() => {});

async function resolveMcpUser(): Promise<string | null> {
  if (!env.MCP_USER_EMAIL) return null;
  const user = await getUserByEmail(env.MCP_USER_EMAIL);
  return user?.id ?? null;
}

export const mcpHttpRouter = Router();

// MCP auth guard — accepts two credential types:
//   1. Raw MCP_API_KEY  (Claude Desktop, Cursor, direct API calls via X-Api-Key or Bearer)
//   2. JWT issued by /oauth/token  (ChatGPT plugin via OAuth 2.1 flow)
function mcpAuth(req: Request, res: Response, next: () => void) {
  if (!env.MCP_API_KEY) {
    res.status(503).json({ error: "MCP_API_KEY not configured on this server." });
    return;
  }
  const token =
    (req.headers["x-api-key"] as string | undefined) ??
    (req.headers.authorization?.startsWith("Bearer ") ? req.headers.authorization.slice(7) : undefined);

  if (!token) {
    res.status(401).json({ error: "Authentication required." });
    return;
  }

  // Accept raw API key
  if (token === env.MCP_API_KEY) { next(); return; }

  // Accept short-lived JWT from /oauth/token
  try {
    const payload = jwt.verify(token, env.JWT_SECRET) as { sub?: string };
    if (payload.sub === "mcp") { next(); return; }
  } catch { /* fall through to 401 */ }

  res.status(401).json({ error: "Invalid credentials." });
}

mcpHttpRouter.post("/mcp", mcpAuth, async (req: Request, res: Response) => {
  const userId = await resolveMcpUser();
  if (!userId) { res.status(503).json({ error: "MCP_USER_EMAIL not configured." }); return; }

  const sessionId = req.headers["mcp-session-id"] as string | undefined;

  if (sessionId && mcpSessions.has(sessionId)) {
    await mcpSessions.get(sessionId)!.handleRequest(req, res, req.body);
    return;
  }

  // New session
  let transport!: StreamableHTTPServerTransport;
  transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
    onsessioninitialized: (sid) => { mcpSessions.set(sid, transport); },
  });
  transport.onclose = () => { if (transport.sessionId) mcpSessions.delete(transport.sessionId); };

  const server = buildServer(userId);
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
});

mcpHttpRouter.get("/mcp", mcpAuth, async (req: Request, res: Response) => {
  const sessionId = req.headers["mcp-session-id"] as string | undefined;
  if (!sessionId || !mcpSessions.has(sessionId)) { res.status(400).json({ error: "Invalid or missing MCP session." }); return; }
  await mcpSessions.get(sessionId)!.handleRequest(req, res);
});

mcpHttpRouter.delete("/mcp", mcpAuth, async (req: Request, res: Response) => {
  const sessionId = req.headers["mcp-session-id"] as string | undefined;
  if (!sessionId || !mcpSessions.has(sessionId)) { res.status(404).json({ error: "Session not found." }); return; }
  const transport = mcpSessions.get(sessionId)!;
  await transport.handleRequest(req, res);
  mcpSessions.delete(sessionId);
});
