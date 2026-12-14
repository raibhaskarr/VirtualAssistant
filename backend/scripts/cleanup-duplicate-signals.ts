#!/usr/bin/env tsx
/**
 * One-off cleanup: remove duplicate Teams entries and their signals.
 *
 * Duplicates arise when the same group-chat conversation window is ingested
 * multiple times due to overlapping lookback windows producing different rootIds.
 *
 * Strategy:
 *  1. Load all Teams entries with metadata (threadId, messageIds, chatId, messageDate)
 *  2. Build a union-find over entries that share any message ID
 *  3. For each group, keep the entry with the most messages (or oldest as tiebreak)
 *  4. Delete signals + entries for duplicates
 *
 * Fallback for old entries without messageIds: group by chatId + 3-hour window
 * and keep the one with the most content.
 *
 * Usage (from backend/ directory):
 *   node --env-file=../.env --import tsx scripts/cleanup-duplicate-signals.ts
 *   node --env-file=../.env --import tsx scripts/cleanup-duplicate-signals.ts --dry-run
 */

import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient({ log: ["error"] });
const dryRun = process.argv.includes("--dry-run");

interface EntryRow {
  id: string;
  createdAt: Date;
  text: string;
  metadata: Record<string, unknown>;
  signalIds: string[];
}

// ── Union-Find ────────────────────────────────────────────────────────────────

class UnionFind {
  private parent = new Map<string, string>();

  find(x: string): string {
    if (!this.parent.has(x)) this.parent.set(x, x);
    if (this.parent.get(x) !== x) this.parent.set(x, this.find(this.parent.get(x)!));
    return this.parent.get(x)!;
  }

  union(a: string, b: string) {
    this.parent.set(this.find(a), this.find(b));
  }
}

async function main() {
  console.log(`Duplicate signal cleanup — dry-run: ${dryRun}\n`);

  const user = await prisma.user.findFirst({ where: { email: process.env["MCP_USER_EMAIL"]! } });
  if (!user) { console.error("User not found"); process.exit(1); }

  // Load all Teams entries
  const raw = await prisma.entry.findMany({
    where: { userId: user.id, tags: { has: "teams" } },
    select: {
      id: true,
      createdAt: true,
      text: true,
      metadata: true,
      signals: { select: { id: true } },
    },
    orderBy: { createdAt: "asc" },
  });

  const entries: EntryRow[] = raw.map((e) => ({
    id: e.id,
    createdAt: e.createdAt,
    text: e.text,
    metadata: (e.metadata ?? {}) as Record<string, unknown>,
    signalIds: e.signals.map((s) => s.id),
  }));

  console.log(`Total Teams entries: ${entries.length}`);

  // ── Strategy 1: union-find over shared message IDs ──────────────────────────

  const uf = new UnionFind();
  // Map: messageId → entryId (first entry that claimed it)
  const msgToEntry = new Map<string, string>();

  for (const e of entries) {
    const msgIds: string[] = [];
    const meta = e.metadata;

    // New format: messageIds array
    if (Array.isArray(meta["messageIds"])) {
      for (const id of meta["messageIds"]) if (typeof id === "string") msgIds.push(id);
    }
    // Legacy format: single threadId
    if (typeof meta["threadId"] === "string") msgIds.push(meta["threadId"]);

    for (const mid of msgIds) {
      if (msgToEntry.has(mid)) {
        uf.union(e.id, msgToEntry.get(mid)!);
      } else {
        msgToEntry.set(mid, e.id);
      }
    }
  }

  // ── Strategy 2: fallback grouping by chatId + 3-hour window ──────────────────
  // For entries with no message IDs at all, group by chatId + time bucket

  const WINDOW_MS = 3 * 60 * 60 * 1000;
  const chatWindowToEntry = new Map<string, string>();

  for (const e of entries) {
    const meta = e.metadata;
    const hasMessageIds = Array.isArray(meta["messageIds"]) || typeof meta["threadId"] === "string";
    if (hasMessageIds) continue; // already handled above

    const chatId = typeof meta["chatId"] === "string" ? meta["chatId"] : null;
    if (!chatId) continue;

    const msgDate = typeof meta["messageDate"] === "string" ? new Date(meta["messageDate"]) : e.createdAt;
    const bucket = Math.floor(msgDate.getTime() / WINDOW_MS);
    const key = `${chatId}:${bucket}`;

    if (chatWindowToEntry.has(key)) {
      uf.union(e.id, chatWindowToEntry.get(key)!);
    } else {
      chatWindowToEntry.set(key, e.id);
    }
  }

  // ── Build groups ──────────────────────────────────────────────────────────────

  const groups = new Map<string, EntryRow[]>();
  for (const e of entries) {
    const root = uf.find(e.id);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root)!.push(e);
  }

  const duplicateGroups = [...groups.values()].filter((g) => g.length > 1);
  console.log(`Duplicate groups found: ${duplicateGroups.length}`);

  let totalDeletedEntries = 0;
  let totalDeletedSignals = 0;

  for (const group of duplicateGroups) {
    // Keep the entry with the most text (longest = most messages captured), oldest as tiebreak
    const sorted = [...group].sort((a, b) =>
      b.text.length - a.text.length || a.createdAt.getTime() - b.createdAt.getTime()
    );
    const keep = sorted[0];
    const remove = sorted.slice(1);

    const chatLabel = typeof keep.metadata["chatLabel"] === "string" ? keep.metadata["chatLabel"] : "unknown chat";
    console.log(`\nGroup — "${chatLabel}" (${group.length} entries, keeping ${keep.id.slice(0, 8)})`);
    for (const e of remove) {
      console.log(`  DELETE ${e.id.slice(0, 8)} (${e.createdAt.toISOString().slice(0, 16)}, ${e.signalIds.length} signals, ${e.text.length} chars)`);
    }

    if (!dryRun) {
      const signalIdsToDelete = remove.flatMap((e) => e.signalIds);
      if (signalIdsToDelete.length > 0) {
        await prisma.signal.deleteMany({ where: { id: { in: signalIdsToDelete } } });
      }
      await prisma.entry.deleteMany({ where: { id: { in: remove.map((e) => e.id) } } });
    }

    totalDeletedEntries += remove.length;
    totalDeletedSignals += remove.reduce((s, e) => s + e.signalIds.length, 0);
  }

  console.log(`\n${"═".repeat(50)}`);
  console.log(`${dryRun ? "[DRY RUN] Would delete" : "Deleted"}: ${totalDeletedEntries} entries, ${totalDeletedSignals} signals`);

  await prisma.$disconnect();
}

main().catch((err) => { console.error(err); prisma.$disconnect().finally(() => process.exit(1)); });
