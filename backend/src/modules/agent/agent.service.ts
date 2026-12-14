import os from "node:os";
import path from "node:path";
import type { AgentTask, AgentRun } from "@prisma/client";
import {
  createClaudeCodeCli,
  createCodexCli,
  createGeminiCli,
  createWorktree,
  removeWorktree,
  pickUniqueWorktreePath,
} from "@pravnix/ai-node";
import { prisma } from "../../config/prisma";
import { logger } from "../../config/logger";

export type AgentName = "claude-code" | "codex" | "gemini-cli";

export const SUPPORTED_AGENTS: AgentName[] = ["claude-code", "codex", "gemini-cli"];

// When CLAUDE_USE_SUBSCRIPTION=true, strip ANTHROPIC_API_KEY from the claude subprocess env
// so it authenticates via `claude auth login` (the user's Claude subscription) rather than the API key.
const claudeEnv: Record<string, string | undefined> | undefined =
  process.env["CLAUDE_USE_SUBSCRIPTION"] === "true"
    ? { ANTHROPIC_API_KEY: undefined }
    : undefined;

// One instance per CLI type, reused across all tasks (stateless).
const cliRegistry = {
  "claude-code": createClaudeCodeCli({ binaryPath: process.env["CLAUDE_BINARY"] ?? "claude", env: claudeEnv }),
  "codex": createCodexCli({ binaryPath: process.env["CODEX_BINARY"] ?? "codex" }),
  "gemini-cli": createGeminiCli({ binaryPath: process.env["GEMINI_BINARY"] ?? "gemini" }),
} as const;

const WORKTREE_BASE = process.env["AGENT_WORKTREE_DIR"] ?? path.join(os.tmpdir(), "va-worktrees");

export type TaskWithRuns = AgentTask & { runs: AgentRun[] };

export interface CreateAgentTaskInput {
  userId: string;
  title: string;
  description: string;
  repoPath: string;
  agents: AgentName[];
  sourceEntryId?: string;
  ticketId?: string;
}

export async function createAgentTask(input: CreateAgentTaskInput): Promise<TaskWithRuns> {
  const validAgents = [...new Set(input.agents.filter((a) => SUPPORTED_AGENTS.includes(a)))];
  if (validAgents.length === 0) {
    throw Object.assign(
      new Error(`At least one valid agent required. Supported: ${SUPPORTED_AGENTS.join(", ")}`),
      { statusCode: 400 }
    );
  }

  const task = await prisma.agentTask.create({
    data: {
      userId: input.userId,
      title: input.title,
      description: input.description,
      repoPath: input.repoPath,
      sourceEntryId: input.sourceEntryId ?? null,
      ticketId: input.ticketId ?? null,
      status: "PENDING",
      runs: { create: validAgents.map((agent) => ({ agent, status: "PENDING" })) },
    },
    include: { runs: true },
  });

  logger.info({ taskId: task.id, agents: validAgents }, "agent task created — dispatching");

  // Fire-and-forget: dispatch runs in background, API returns immediately with taskId.
  dispatchTask(task).catch((err) => {
    logger.error({ err, taskId: task.id }, "agent task dispatch crashed unexpectedly");
  });

  return task;
}

async function dispatchTask(task: TaskWithRuns): Promise<void> {
  await prisma.agentTask.update({ where: { id: task.id }, data: { status: "RUNNING" } });

  // All agents run in parallel — that's the point.
  await Promise.allSettled(task.runs.map((run) => executeRun(task, run)));

  const finalRuns = await prisma.agentRun.findMany({ where: { taskId: task.id } });
  const allFailed = finalRuns.every((r) => r.status === "FAILED");

  await prisma.agentTask.update({
    where: { id: task.id },
    data: { status: allFailed ? "FAILED" : "DONE" },
  });

  logger.info(
    { taskId: task.id, succeeded: finalRuns.filter((r) => r.status === "SUCCEEDED").length, total: finalRuns.length },
    "agent task complete"
  );
}

async function executeRun(task: AgentTask, run: AgentRun): Promise<void> {
  const cli = cliRegistry[run.agent as AgentName];
  if (!cli) {
    await prisma.agentRun.update({
      where: { id: run.id },
      data: { status: "FAILED", error: `Unknown agent: ${run.agent}`, completedAt: new Date() },
    });
    return;
  }

  await prisma.agentRun.update({ where: { id: run.id }, data: { status: "RUNNING" } });

  const branchName = `va-${task.id.slice(0, 8)}-${run.agent}`;
  const worktreePath = pickUniqueWorktreePath(WORKTREE_BASE, `${task.id.slice(0, 8)}-${run.agent}`);

  logger.info({ runId: run.id, agent: run.agent, worktreePath }, "agent run starting");

  try {
    await createWorktree({ repoPath: task.repoPath, worktreePath, branch: branchName });

    // Accumulate stdout/stderr and flush to DB every 3s so the UI can show live progress.
    let liveStdout = "";
    let liveStderr = "";
    let dirty = false;

    const flushLive = async () => {
      if (!dirty) return;
      dirty = false;
      await prisma.agentRun
        .update({ where: { id: run.id }, data: { stdout: liveStdout.slice(0, 50_000), stderr: liveStderr.slice(0, 10_000) } })
        .catch(() => undefined);
    };

    const flushInterval = setInterval(flushLive, 3000);

    const result = await cli.run({
      task: task.description,
      worktreePath,
      timeoutMs: 10 * 60 * 1000,
      onStdout: (chunk) => { liveStdout += chunk; dirty = true; },
      onStderr: (chunk) => { liveStderr += chunk; dirty = true; },
    });

    clearInterval(flushInterval);

    await prisma.agentRun.update({
      where: { id: run.id },
      data: {
        status: result.success ? "SUCCEEDED" : "FAILED",
        exitCode: result.exitCode,
        stdout: result.stdout.slice(0, 50_000),
        stderr: result.stderr.slice(0, 10_000),
        durationMs: result.durationMs,
        changedFiles: result.changedFiles as unknown as never,
        error: result.error?.safeMessage ?? null,
        completedAt: new Date(),
      },
    });

    logger.info({ runId: run.id, agent: run.agent, success: result.success }, "agent run done");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ err, runId: run.id, agent: run.agent }, "agent run threw");
    await prisma.agentRun
      .update({ where: { id: run.id }, data: { status: "FAILED", error: message, completedAt: new Date() } })
      .catch(() => undefined);
  } finally {
    await removeWorktree({ repoPath: task.repoPath, worktreePath, deleteBranch: branchName }).catch((err) => {
      logger.warn({ err, worktreePath }, "worktree cleanup failed — manual cleanup may be needed");
    });
  }
}

export async function listAgentTasks(userId: string): Promise<TaskWithRuns[]> {
  return prisma.agentTask.findMany({
    where: { userId },
    include: { runs: { orderBy: { createdAt: "asc" } } },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
}

export async function listAgentTasksForTicket(ticketId: string, userId: string): Promise<TaskWithRuns[]> {
  return prisma.agentTask.findMany({
    where: { ticketId, userId },
    include: { runs: { orderBy: { createdAt: "asc" } } },
    orderBy: { createdAt: "desc" },
  });
}

export async function getAgentTask(id: string, userId: string): Promise<TaskWithRuns | null> {
  return prisma.agentTask.findFirst({
    where: { id, userId },
    include: { runs: { orderBy: { createdAt: "asc" } } },
  });
}
