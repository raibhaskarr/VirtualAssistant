#!/usr/bin/env tsx
/**
 * Parse standup transcripts → extract task assignments → create TodoItems.
 * Run daily after transcripts are ingested. Surfaced in next standup via MCP.
 *
 * Usage (from backend/ directory):
 *   node --env-file=../.env --import tsx scripts/parse-standup.ts [options]
 *
 * Options:
 *   --since <date>   Only look at transcripts since this date (default: 2 days ago)
 *   --dry-run        Print without writing to DB
 *
 * Required env:
 *   DATABASE_URL, MCP_USER_EMAIL, ANTHROPIC_API_KEY
 */

import Anthropic from "@anthropic-ai/sdk";
import { PrismaClient } from "@prisma/client";
import { createTodo } from "../src/modules/tickets/todos.service";

const prisma = new PrismaClient({ log: ["error"] });
const anthropic = new Anthropic({ apiKey: process.env["ANTHROPIC_API_KEY"]! });

const argv = process.argv.slice(2);
function flagValue(flag: string, def?: string) {
  const idx = argv.indexOf(flag);
  return idx !== -1 && argv[idx + 1] ? argv[idx + 1] : def;
}

const dryRun = argv.includes("--dry-run");
const sinceDate = new Date(flagValue("--since") ?? Date.now() - 2 * 24 * 60 * 60 * 1000);
const MCP_EMAIL = process.env["MCP_USER_EMAIL"]!;

if (!process.env["ANTHROPIC_API_KEY"]) {
  console.error("Missing: ANTHROPIC_API_KEY");
  process.exit(1);
}

interface TaskAssignment {
  person: string;
  task: string;
  dueHint?: string;
}

async function extractAssignments(transcriptText: string, meetingDate: string): Promise<TaskAssignment[]> {
  const text = transcriptText.length > 4000 ? transcriptText.slice(0, 4000) + "\n[truncated]" : transcriptText;

  const response = await anthropic.messages.create({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 1024,
    system: `You are a standup meeting analyst. Extract explicit task assignments from this meeting transcript.

A task assignment is when someone (explicitly or implicitly) commits to doing something, is assigned a task, or takes ownership of an action item.

Return JSON array. Each item:
{
  "person": "first name or display name of assignee",
  "task": "concise description of the task they are assigned/committed to",
  "dueHint": "optional — if a deadline is mentioned like 'by tomorrow' or 'by Friday'"
}

Rules:
- Only include clear commitments, not vague discussion
- "person" should be the actual person's name, not "I" or "we"
- If someone says "I will..." identify them from context (speaker labels in transcript)
- Skip tasks that are already marked done in the same meeting
- Return [] if no clear assignments
- Return raw JSON array only`,
    messages: [{
      role: "user",
      content: `Meeting date: ${meetingDate}\n\n${text}`,
    }],
  });

  let raw = response.content[0]?.type === "text" ? response.content[0].text.trim() : "[]";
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

  console.log(`Standup parser — user: ${user.email}`);
  console.log(`Since: ${sinceDate.toISOString().slice(0, 10)}, dry-run: ${dryRun}\n`);

  // Find transcript entries not yet standup-parsed
  const transcripts = await prisma.entry.findMany({
    where: {
      userId: user.id,
      createdAt: { gte: sinceDate },
      tags: { has: "transcript" },
      NOT: { tags: { has: "standup-parsed" } },
    },
    orderBy: { createdAt: "asc" },
    select: { id: true, text: true, title: true, metadata: true, createdAt: true },
  });

  console.log(`Transcripts to parse: ${transcripts.length}`);

  let totalTodos = 0;

  for (const transcript of transcripts) {
    const meta = transcript.metadata as Record<string, unknown>;
    const meetingDate = (meta["startDateTime"] as string | undefined)?.slice(0, 10)
      ?? transcript.createdAt.toISOString().slice(0, 10);

    console.log(`\n[${meetingDate}] ${transcript.title ?? "Untitled meeting"}`);

    let assignments: TaskAssignment[] = [];
    try {
      assignments = await extractAssignments(transcript.text, meetingDate);
    } catch (err) {
      console.warn(`  [error] ${(err as Error).message}`);
      continue;
    }

    if (assignments.length === 0) {
      console.log("  No task assignments found.");
    } else {
      for (const a of assignments) {
        console.log(`  → ${a.person}: ${a.task}${a.dueHint ? ` [due: ${a.dueHint}]` : ""}`);
        totalTodos++;

        if (!dryRun) {
          await createTodo({
            userId: user.id,
            title: a.task,
            assigneeEmail: a.person,
            source: "STANDUP",
            standupDate: new Date(meetingDate),
            metadata: {
              transcriptId: meta["transcriptId"],
              meetingSubject: transcript.title,
              dueHint: a.dueHint,
            },
          });
        }
      }
    }

    if (!dryRun) {
      await prisma.entry.update({
        where: { id: transcript.id },
        data: { tags: { push: "standup-parsed" } },
      });
    }

    await new Promise((r) => setTimeout(r, 300));
  }

  console.log(`\nTask assignments extracted: ${totalTodos}`);
  console.log(`\n${"═".repeat(50)}`);
  console.log("Standup parsing complete.");

  await prisma.$disconnect();
}

main().catch((err) => { console.error(err); prisma.$disconnect().finally(() => process.exit(1)); });
