import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { EntrySource } from "@prisma/client";
import { logger } from "../../config/logger";
import { env } from "../../config/env";
import { getUserByEmail } from "../auth/auth.service";
import { ensureVectorSchema } from "../entries/ai.service";
import { getEntry, listRecent, search, type SearchHit } from "../entries/entries.service";
import {
  createTicket,
  listTickets,
  updateTicket,
  addComment,
  getTicket,
} from "../tickets/tickets.service";
import { createTodo, listTodos, markTodoDone, getTodosForStandup } from "../tickets/todos.service";

/**
 * Stdio MCP server. Requires MCP_USER_EMAIL in .env to identify which user's
 * entries to scope reads to. Set it to your own email before running:
 *
 *   MCP_USER_EMAIL=you@tradesocio.com npm run mcp
 */

const SearchMemoryArgs = z.object({
  query: z.string().min(1).max(2000),
  topK: z.number().int().positive().max(50).optional(),
  source: z.nativeEnum(EntrySource).optional(),
  tag: z.string().min(1).max(64).optional(),
});

const GetEntryArgs = z.object({
  id: z.string().regex(/^[0-9a-f-]{36}$/i, "id must be a UUID."),
});

const ListRecentArgs = z.object({
  limit: z.number().int().positive().max(100).optional(),
});

const CreateTicketArgs = z.object({
  title: z.string().min(1).max(200),
  body: z.string().optional(),
  issueType: z.enum(["BUG", "FEATURE", "ENHANCEMENT", "TASK", "CHORE"]).optional(),
  priority: z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]).optional(),
  labels: z.array(z.string()).optional(),
  milestone: z.string().optional(),
  assigneeEmails: z.array(z.string()).optional(),
  estimatePoints: z.number().int().positive().optional(),
});

const ListTicketsArgs = z.object({
  status: z.enum(["OPEN", "IN_PROGRESS", "IN_REVIEW", "CLOSED"]).optional(),
  issueType: z.enum(["BUG", "FEATURE", "ENHANCEMENT", "TASK", "CHORE"]).optional(),
  assigneeEmail: z.string().optional(),
  label: z.string().optional(),
  limit: z.number().int().positive().max(100).optional(),
});

const UpdateTicketArgs = z.object({
  id: z.string().regex(/^[0-9a-f-]{36}$/i),
  status: z.enum(["OPEN", "IN_PROGRESS", "IN_REVIEW", "CLOSED"]).optional(),
  priority: z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]).optional(),
  assigneeEmails: z.array(z.string()).optional(),
  labels: z.array(z.string()).optional(),
  milestone: z.string().optional(),
  linkedPrUrl: z.string().url().optional(),
  linkedBranch: z.string().optional(),
  estimatePoints: z.number().int().positive().optional(),
  comment: z.string().optional(),
});

const CreateTodoArgs = z.object({
  title: z.string().min(1).max(200),
  notes: z.string().optional(),
  assigneeEmail: z.string().optional(),
  dueDate: z.string().optional(),
});

const ListTodosArgs = z.object({
  done: z.boolean().optional(),
  assigneeEmail: z.string().optional(),
  limit: z.number().int().positive().max(200).optional(),
});

const MarkTodoDoneArgs = z.object({
  id: z.string().regex(/^[0-9a-f-]{36}$/i),
});

const StandupBriefArgs = z.object({
  date: z.string().optional(),
});

