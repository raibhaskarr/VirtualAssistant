import type { Entry, EntrySource, Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { logger } from "../../config/logger";
import { rag } from "./ai.service";

export interface CaptureEntryInput {
  text: string;
  title?: string;
  source: EntrySource;
  tags?: string[];
  metadata?: Record<string, unknown>;
  userId: string;
  createdAt?: Date;
}

export interface SearchInput {
  query: string;
  topK?: number;
  source?: EntrySource;
  tag?: string;
  userId: string;
}

export interface SearchHit {
  score: number;
  entry: Entry;
  chunk: {
    id: string;
    text: string;
    chunkIndex: number;
  };
}

const DEFAULT_TOP_K = 10;
const MAX_TOP_K = 50;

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
      userId: input.userId,
      ...(input.createdAt ? { createdAt: input.createdAt } : {}),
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
          userId: entry.userId,
        },
      },
    ]);
    logger.info({ entryId: entry.id, chunkCount: indexResults[0]?.chunkCount }, "entry captured + indexed");
  } catch (err) {
    logger.error({ entryId: entry.id, err }, "entry captured but indexing failed — chunks missing");
  }

  await prisma.auditLog.create({
    data: {
      action: "entry.captured",
      subjectId: entry.id,
      userId: input.userId,
      payload: { source: entry.source, tagCount: entry.tags.length },
    },
  });

  return entry;
}

export async function search(input: SearchInput): Promise<SearchHit[]> {
  const topK = clampTopK(input.topK);
  const filters: Record<string, unknown> = { userId: input.userId };
  if (input.source) filters.source = input.source;
  if (input.tag) filters.tags = [input.tag];

  const result = await rag.query({ text: input.query, topK, filters });

  const entryIds = [...new Set(result.documents.map((d) => String(d.metadata.entryId)).filter(Boolean))];
  const entries = await prisma.entry.findMany({ where: { id: { in: entryIds }, userId: input.userId } });
  const byId = new Map(entries.map((e) => [e.id, e]));

  const hits: SearchHit[] = [];
  for (const d of result.documents) {
    const entryId = String(d.metadata.entryId);
    const entry = byId.get(entryId);
    if (!entry) continue;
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
      userId: input.userId,
      payload: { topK, source: input.source ?? null, tag: input.tag ?? null, hitCount: hits.length },
    },
  });

  return hits;
}

export async function getEntry(id: string, userId: string): Promise<Entry | null> {
  return prisma.entry.findFirst({ where: { id, userId } });
}

export async function listRecent(limit: number, userId: string): Promise<Entry[]> {
  const bounded = Math.min(Math.max(1, limit), 100);
  return prisma.entry.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: bounded });
}

function clampTopK(topK: number | undefined): number {
  if (topK === undefined || !Number.isFinite(topK)) return DEFAULT_TOP_K;
  return Math.min(Math.max(1, Math.floor(topK)), MAX_TOP_K);
}
