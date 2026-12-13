#!/usr/bin/env tsx
/**
 * Rebuilds the vector embeddings table by re-indexing all entries.
 * Run this once after the va_chunks table is dropped/reset.
 *
 * Usage:
 *   node --env-file=../.env --import tsx scripts/reindex-all.ts [--batch 50] [--skip N]
 *
 * --skip N   Skip the first N entries (use to resume after a failure)
 */

import { PrismaClient } from "@prisma/client";
import { rag, ensureVectorSchema } from "../src/modules/entries/ai.service";

const prisma = new PrismaClient({ log: ["error"] });

const argv = process.argv.slice(2);
function flagValue(flag: string, def: string) {
  const idx = argv.indexOf(flag);
  return idx !== -1 && argv[idx + 1] ? argv[idx + 1] : def;
}

const batchSize = Number(flagValue("--batch", "50"));
const skipFirst = Number(flagValue("--skip", "0"));
const MAX_TEXT = 80_000; // safe Voyage token budget (~60K tokens)

async function main() {
  await ensureVectorSchema();

  const total = await prisma.entry.count();
  console.log(`Total entries: ${total}. Batch: ${batchSize}, skipping first: ${skipFirst}`);

  let offset = skipFirst;
  let done = 0;
  let skipped = 0;

  while (offset < total) {
    const entries = await prisma.entry.findMany({
      skip: offset,
      take: batchSize,
      orderBy: { createdAt: "asc" },
      select: { id: true, text: true, source: true, tags: true },
    });

    if (entries.length === 0) break;

    const docs = entries.map((e) => ({
      id: e.id,
      text: e.text.length > MAX_TEXT ? e.text.slice(0, MAX_TEXT) : e.text,
      metadata: { entryId: e.id, source: e.source, tags: e.tags },
    }));

    try {
      await rag.index(docs);
      done += docs.length;
    } catch {
      // Retry one-by-one to isolate bad entries
      for (const doc of docs) {
        try {
          await rag.index([doc]);
          done++;
        } catch {
          process.stdout.write(`\n  [skip] ${doc.id}\n`);
          skipped++;
        }
      }
    }

    offset += batchSize;
    process.stdout.write(`\r  ${skipFirst + done}/${total} indexed`);
    await new Promise((r) => setTimeout(r, 300));
  }

  console.log(`\nDone. ${done} indexed, ${skipped} skipped (too large or errored).`);
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  prisma.$disconnect().finally(() => process.exit(1));
});