const TOOLS = [
  {
    name: "search_memory",
    description: "Semantic search over your captured entries (Teams, email, git, meetings). Returns ranked chunks with provenance.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Natural-language search query." },
        topK: { type: "number", description: "Max results, default 10, cap 50." },
        source: { type: "string", enum: Object.values(EntrySource), description: "Restrict to entries from this surface." },
        tag: { type: "string", description: "Restrict to entries carrying this tag." },
      },
      required: ["query"],
    },
  },
  {
    name: "get_entry",
    description: "Fetch the full text and metadata of a specific entry by its UUID.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "Entry UUID." } },
      required: ["id"],
    },
  },
  {
    name: "list_recent",
    description: "List your most recently captured entries, newest first.",
    inputSchema: {
      type: "object",
      properties: { limit: { type: "number", description: "Max results, default 20, cap 100." } },
    },
  },
  {
    name: "create_ticket",
    description: "Create a new engineering ticket (like a GitHub issue). Use this for bugs, features, tasks, or workstreams that need tracking.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Issue title." },
        body: { type: "string", description: "Full description / acceptance criteria." },
        issueType: { type: "string", enum: ["BUG", "FEATURE", "ENHANCEMENT", "TASK", "CHORE"], description: "Default: TASK." },
        priority: { type: "string", enum: ["LOW", "MEDIUM", "HIGH", "URGENT"], description: "Default: MEDIUM." },
        labels: { type: "array", items: { type: "string" }, description: "Labels e.g. ['orms', 'investec']." },
        milestone: { type: "string", description: "Sprint or version e.g. 'Q1 2026'." },
        assigneeEmails: { type: "array", items: { type: "string" }, description: "Assignee emails." },
        estimatePoints: { type: "number", description: "Story points." },
      },
      required: ["title"],
    },
  },
  {
    name: "list_tickets",
    description: "List open engineering tickets. Filter by status, type, assignee, or label.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["OPEN", "IN_PROGRESS", "IN_REVIEW", "CLOSED"], description: "Default: excludes CLOSED." },
        issueType: { type: "string", enum: ["BUG", "FEATURE", "ENHANCEMENT", "TASK", "CHORE"] },
        assigneeEmail: { type: "string", description: "Filter by assignee email." },
        label: { type: "string", description: "Filter by label." },
        limit: { type: "number", description: "Max results, default 50." },
      },
    },
  },
  {
    name: "update_ticket",
    description: "Update a ticket's status, priority, assignees, labels, or add a comment. Use id (UUID) or find it via list_tickets first.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Ticket UUID." },
        status: { type: "string", enum: ["OPEN", "IN_PROGRESS", "IN_REVIEW", "CLOSED"] },
        priority: { type: "string", enum: ["LOW", "MEDIUM", "HIGH", "URGENT"] },
        assigneeEmails: { type: "array", items: { type: "string" } },
        labels: { type: "array", items: { type: "string" } },
        milestone: { type: "string" },
        linkedPrUrl: { type: "string", description: "Link a PR URL." },
        linkedBranch: { type: "string" },
        estimatePoints: { type: "number" },
        comment: { type: "string", description: "Add a comment to the ticket." },
      },
      required: ["id"],
    },
  },
  {
    name: "create_todo",
    description: "Add a personal to-do item. Use for simple tasks like 'reply to X', reminders, or manual action items.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Task description." },
        notes: { type: "string", description: "Optional notes." },
        assigneeEmail: { type: "string", description: "Assign to someone (email or first name)." },
        dueDate: { type: "string", description: "ISO date e.g. '2026-12-15'." },
      },
      required: ["title"],
    },
  },
  {
    name: "list_todos",
    description: "List to-do items. By default shows only open/pending items.",
    inputSchema: {
      type: "object",
      properties: {
        done: { type: "boolean", description: "true = show completed, false = show pending (default)." },
        assigneeEmail: { type: "string", description: "Filter by assignee." },
        limit: { type: "number", description: "Max results, default 100." },
      },
    },
  },
  {
    name: "mark_todo_done",
    description: "Mark a to-do item as done.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "Todo UUID." } },
      required: ["id"],
    },
  },
  {
    name: "standup_brief",
    description: "Get a standup summary: what each team member was assigned in yesterday's standup, and whether it's done. Use this at the start of every daily standup.",
    inputSchema: {
      type: "object",
      properties: { date: { type: "string", description: "ISO date of standup to review (default: yesterday)." } },
    },
  },
];

