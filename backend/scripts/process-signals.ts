#!/usr/bin/env tsx
/**
 * Signal processor: reads recent entries, uses Claude to extract topics and
 * urgency signals, clusters related signals, and auto-creates tickets when
 * confidence is high enough.
 *
 * Usage (from backend/ directory):
 *   node --env-file=../.env --import tsx scripts/process-signals.ts [options]
 *
 * Options:
 *   --since <date>       Only process entries created after this date (default: 2 days ago)
 *   --dry-run            Print signals + tickets without writing to DB
 *   --confidence <0-1>   Ticket creation threshold (default: 0.7)
 *   --min-signals <n>    Min signals on same topic to auto-create ticket (default: 2)
 *
 * Required env:
 *   DATABASE_URL, MCP_USER_EMAIL, ANTHROPIC_API_KEY
 */

import Anthropic from "@anthropic-ai/sdk";
import { PrismaClient } from "@prisma/client";
import { findOrCreateOpenTicket, linkSignalToTicket } from "../src/modules/tickets/tickets.service";

const prisma = new PrismaClient({ log: ["error"] });
const anthropic = new Anthropic({ apiKey: process.env["ANTHROPIC_API_KEY"]! });

const argv = process.argv.slice(2);
function flagValue(flag: string, def?: string) {
  const idx = argv.indexOf(flag);
  return idx !== -1 && argv[idx + 1] ? argv[idx + 1] : def;
}

const dryRun = argv.includes("--dry-run");
const confidenceThreshold = Number(flagValue("--confidence", "0.7"));
const minSignals = Number(flagValue("--min-signals", "2"));
const sinceDate = new Date(flagValue("--since") ?? Date.now() - 2 * 24 * 60 * 60 * 1000);
const limitEntries = flagValue("--limit") ? Number(flagValue("--limit")) : undefined;
const MCP_EMAIL = process.env["MCP_USER_EMAIL"]!;

if (!process.env["ANTHROPIC_API_KEY"]) {
  console.error("Missing: ANTHROPIC_API_KEY");
  process.exit(1);
}

interface ExtractedSignal {
  topic: string;
  confidence: number;
  urgency: number;
  summary: string;
}

