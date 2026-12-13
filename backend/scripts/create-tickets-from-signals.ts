#!/usr/bin/env tsx
/**
 * Cluster unprocessed signals and auto-create tickets for topics above threshold.
 * Run this after process-signals.ts has extracted signals.
 *
 * Usage:
 *   node --env-file=../.env --import tsx scripts/create-tickets-from-signals.ts [options]
 *
 * Options:
 *   --confidence <0-1>   Min avg confidence to create ticket (default: 0.70)
 *   --min-signals <n>    Min signals on topic (default: 2)
 *   --dry-run            Preview without writing
 */

import { PrismaClient } from "@prisma/client";
import { findOrCreateOpenTicket, linkSignalToTicket } from "../src/modules/tickets/tickets.service";

const prisma = new PrismaClient({ log: ["error"] });

const argv = process.argv.slice(2);
function flagValue(flag: string, def: string) {
  const idx = argv.indexOf(flag);
  return idx !== -1 && argv[idx + 1] ? argv[idx + 1] : def;
}

const dryRun = argv.includes("--dry-run");
const confidenceThreshold = Number(flagValue("--confidence", "0.70"));
const minSignals = Number(flagValue("--min-signals", "2"));
const MCP_EMAIL = process.env["MCP_USER_EMAIL"]!;

async function main() {
  const user = await prisma.user.findUnique({ where: { email: MCP_EMAIL } });
  if (!user) { console.error(`No user: ${MCP_EMAIL}`); process.exit(1); }

  console.log(`Ticket creation from signals`);
  console.log(`Threshold: confidence >= ${confidenceThreshold}, min ${minSignals} signals, dry-run: ${dryRun}\n`);

  const unprocessed = await prisma.signal.findMany({
    where: { userId: user.id, processed: false },
    orderBy: { createdAt: "asc" },
  });

  console.log(`Unprocessed signals: ${unprocessed.length}`);

  // Group by normalised topic
  const byTopic = new Map<string, typeof unprocessed>();
  for (const sig of unprocessed) {
    const key = sig.topic.toLowerCase().trim();
    if (!byTopic.has(key)) byTopic.set(key, []);
    byTopic.get(key)!.push(sig);
  }

  console.log(`Unique topics: ${byTopic.size}\n`);

  let ticketsCreated = 0;
  let ticketsLinked = 0;
  let signalsLinked = 0;
  let belowThreshold = 0;

  for (const [, group] of byTopic) {
    const avgConf = group.reduce((s, g) => s + g.confidence, 0) / group.length;
    const maxUrgency = Math.max(...group.map((g) => g.urgency));
    const representativeTopic = group[0].topic;
    const meetsThreshold = avgConf >= confidenceThreshold && group.length >= minSignals;

    if (!meetsThreshold) { belowThreshold++; continue; }

    const priority = maxUrgency >= 0.8 ? "HIGH" : maxUrgency >= 0.5 ? "MEDIUM" : "LOW";

    if (dryRun) {
      console.log(`  [would create] "${representativeTopic}" — ${group.length} signals, conf ${avgConf.toFixed(2)}, urgency ${maxUrgency.toFixed(2)} → priority ${priority}`);
      ticketsCreated++;
      continue;
    }

    const ticket = await findOrCreateOpenTicket(user.id, representativeTopic);
    const isNew = ticket.createdAt.getTime() > Date.now() - 5000;

    if (isNew) {
      // Set priority based on urgency
      await prisma.ticket.update({
        where: { id: ticket.id },
        data: { priority },
      });
      console.log(`  #${ticket.number} [${priority}] "${representativeTopic}" — ${group.length} signals, conf ${avgConf.toFixed(2)}, urg ${maxUrgency.toFixed(2)}`);
      ticketsCreated++;
    } else {
      console.log(`  #${ticket.number} (existing) "${representativeTopic}" — linking ${group.length} new signals`);
      ticketsLinked++;
    }

    for (const sig of group) {
      await linkSignalToTicket(ticket.id, sig.id);
      signalsLinked++;
    }

    // Mark signals as processed
    await prisma.signal.updateMany({
      where: { id: { in: group.map((g) => g.id) } },
      data: { processed: true },
    });
  }

  console.log(`\n${"═".repeat(50)}`);
  console.log(`Tickets created: ${ticketsCreated}, linked to existing: ${ticketsLinked}`);
  console.log(`Signals linked: ${signalsLinked}`);
  console.log(`Topics below threshold (< ${minSignals} signals or conf < ${confidenceThreshold}): ${belowThreshold}`);

  await prisma.$disconnect();
}

main().catch((err) => { console.error(err); prisma.$disconnect().finally(() => process.exit(1)); });