function formatHit(hit: SearchHit): string {
  const title = hit.entry.title ? ` — ${hit.entry.title}` : "";
  return [
    `• [${hit.score.toFixed(4)}] entry ${hit.entry.id}${title} (source=${hit.entry.source}, tags=${hit.entry.tags.join(",") || "—"})`,
    `  chunk #${hit.chunk.chunkIndex}: ${truncate(hit.chunk.text, 400)}`,
  ].join("\n");
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return `${s.slice(0, max)}…`;
}

function formatTicket(t: { number: number; id: string; title: string; issueType: string; status: string; priority: string; assigneeEmails: string[]; labels: string[]; createdAt: Date }): string {
  const assignees = t.assigneeEmails.length ? t.assigneeEmails.join(", ") : "unassigned";
  const labels = t.labels.length ? ` [${t.labels.join(", ")}]` : "";
  return `#${t.number} [${t.priority}] [${t.issueType}] ${t.title}${labels}\n  status=${t.status}, assignees=${assignees}, id=${t.id}`;
}

async function main(): Promise<void> {
  if (!env.MCP_USER_EMAIL) {
    logger.error("MCP_USER_EMAIL not set — set it in .env to identify your user account");
    process.exit(1);
  }

  const mcpUser = await getUserByEmail(env.MCP_USER_EMAIL);
  if (!mcpUser) {
    logger.error({ email: env.MCP_USER_EMAIL }, "MCP_USER_EMAIL does not match any user — create the user first");
    process.exit(1);
  }

  logger.info({ userId: mcpUser.id, email: mcpUser.email }, "mcp: running as user");

  await ensureVectorSchema().catch((err) => {
    logger.error({ err }, "mcp: vector schema ensure failed; search_memory will fail");
  });

  const server = new Server(
    { name: "virtualAssistant", version: "0.1.0" },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    try {
      switch (name) {
        // ── Memory ──────────────────────────────────────────────────────────
        case "search_memory": {
          const parsed = SearchMemoryArgs.parse(args ?? {});
          const hits = await search({ ...parsed, userId: mcpUser.id });
          const text = hits.length === 0
            ? `No matching entries for "${parsed.query}".`
            : [`${hits.length} hit(s) for "${parsed.query}":`, ...hits.map(formatHit)].join("\n\n");
          return { content: [{ type: "text", text }] };
        }
        case "get_entry": {
          const parsed = GetEntryArgs.parse(args ?? {});
          const entry = await getEntry(parsed.id, mcpUser.id);
          if (!entry) return { content: [{ type: "text", text: `No entry with id ${parsed.id}.` }] };
          const header = `Entry ${entry.id}${entry.title ? ` — ${entry.title}` : ""}`;
          const body = [
            header,
            `source=${entry.source}, tags=${entry.tags.join(",") || "—"}, created=${entry.createdAt.toISOString()}`,
            "",
            entry.text,
          ].join("\n");
          return { content: [{ type: "text", text: body }] };
        }
        case "list_recent": {
          const parsed = ListRecentArgs.parse(args ?? {});
          const entries = await listRecent(parsed.limit ?? 20, mcpUser.id);
          const text = entries.length === 0
            ? "No entries captured yet."
            : entries
                .map((e) => `• ${e.createdAt.toISOString()} ${e.id}${e.title ? ` — ${e.title}` : ""} (source=${e.source})`)
                .join("\n");
          return { content: [{ type: "text", text }] };
        }

        // ── Tickets ─────────────────────────────────────────────────────────
        case "create_ticket": {
          const parsed = CreateTicketArgs.parse(args ?? {});
          const ticket = await createTicket({ ...parsed, userId: mcpUser.id });
          return {
            content: [{ type: "text", text: `Ticket created: #${ticket.number} "${ticket.title}" (id=${ticket.id})` }],
          };
        }
        case "list_tickets": {
          const parsed = ListTicketsArgs.parse(args ?? {});
          const tickets = await listTickets({ ...parsed, userId: mcpUser.id });
          if (tickets.length === 0) return { content: [{ type: "text", text: "No tickets found." }] };
          const text = [`${tickets.length} ticket(s):`, ...tickets.map(formatTicket)].join("\n\n");
          return { content: [{ type: "text", text }] };
        }
        case "update_ticket": {
          const parsed = UpdateTicketArgs.parse(args ?? {});
          const { id, comment, ...updateFields } = parsed;
          const ticket = await getTicket(id);
          if (!ticket || ticket.userId !== mcpUser.id) {
            return { content: [{ type: "text", text: `Ticket ${id} not found.` }] };
          }
          const updated = await updateTicket(id, updateFields);
          if (comment) await addComment(id, mcpUser.email, comment);
          const parts = [`Ticket #${updated.number} updated.`];
          if (comment) parts.push(`Comment added.`);
          return { content: [{ type: "text", text: parts.join(" ") }] };
        }

        // ── Todos ────────────────────────────────────────────────────────────
        case "create_todo": {
          const parsed = CreateTodoArgs.parse(args ?? {});
          const todo = await createTodo({
            userId: mcpUser.id,
            title: parsed.title,
            notes: parsed.notes,
            assigneeEmail: parsed.assigneeEmail,
            dueDate: parsed.dueDate ? new Date(parsed.dueDate) : undefined,
            source: "MANUAL",
          });
          return { content: [{ type: "text", text: `Todo created: "${todo.title}" (id=${todo.id})` }] };
        }
        case "list_todos": {
          const parsed = ListTodosArgs.parse(args ?? {});
          const todos = await listTodos({ ...parsed, userId: mcpUser.id });
          if (todos.length === 0) return { content: [{ type: "text", text: "No to-dos found." }] };
          const text = todos.map((t) => {
            const assignee = t.assigneeEmail ? ` → ${t.assigneeEmail}` : "";
            const due = t.dueDate ? ` (due ${t.dueDate.toISOString().slice(0, 10)})` : "";
            const done = t.done ? " ✓" : "";
            return `• [${t.id.slice(0, 8)}]${done}${assignee}${due} ${t.title}`;
          }).join("\n");
          return { content: [{ type: "text", text: `${todos.length} to-do(s):\n${text}` }] };
        }
        case "mark_todo_done": {
          const parsed = MarkTodoDoneArgs.parse(args ?? {});
          await markTodoDone(parsed.id);
          return { content: [{ type: "text", text: `Todo ${parsed.id} marked done.` }] };
        }
        case "standup_brief": {
          const parsed = StandupBriefArgs.parse(args ?? {});
          const date = parsed.date ? new Date(parsed.date) : new Date(Date.now() - 86400000);
          const todos = await getTodosForStandup(mcpUser.id, date);
          if (todos.length === 0) {
            return { content: [{ type: "text", text: `No standup actions found for ${date.toISOString().slice(0, 10)}.` }] };
          }
          const byPerson = new Map<string, typeof todos>();
          for (const t of todos) {
            const key = t.assigneeEmail ?? "Unassigned";
            if (!byPerson.has(key)) byPerson.set(key, []);
            byPerson.get(key)!.push(t);
          }
          const lines: string[] = [`Standup actions from ${date.toISOString().slice(0, 10)}:`];
          for (const [person, tasks] of byPerson) {
            lines.push(`\n${person}:`);
            for (const t of tasks) {
              lines.push(`  ${t.done ? "✓" : "○"} ${t.title}`);
            }
          }
          return { content: [{ type: "text", text: lines.join("\n") }] };
        }

        default:
          return { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true };
      }
    } catch (err) {
      logger.error({ err, tool: name }, "mcp tool call failed");
      return {
        content: [{ type: "text", text: `Error calling ${name}: ${(err as Error).message}` }],
        isError: true,
      };
    }
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  logger.fatal({ err }, "mcp server failed to start");
  process.exit(1);
});
