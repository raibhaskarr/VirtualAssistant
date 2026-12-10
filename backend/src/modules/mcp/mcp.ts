import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { EntrySource } from "@prisma/client";
import { logger } from "../../config/logger";
import { ensureVectorSchema } from "../entries/ai.service";
import { getEntry, listRecent, search, type SearchHit } from "../entries/entries.service";

/**
 * Stdio MCP server exposing virtualAssistant's capture/search surface as tools a Claude Code
 * session on the same laptop can call: `search_memory`, `get_entry`, `list_recent`.
 *
 * Registration pattern (claude ~/.claude.json or a per-project .mcp.json):
 *   {
 *     "mcpServers": {
 *       "virtualAssistant": {
 *         "command": "npx",
 *         "args": ["tsx", "src/modules/mcp/mcp.ts"],
 *         "cwd": "/home/bhaskar/tradesocio/virtualAssistant/backend"
 *       }
 *     }
 *   }
 *
 * Writes (capture) are deliberately NOT exposed as an MCP tool in Sprint 4 — captures should flow
 * through the HTTP API where they're audit-logged + rate-limitable at the normal web boundary.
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
      "Semantic search over captured entries. Returns ranked chunks with their source entries and provenance (score, chunk index, source surface, tags).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Natural-language search query." },
        topK: { type: "number", description: "Max results, default 10, cap 50." },
        source: {
          type: "string",
          enum: Object.values(EntrySource),
          description: "Restrict to entries captured from this surface.",
        },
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
    description: "List the most recently captured entries, newest first.",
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
  // Same dev-convenience as the HTTP server: idempotently create the vector schema.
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
          const hits = await search(parsed);
          const text = hits.length === 0
            ? `No matching entries for "${parsed.query}".`
            : [`${hits.length} hit(s) for "${parsed.query}":`, ...hits.map(formatHit)].join("\n\n");
          return { content: [{ type: "text", text }] };
        }
        case "get_entry": {
          const parsed = GetEntryArgs.parse(args ?? {});
          const entry = await getEntry(parsed.id);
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
          const entries = await listRecent(parsed.limit ?? 20);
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

  // Important: when running under Claude Code / Claude Desktop the server exits when the client
  // disconnects. Nothing to do here — the SDK's event loop keeps the process alive via stdio.
}

main().catch((err) => {
  logger.fatal({ err }, "mcp server failed to start");
  process.exit(1);
});
