import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { EntrySource } from "@prisma/client";
import { UMAP } from "umap-js";
import { requireAuth } from "../../middleware/requireAuth";
import { captureEntry, getEntry, listRecent, search } from "./entries.service";
import { prisma } from "../../config/prisma";
import { pgPool } from "../../config/pgPool";
import { env } from "../../config/env";

export const entriesRouter = Router();

entriesRouter.use(requireAuth);

const CaptureBodySchema = z.object({
  text: z.string().min(1).max(100_000),
  title: z.string().max(500).optional(),
  source: z.nativeEnum(EntrySource),
  tags: z.array(z.string().min(1).max(64)).max(20).optional(),
  metadata: z.record(z.unknown()).optional(),
});

const SearchQuerySchema = z.object({
  q: z.string().min(1).max(2000),
  topK: z.coerce.number().int().positive().max(50).optional(),
  source: z.nativeEnum(EntrySource).optional(),
  tag: z.string().min(1).max(64).optional(),
});

const RecentQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).optional(),
});

entriesRouter.post("/entries", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = CaptureBodySchema.parse(req.body);
    const entry = await captureEntry({ ...body, userId: req.user!.id });
    res.status(201).json({ entry });
  } catch (err) {
    next(err);
  }
});

entriesRouter.get("/entries/:id", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      return res.status(400).json({ error: "id must be a UUID." });
    }
    const entry = await getEntry(id, req.user!.id);
    if (!entry) return res.status(404).json({ error: "Entry not found." });
    res.json({ entry });
  } catch (err) {
    next(err);
  }
});

entriesRouter.get("/entries", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { limit } = RecentQuerySchema.parse(req.query);
    const entries = await listRecent(limit ?? 20, req.user!.id);
    res.json({ entries });
  } catch (err) {
    next(err);
  }
});

// Mind-map data: signals grouped by topic with their entries.
// Also returns uncategorized entries (those with no signals).
entriesRouter.get("/mindmap-data", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;

    const entrySelect = {
      id: true,
      title: true,
      text: true,
      tags: true,
      source: true,
      createdAt: true,
      updatedAt: true,
    } as const;

    // Fetch all signals with their linked entries
    const signals = await prisma.signal.findMany({
      where: { userId },
      select: {
        topic: true,
        confidence: true,
        urgency: true,
        notes: true,
        entryId: true,
        entry: { select: entrySelect },
      },
      orderBy: { confidence: "desc" },
    });

    // Group by topic; keep the highest-confidence signal per (topic, entry) pair
    const topicMap = new Map<string, Map<string, {
      entry: typeof signals[0]["entry"];
      confidence: number;
      urgency: number;
    }>>();

    for (const sig of signals) {
      if (!sig.entry) continue;
      if (!topicMap.has(sig.topic)) topicMap.set(sig.topic, new Map());
      const entriesForTopic = topicMap.get(sig.topic)!;
      const existing = entriesForTopic.get(sig.entryId);
      if (!existing || existing.confidence < sig.confidence) {
        entriesForTopic.set(sig.entryId, {
          entry: sig.entry,
          confidence: sig.confidence,
          urgency: sig.urgency,
        });
      }
    }

    const signalledEntryIds = new Set(signals.map((s) => s.entryId));

    // Uncategorized: entries with no signals (capped at 200 for payload size)
    const uncategorizedRaw = await prisma.entry.findMany({
      where: { userId, id: { notIn: [...signalledEntryIds] } },
      select: entrySelect,
      orderBy: { createdAt: "desc" },
      take: 200,
    });

    const topics = [...topicMap.entries()]
      .map(([name, entryMap]) => ({
        name,
        entryCount: entryMap.size,
        entries: [...entryMap.values()]
          .sort((a, b) => b.confidence - a.confidence)
          .slice(0, 50) // top 50 per topic for payload size
          .map(({ entry, confidence, urgency }) => ({
            id: entry!.id,
            title: entry!.title,
            text: entry!.text.slice(0, 300), // truncate for payload
            tags: entry!.tags,
            source: entry!.source,
            createdAt: entry!.createdAt,
            confidence,
            urgency,
          })),
      }))
      .sort((a, b) => b.entryCount - a.entryCount);

    const uncategorized = uncategorizedRaw.map((e) => ({
      id: e.id,
      title: e.title,
      text: e.text.slice(0, 300),
      tags: e.tags,
      source: e.source,
      createdAt: e.createdAt,
      confidence: 0,
      urgency: 0,
    }));

    res.json({
      topics,
      uncategorized: { entryCount: uncategorized.length, entries: uncategorized.slice(0, 50) },
      totalEntries: signalledEntryIds.size + uncategorized.length,
    });
  } catch (err) {
    next(err);
  }
});

