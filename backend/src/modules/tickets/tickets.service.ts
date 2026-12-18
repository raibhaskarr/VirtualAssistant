import type { Ticket, TicketIssueType, TicketStatus, TicketPriority, Signal, Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { getAnthropicToken } from "../../lib/anthropic-token";

export interface CreateTicketInput {
  userId: string;
  issueType?: TicketIssueType;
  title: string;
  body?: string;
  labels?: string[];
  milestone?: string;
  assigneeEmails?: string[];
  priority?: TicketPriority;
  linkedBranch?: string;
  estimatePoints?: number;
  repoPath?: string;
  metadata?: Record<string, unknown>;
}

export interface ListTicketsInput {
  userId: string;
  issueType?: TicketIssueType;
  status?: TicketStatus;
  assigneeEmail?: string;
  label?: string;
  limit?: number;
}

export interface UpdateTicketInput {
  status?: TicketStatus;
  priority?: TicketPriority;
  assigneeEmails?: string[];
  linkedPrUrl?: string | null;
  linkedBranch?: string | null;
  labels?: string[];
  milestone?: string | null;
  estimatePoints?: number | null;
  body?: string | null;
}

async function nextNumber(userId: string): Promise<number> {
  const last = await prisma.ticket.findFirst({
    where: { userId },
    orderBy: { number: "desc" },
    select: { number: true },
  });
  return (last?.number ?? 0) + 1;
}

export async function createTicket(input: CreateTicketInput): Promise<Ticket> {
  const number = await nextNumber(input.userId);
  const ticket = await prisma.ticket.create({
    data: {
      number,
      userId: input.userId,
      issueType: input.issueType ?? "TASK",
      title: input.title,
      body: input.body ?? null,
      labels: input.labels ?? [],
      milestone: input.milestone ?? null,
      assigneeEmails: input.assigneeEmails ?? [],
      priority: input.priority ?? "MEDIUM",
      linkedBranch: input.linkedBranch ?? null,
      estimatePoints: input.estimatePoints ?? null,
      repoPath: input.repoPath ?? null,
    },
  });

  // Auto-create a QUEUED agent task when the ticket has a repo and description.
  if (input.repoPath && input.body?.trim()) {
    const { queueAgentTaskForTicket } = await import("../agent/agent.service");
    await queueAgentTaskForTicket(ticket, input.repoPath).catch((err) => {
      console.error("Failed to queue agent task for ticket", ticket.id, err);
    });
  }

  return ticket;
}

export async function listTickets(input: ListTicketsInput): Promise<Ticket[]> {
  const where: Prisma.TicketWhereInput = {
    userId: input.userId,
    ...(input.issueType ? { issueType: input.issueType } : {}),
    ...(input.status ? { status: input.status } : { status: { not: "CLOSED" } }),
    ...(input.assigneeEmail ? { assigneeEmails: { has: input.assigneeEmail } } : {}),
    ...(input.label ? { labels: { has: input.label } } : {}),
  };
  return prisma.ticket.findMany({
    where,
    orderBy: [{ priority: "desc" }, { createdAt: "desc" }],
    take: input.limit ?? 50,
  });
}

export async function updateTicket(ticketId: string, input: UpdateTicketInput): Promise<Ticket> {
  return prisma.ticket.update({
    where: { id: ticketId },
    data: {
      ...input,
      closedAt: input.status === "CLOSED" ? new Date() : undefined,
    },
  });
}

export async function addComment(
  ticketId: string,
  author: string,
  text: string,
  metadata?: Record<string, unknown>,
) {
  return prisma.ticketComment.create({
    data: { ticketId, author, text, metadata: (metadata ?? {}) as Prisma.InputJsonValue },
  });
}

export async function getTicket(ticketId: string) {
  return prisma.ticket.findUnique({
    where: { id: ticketId },
    include: {
      signals: {
        select: { id: true, topic: true, confidence: true, urgency: true, createdAt: true },
      },
      comments: { orderBy: { createdAt: "asc" } },
    },
  });
}

export interface ListSignalsInput {
  userId: string;
  ticketed?: boolean;
  source?: string;
  from?: Date;
  to?: Date;
  limit?: number;
}

export async function listSignals(input: ListSignalsInput): Promise<(Signal & { entry: { tags: string[]; createdAt: Date; title: string | null } | null })[]> {
  return prisma.signal.findMany({
    where: {
      userId: input.userId,
      ...(input.ticketed === true  ? { ticketId: { not: null } } : {}),
      ...(input.ticketed === false ? { ticketId: null }          : {}),
      ...(input.source ? { metadata: { path: ["source"], equals: input.source } } : {}),
      ...(input.from || input.to ? {
        createdAt: {
          ...(input.from ? { gte: input.from } : {}),
          ...(input.to   ? { lte: input.to }   : {}),
        },
      } : {}),
    },
    orderBy: [{ createdAt: "desc" }],
    take: input.limit ?? 200,
    include: { entry: { select: { tags: true, createdAt: true, title: true } } },
  });
}

export async function updateSignalNotes(signalId: string, userId: string, notes: string | null): Promise<Signal> {
  return prisma.signal.update({
    where: { id: signalId, userId },
    data: { notes },
  });
}

export async function attachSignalToTicket(signalId: string, ticketId: string, userId: string): Promise<Signal> {
  return prisma.signal.update({
    where: { id: signalId, userId },
    data: { ticketId },
  });
}

export interface SignalGroup {
  title: string;
  description: string;
  signalIds: string[];
}

export async function suggestSignalGrouping(signalIds: string[], userId: string): Promise<SignalGroup[]> {
  if (signalIds.length === 0) return [];

  const signals = await prisma.signal.findMany({
    where: { id: { in: signalIds }, userId },
    include: { entry: { select: { title: true, text: true, tags: true, createdAt: true } } },
    orderBy: { createdAt: "desc" },
  });

  if (signals.length === 0) return [];

  const signalText = signals.map((s, i) =>
    `[${i + 1}] id=${s.id} topic="${s.topic}" confidence=${s.confidence.toFixed(2)} urgency=${s.urgency.toFixed(2)}` +
    (s.notes ? ` notes="${s.notes}"` : "") +
    (s.entry ? ` entry_title="${s.entry.title ?? ""}" tags=${JSON.stringify(s.entry.tags)}` : "")
  ).join("\n");

  const systemPrompt =
    `You are a product manager assistant. Given a list of signals (observations/issues), ` +
    `cluster them into logical ticket groups. Each group should represent a coherent unit of work. ` +
    `Return ONLY valid JSON — an array of objects with keys: title (string), description (string), signalIds (array of UUIDs). ` +
    `Use the exact signal id values provided. Do not include markdown fences.`;

  const userPrompt =
    `Signals to group:\n${signalText}\n\n` +
    `Return a JSON array of groups. Each group: { "title": "...", "description": "...", "signalIds": ["<uuid>", ...] }`;

  const apiKey = await getAnthropicToken();
  if (!apiKey) throw Object.assign(new Error("ANTHROPIC_API_KEY not configured"), { statusCode: 500 });

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "claude-3-5-haiku-20241022",
      max_tokens: 2048,
      system: systemPrompt,
      messages: [{ role: "user", content: userPrompt }],
    }),
  });

  if (!res.ok) {
    const err = await res.text();
    throw Object.assign(new Error(`AI API error ${res.status}: ${err.slice(0, 200)}`), { statusCode: 502 });
  }

  const data = (await res.json()) as { content: Array<{ text: string }> };
  const reply = data.content[0]?.text?.trim() ?? "[]";

  try {
    const groups = JSON.parse(reply) as SignalGroup[];
    if (!Array.isArray(groups)) return [];
    return groups.filter(
      (g) => typeof g.title === "string" && typeof g.description === "string" && Array.isArray(g.signalIds)
    );
  } catch {
    return [];
  }
}
