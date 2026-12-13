import type { TodoItem, TodoSource, Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma";

export interface CreateTodoInput {
  userId: string;
  title: string;
  notes?: string;
  assigneeEmail?: string;
  dueDate?: Date;
  source?: TodoSource;
  standupDate?: Date;
  metadata?: Record<string, unknown>;
}

export interface ListTodosInput {
  userId: string;
  done?: boolean;
  assigneeEmail?: string;
  standupDate?: Date;
  limit?: number;
}

export async function createTodo(input: CreateTodoInput): Promise<TodoItem> {
  return prisma.todoItem.create({
    data: {
      userId: input.userId,
      title: input.title,
      notes: input.notes ?? null,
      assigneeEmail: input.assigneeEmail ?? null,
      dueDate: input.dueDate ?? null,
      source: input.source ?? "MANUAL",
      standupDate: input.standupDate ?? null,
      metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
    },
  });
}

export async function listTodos(input: ListTodosInput): Promise<TodoItem[]> {
  return prisma.todoItem.findMany({
    where: {
      userId: input.userId,
      ...(input.done !== undefined ? { done: input.done } : { done: false }),
      ...(input.assigneeEmail ? { assigneeEmail: input.assigneeEmail } : {}),
      ...(input.standupDate ? { standupDate: input.standupDate } : {}),
    },
    orderBy: [{ dueDate: "asc" }, { createdAt: "asc" }],
    take: input.limit ?? 100,
  });
}

export async function markTodoDone(todoId: string): Promise<TodoItem> {
  return prisma.todoItem.update({
    where: { id: todoId },
    data: { done: true, doneAt: new Date() },
  });
}

export async function getTodosForStandup(userId: string, standupDate: Date): Promise<TodoItem[]> {
  // Returns todos created from yesterday's standup that are still open
  const start = new Date(standupDate);
  start.setHours(0, 0, 0, 0);
  const end = new Date(standupDate);
  end.setHours(23, 59, 59, 999);
  return prisma.todoItem.findMany({
    where: {
      userId,
      source: "STANDUP",
      standupDate: { gte: start, lte: end },
    },
    orderBy: [{ assigneeEmail: "asc" }, { createdAt: "asc" }],
  });
}