// Embedding-based mind map: UMAP projection of va_chunks vectors → 2D scatter positions.
// Caps at 500 entries for UMAP performance; deduplicates to one chunk per entry.
entriesRouter.get("/mindmap-data/embeddings", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.id;
    const table = env.VA_VECTOR_TABLE;

    // One representative chunk per entry (first by id), limit 500
    const chunkRows = await pgPool.query<{ entry_id: string; embedding_text: string }>(
      `SELECT entry_id, embedding_text FROM (
         SELECT
           metadata->>'entryId' AS entry_id,
           embedding::text        AS embedding_text,
           ROW_NUMBER() OVER (PARTITION BY metadata->>'entryId' ORDER BY id) AS rn
         FROM "${table}"
         WHERE metadata->>'userId' = $1
           AND embedding IS NOT NULL
       ) sub
       WHERE rn = 1
       LIMIT 500`,
      [userId],
    );

    if (chunkRows.rows.length < 2) {
      return res.json({ points: [], totalChunks: chunkRows.rows.length });
    }

    // Parse pgvector text format "[0.1,0.2,...]" → number[]
    const vectors = chunkRows.rows.map((r) => JSON.parse(r.embedding_text) as number[]);
    const entryIds = chunkRows.rows.map((r) => r.entry_id);

    const nNeighbors = Math.min(15, vectors.length - 1);
    const umap = new UMAP({ nComponents: 2, nNeighbors, minDist: 0.1 });
    const embedding2d = await umap.fitAsync(vectors);

    // Fetch entry metadata in one query
    const entries = await prisma.entry.findMany({
      where: { id: { in: entryIds }, userId },
      select: { id: true, title: true, text: true, tags: true, source: true, createdAt: true },
    });
    const entryMap = new Map(entries.map((e) => [e.id, e]));

    // Fetch highest-confidence signal topic per entry
    const signals = await prisma.signal.findMany({
      where: { userId, entryId: { in: entryIds } },
      select: { entryId: true, topic: true, confidence: true },
      orderBy: { confidence: "desc" },
    });
    const topicMap = new Map<string, string>();
    for (const sig of signals) {
      if (!topicMap.has(sig.entryId)) topicMap.set(sig.entryId, sig.topic);
    }

    const points = entryIds.map((entryId, i) => {
      const entry = entryMap.get(entryId);
      const [x, y] = embedding2d[i] ?? [0, 0];
      return {
        id: entryId,
        x,
        y,
        title: entry?.title ?? null,
        text: entry ? entry.text.slice(0, 300) : "",
        tags: entry?.tags ?? [],
        source: entry?.source ?? null,
        createdAt: entry?.createdAt ?? null,
        topic: topicMap.get(entryId) ?? null,
      };
    });

    res.json({ points, totalChunks: chunkRows.rows.length });
  } catch (err) {
    next(err);
  }
});

entriesRouter.get("/search", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const query = SearchQuerySchema.parse(req.query);
    const hits = await search({
      query: query.q,
      topK: query.topK,
      source: query.source,
      tag: query.tag,
      userId: req.user!.id,
    });
    res.json({ query: query.q, hits });
  } catch (err) {
    next(err);
  }
});
