import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { EntrySource } from "@prisma/client";
import { requireAuth } from "../../middleware/requireAuth";
import { captureEntry, getEntry, listRecent, search } from "./entries.service";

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
