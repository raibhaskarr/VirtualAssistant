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

/**
 * Stdio MCP server. Requires MCP_USER_EMAIL in .env to identify which user's
 * entries to scope reads to. Set it to your own email before running:
 *
 *   MCP_USER_EMAIL=you@tradesocio.com npm run mcp
 *
 * Registration pattern (.mcp.json in repo root):
 *   {
 *     "mcpServers": {
 *       "virtualAssistant": {
 *         "command": "npx",
 *         "args": ["tsx", "src/modules/mcp/mcp.ts"],
 *         "cwd": "/path/to/virtualAssistant/backend"
 *       }
 *     }
 *   }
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

const TOOLS = [
  {
    name: "search_memory",
    description:
      "Semantic search over your captured entries. Returns ranked chunks with their source entries and provenance (score, chunk index, source surface, tags).",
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
