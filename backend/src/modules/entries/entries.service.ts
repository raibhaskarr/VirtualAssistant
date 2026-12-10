import type { Entry, EntrySource, Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { logger } from "../../config/logger";
import { rag } from "./ai.service";

export interface CaptureEntryInput {
  text: string;
  title?: string;
  source: EntrySource;
  tags?: string[];
  /**
   * Opaque JSON metadata. Typed as a loose record here (not `Prisma.InputJsonValue`) so route
   * handlers can forward a plain `Record<string, unknown>` from zod's parsed body without a cast.
   * Narrowed at the Prisma boundary below.
   */
  metadata?: Record<string, unknown>;
}

export interface SearchInput {
  query: string;
  topK?: number;
  source?: EntrySource;
  tag?: string;
}

/**
 * One "hit" the API surfaces — the matched chunk plus the source Entry it came from, joined
 * in-service because AIPlatformNode's VectorStore layer doesn't know about Prisma tables.
 */
export interface SearchHit {
  score: number;
  entry: Entry;
  chunk: {
    id: string;
    text: string;
    chunkIndex: number;
  };
}

/** The default topK for searches that don't specify one. 10 is a sensible UI default. */
const DEFAULT_TOP_K = 10;
/** Upper bound so a caller can't demand 10,000 results and DOS the vector store. */
const MAX_TOP_K = 50;

/**
 * Capture flow: Prisma writes the Entry row first (so if indexing fails we still have the text),
 * then we hand the (id, text, metadata) to `rag.index`. The RAG provider chunks, embeds, and
 * upserts chunks into the vector store under ids like `${entry.id}#${chunkIndex}`. Metadata
 * on each chunk carries the Entry id + tags + source so filters work at search time.
 */
export async function captureEntry(input: CaptureEntryInput): Promise<Entry> {
  if (!input.text.trim()) {
    throw Object.assign(new Error("Entry text cannot be empty."), { statusCode: 400 });
  }

  const entry = await prisma.entry.create({
    data: {
      text: input.text,
      title: input.title ?? null,
      source: input.source,
      tags: input.tags ?? [],
      metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
    },
  });

  try {
    const indexResults = await rag.index([
      {
        id: entry.id,
        text: entry.text,
        metadata: {
          entryId: entry.id,
          source: entry.source,
          tags: entry.tags,
        },
      },
    ]);
    logger.info({ entryId: entry.id, chunkCount: indexResults[0]?.chunkCount }, "entry captured + indexed");
  } catch (err) {
    // Indexing failed but the row is already in the DB. Log loudly; a product-side retry job
    // (not in Sprint 4 scope) can rebuild missing chunks. The entry is still queryable by id.
    logger.error({ entryId: entry.id, err }, "entry captured but indexing failed — chunks missing");
  }

  await prisma.auditLog.create({
    data: {
      action: "entry.captured",
      subjectId: entry.id,
      payload: { source: entry.source, tagCount: entry.tags.length },
    },
  });

  return entry;
}

export async function search(input: SearchInput): Promise<SearchHit[]> {
  const topK = clampTopK(input.topK);
  const filters: Record<string, unknown> = {};
  if (input.source) filters.source = input.source;
  // Tag filter is best-effort: equality on the first tag in the array matches well with pgvector's
  // JSONB `@>` semantics (metadata.tags contains this tag). For richer matching, a product would
  // use a prepared filter builder; Sprint 4 stays simple.
  if (input.tag) filters.tags = [input.tag];

  const result = await rag.query({ text: input.query, topK, filters: Object.keys(filters).length ? filters : undefined });

  // Collect unique entry ids so we can Prisma-fetch them in one go.
  const entryIds = [...new Set(result.documents.map((d) => String(d.metadata.entryId)).filter(Boolean))];
  const entries = await prisma.entry.findMany({ where: { id: { in: entryIds } } });
  const byId = new Map(entries.map((e) => [e.id, e]));

  const hits: SearchHit[] = [];
  for (const d of result.documents) {
    const entryId = String(d.metadata.entryId);
    const entry = byId.get(entryId);
    if (!entry) continue; // Chunk's source entry was deleted between index and query; drop it.
    hits.push({
      score: d.score,
      entry,
      chunk: {
        id: d.id,
        text: d.text,
        chunkIndex: Number(d.metadata.chunkIndex ?? 0),
      },
    });
  }

  await prisma.auditLog.create({
    data: {
      action: "search.performed",
      payload: { topK, source: input.source ?? null, tag: input.tag ?? null, hitCount: hits.length },
    },
  });

  return hits;
}

export async function getEntry(id: string): Promise<Entry | null> {
  return prisma.entry.findUnique({ where: { id } });
}

export async function listRecent(limit: number): Promise<Entry[]> {
  const bounded = Math.min(Math.max(1, limit), 100);
  return prisma.entry.findMany({ orderBy: { createdAt: "desc" }, take: bounded });
}

function clampTopK(topK: number | undefined): number {
  if (topK === undefined || !Number.isFinite(topK)) return DEFAULT_TOP_K;
  return Math.min(Math.max(1, Math.floor(topK)), MAX_TOP_K);
}
