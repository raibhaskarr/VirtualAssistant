#!/usr/bin/env tsx
/**
 * Re-index entries that exist in the DB but have no chunks in va_chunks.
 * Run after creating the va_chunks table on a fresh DB.
 *
 * Usage (from backend/ directory):
 *   node --env-file=../.env --import tsx scripts/reindex-entries.ts [--batch <n>] [--dry-run]
 */

import { PrismaClient } from "@prisma/client";
import { rag } from "../src/modules/entries/ai.service";

const prisma = new PrismaClient({ log: ["error"] });

const argv = process.argv.slice(2);
const dryRun = argv.includes("--dry-run");
const batchSize = Number(argv[argv.indexOf("--batch") + 1] ?? 20) || 20;

async function main() {
  // Find entry IDs already in va_chunks
  const { rows } = await (prisma as unknown as { $queryRaw: (q: TemplateStringsArray) => Promise<{ entry_id: string }[]> })
    .$queryRaw`SELECT DISTINCT metadata->>'entryId' AS entry_id FROM va_chunks WHERE metadata->>'entryId' IS NOT NULL`;

  const indexed = new Set(rows.map((r) => r.entry_id));
  console.log(`Already indexed: ${indexed.size} entries`);

  const all = await prisma.entry.findMany({ select: { id: true, text: true, source: true, tags: true, userId: true } });
  const toIndex = all.filter((e) => !indexed.has(e.id));
  console.log(`To index: ${toIndex.length} entries`);

  if (dryRun) { console.log("Dry run — exiting"); await prisma.$disconnect(); return; }

  let done = 0;
  for (let i = 0; i < toIndex.length; i += batchSize) {
    const batch = toIndex.slice(i, i + batchSize);
    try {
      await rag.index(batch.map((e) => ({
        id: e.id,
        text: e.text,
        metadata: { entryId: e.id, source: e.source, tags: e.tags, userId: e.userId },
      })));
      done += batch.length;
      process.stdout.write(`\r  Indexed ${done}/${toIndex.length}`);
    } catch (err) {
      console.error(`\n  batch ${i}–${i + batchSize} failed:`, (err as Error).message);
    }
  }

  console.log(`\nDone. ${done} entries indexed.`);
  await prisma.$disconnect();
}

main().catch((err) => { console.error(err); prisma.$disconnect().finally(() => process.exit(1)); });
