import type { Ticket, TicketIssueType, TicketStatus, TicketPriority, Signal, Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma";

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
  return prisma.ticket.create({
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
    },
  });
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
        include: { signal: { select: { topic: true, confidence: true, urgency: true, createdAt: true } } },
      },
      comments: { orderBy: { createdAt: "asc" } },
    },
  });
}

export async function findOrCreateOpenTicket(userId: string, title: string): Promise<Ticket> {
  const existing = await prisma.ticket.findFirst({
    where: { userId, title, status: { in: ["OPEN", "IN_PROGRESS"] } },
  });
  if (existing) return existing;
  return createTicket({ userId, title });
}

export async function linkSignalToTicket(ticketId: string, signalId: string) {
  return prisma.ticketSignal.upsert({
    where: { ticketId_signalId: { ticketId, signalId } },
    create: { ticketId, signalId },
    update: {},
  });
}

export interface ListSignalsInput {
  userId: string;
  processed?: boolean;
  source?: string;
  from?: Date;
  to?: Date;
  limit?: number;
}

export async function listSignals(input: ListSignalsInput): Promise<(Signal & { entry: { tags: string[]; createdAt: Date; title: string | null } | null })[]> {
  return prisma.signal.findMany({
    where: {
      userId: input.userId,
      ...(input.processed !== undefined ? { processed: input.processed } : {}),
      ...(input.source ? { metadata: { path: ["source"], equals: input.source } } : {}),
      ...(input.from || input.to ? {
        createdAt: {
          ...(input.from ? { gte: input.from } : {}),
          ...(input.to ? { lte: input.to } : {}),
        },
      } : {}),
    },
    orderBy: [{ createdAt: "desc" }],
    take: input.limit ?? 200,
    include: { entry: { select: { tags: true, createdAt: true, title: true } } },
  });
}