async function extractSignals(entryText: string, _entryId: string): Promise<ExtractedSignal[]> {
  // Truncate very long entries
  const text = entryText.length > 3000 ? entryText.slice(0, 3000) + "\n[truncated]" : entryText;

  const response = await anthropic.messages.create({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 512,
    system: `You are a signal extractor for a software engineering operations platform.
Extract work signals from the given content. A signal represents activity around a named feature, system, or issue.

Return a JSON array (may be empty). Each item:
{
  "topic": "canonical feature/system name e.g. 'ORMS Corporate Actions', 'Investec FIX', 'MT5 Integration', 'ORMS Dividends'",
  "confidence": 0.0-1.0,
  "urgency": 0.0-1.0,
  "summary": "one sentence: what is happening on this topic"
}

Rules:
- For git commits: extract the component/feature being changed (confidence 0.6-0.8)
- For bug reports or incidents: high confidence (0.8-1.0), urgency based on severity
- For client discussions or requests: confidence 0.7-0.9
- For general chat/scheduling/HR/personal talk: return []
- topic must be <= 60 chars, title-case, specific (not generic like "Bug Fix")
- urgency: 1.0 = production down, 0.7 = client-reported issue, 0.3 = active dev, 0.1 = background
- Return raw JSON array only, no markdown fences`,
    messages: [{ role: "user", content: text }],
  });

  let raw = response.content[0]?.type === "text" ? response.content[0].text.trim() : "[]";
  // Strip markdown code fences if present
  raw = raw.replace(/^```(?:json)?\n?/, "").replace(/\n?```$/, "").trim();
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function main() {
  const user = await prisma.user.findUnique({ where: { email: MCP_EMAIL } });
  if (!user) { console.error(`No user: ${MCP_EMAIL}`); process.exit(1); }

  console.log(`Signal processor — user: ${user.email}`);
  console.log(`Since: ${sinceDate.toISOString().slice(0, 10)}, dry-run: ${dryRun}`);
  console.log(`Ticket threshold: confidence >= ${confidenceThreshold}, min ${minSignals} signals\n`);

  // Find entries that don't have signals yet, in the lookback window
  const entries = await prisma.entry.findMany({
    where: {
      userId: user.id,
      createdAt: { gte: sinceDate },
      signals: { none: {} },
      // Skip short entries and previously-generated report entries
      NOT: { tags: { hasSome: ["signal-processed"] } },
    },
    orderBy: { createdAt: "asc" },
    take: limitEntries,
    select: { id: true, text: true, title: true, tags: true, source: true, createdAt: true },
  });

  console.log(`Entries to process: ${entries.length}`);

  let signalCount = 0;
  let skipped = 0;

  // Process each entry
  for (const entry of entries) {
    // Skip very short entries — unlikely to contain actionable signals
    if (entry.text.trim().length < 80) { skipped++; continue; }

    let signals: ExtractedSignal[] = [];
    try {
      signals = await extractSignals(entry.text, entry.id);
    } catch (err) {
      console.warn(`  [error] entry ${entry.id}: ${(err as Error).message}`);
      continue;
    }

    if (signals.length === 0) {
      // Mark as processed so we don't re-examine it
      if (!dryRun) {
        await prisma.entry.update({
          where: { id: entry.id },
          data: { tags: { push: "signal-processed" } },
        });
      }
      continue;
    }

    const entryLabel = `[${entry.source}] ${entry.title ?? entry.id.slice(0, 8)} (${entry.createdAt.toISOString().slice(0, 10)})`;
    console.log(`\n${entryLabel}`);

    for (const sig of signals) {
      console.log(`  → ${sig.topic} [conf:${sig.confidence.toFixed(2)} urg:${sig.urgency.toFixed(2)}] ${sig.summary}`);
      signalCount++;

      if (!dryRun) {
        await prisma.signal.create({
          data: {
            userId: user.id,
            entryId: entry.id,
            topic: sig.topic,
            confidence: sig.confidence,
            urgency: sig.urgency,
            metadata: { summary: sig.summary } as never,
          },
        });
      }
    }

    if (!dryRun) {
      await prisma.entry.update({
        where: { id: entry.id },
        data: { tags: { push: "signal-processed" } },
      });
    }

    // Brief pause to avoid Claude rate limits
    await new Promise((r) => setTimeout(r, 200));
  }

  console.log(`\nSignals extracted: ${signalCount}, entries skipped (too short): ${skipped}`);

  // ── Cluster signals → auto-create tickets ───────────────────────────────────

  if (dryRun) {
    console.log("\n[dry-run] Skipping ticket creation phase");
    await prisma.$disconnect();
    return;
  }

  // Find unprocessed signals grouped by topic
  const unprocessed = await prisma.signal.findMany({
    where: { userId: user.id, processed: false },
    orderBy: { createdAt: "asc" },
  });

  // Group by normalized topic
  const byTopic = new Map<string, typeof unprocessed>();
  for (const sig of unprocessed) {
    const key = sig.topic.toLowerCase().trim();
    if (!byTopic.has(key)) byTopic.set(key, []);
    byTopic.get(key)!.push(sig);
  }

  let ticketsCreated = 0;
  let signalsLinked = 0;

  for (const [, group] of byTopic) {
    const avgConf = group.reduce((s, g) => s + g.confidence, 0) / group.length;
    const maxUrgency = Math.max(...group.map((g) => g.urgency));
    const representativeTopic = group[0].topic;

    // Auto-create ticket if threshold met
    if (avgConf >= confidenceThreshold && group.length >= minSignals) {
      const ticket = await findOrCreateOpenTicket(user.id, representativeTopic);
      const isNew = ticket.createdAt.getTime() > Date.now() - 5000;

      if (isNew) {
        console.log(`  [ticket] #${ticket.number} created: "${representativeTopic}" (${group.length} signals, conf ${avgConf.toFixed(2)}, urgency ${maxUrgency.toFixed(2)})`);
        ticketsCreated++;
      }

      for (const sig of group) {
        await linkSignalToTicket(ticket.id, sig.id);
        signalsLinked++;
      }
    }

    // Mark all as processed regardless (even if below threshold)
    await prisma.signal.updateMany({
      where: { id: { in: group.map((g) => g.id) } },
      data: { processed: true },
    });
  }

  console.log(`\nTickets created: ${ticketsCreated}, Signals linked: ${signalsLinked}`);
  console.log(`\n${"═".repeat(50)}`);
  console.log("Signal processing complete.");

  await prisma.$disconnect();
}

main().catch((err) => { console.error(err); prisma.$disconnect().finally(() => process.exit(1)); });
