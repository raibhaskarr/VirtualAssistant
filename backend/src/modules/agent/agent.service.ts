import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { exec } from "node:child_process";
import { promisify } from "node:util";
import type { AgentTask, AgentRun } from "@prisma/client";

const execAsync = promisify(exec);
import {
  createClaudeCodeCli,
  createCodexCli,
  createGeminiCli,
  pickUniqueWorktreePath,
  spawnCli,
  getChangedFiles,
  mergeEnv,
} from "@pravnix/ai-node";
import { prisma } from "../../config/prisma";
import { logger } from "../../config/logger";

export type AgentName = "claude-code" | "codex" | "gemini-cli";

/**
 * Truncate stream-json (NDJSON) stdout while always preserving the final
 * `result` event line so the frontend can extract the proposal text.
 */
function truncateStreamJson(stdout: string, maxChars: number): string {
  if (stdout.length <= maxChars) return stdout;
  const lines = stdout.trimEnd().split("\n");
  const lastLine = lines[lines.length - 1] ?? "";
  if (lastLine.length >= maxChars) return lastLine.slice(0, maxChars);
  const prefix = stdout.slice(0, maxChars - lastLine.length - 1);
  return prefix + "\n" + lastLine;
}

export const SUPPORTED_AGENTS: AgentName[] = ["claude-code", "codex", "gemini-cli"];

// When CLAUDE_USE_SUBSCRIPTION=true, strip ANTHROPIC_API_KEY from the claude subprocess env
// so it authenticates via `claude auth login` (the user's Claude subscription) rather than the API key.
const claudeEnv: Record<string, string | undefined> | undefined =
  process.env["CLAUDE_USE_SUBSCRIPTION"] === "true"
    ? { ANTHROPIC_API_KEY: undefined }
    : undefined;

// Tracks AbortControllers for in-flight runs so they can be killed via stopAgentTask().
const activeRunControllers = new Map<string, AbortController>();

// One instance per CLI type, reused across all tasks (stateless).
const cliRegistry = {
  "claude-code": createClaudeCodeCli({ binaryPath: process.env["CLAUDE_BINARY"] ?? "claude", env: claudeEnv }),
  "codex": createCodexCli({ binaryPath: process.env["CODEX_BINARY"] ?? "codex" }),
  "gemini-cli": createGeminiCli({ binaryPath: process.env["GEMINI_BINARY"] ?? "gemini" }),
} as const;

const WORKTREE_BASE = process.env["AGENT_WORKTREE_DIR"] ?? path.join(os.tmpdir(), "va-worktrees");
const REPO_BASE = process.env["AGENT_REPO_DIR"] ?? path.join(os.homedir(), "tradesocio");

/**
 * Given a local path or a GitHub URL, ensure the repo exists locally and return its local path.
 * If a URL is provided and the repo isn't cloned yet, clones it. If already cloned, fetches latest.
 * Uses GITHUB_TOKEN env var for private repos.
 */
async function ensureRepo(repoPath: string): Promise<string> {
  const isUrl = repoPath.startsWith("https://") || repoPath.startsWith("git@");

  if (!isUrl) {
    if (!fs.existsSync(repoPath)) {
      throw Object.assign(new Error(`Repository path not found: ${repoPath}`), { statusCode: 400 });
    }
    return repoPath;
  }

  // Derive a stable local path from the URL: ~/tradesocio/<repo-name>
  const repoName = repoPath.split("/").pop()?.replace(/\.git$/, "") ?? "repo";
  const localPath = path.join(REPO_BASE, repoName);

  // Inject token for private GitHub repos
  const token = process.env["GITHUB_TOKEN"];
  const cloneUrl =
    token && repoPath.startsWith("https://github.com/")
      ? repoPath.replace("https://github.com/", `https://${token}@github.com/`)
      : repoPath;

  if (fs.existsSync(path.join(localPath, ".git"))) {
    logger.info({ localPath }, "repo exists — fetching latest");
    await execAsync(`git -C "${localPath}" fetch origin`).catch(() => undefined);
    // Update develop/main so worktrees branch from the latest base
    await execAsync(`git -C "${localPath}" fetch origin develop:develop`).catch(() =>
      execAsync(`git -C "${localPath}" fetch origin main:main`).catch(() => undefined)
    );
  } else {
    logger.info({ repoPath, localPath }, "cloning repo");
    await fs.promises.mkdir(REPO_BASE, { recursive: true });
    await execAsync(`git clone "${cloneUrl}" "${localPath}"`);
  }

  return localPath;
}

export type TaskWithRuns = AgentTask & { runs: AgentRun[]; subTasks?: (AgentTask & { runs: AgentRun[] })[] };

export type AgentRunPhase = "plan" | "implement" | "review";

export interface CreateAgentTaskInput {
  userId: string;
  title: string;
  description: string;
  repoPath?: string;
  repoPaths?: string[];
  agents: AgentName[];
  phase?: AgentRunPhase;
  sourceEntryId?: string;
  ticketId?: string;
  projectId?: string;
  parentTaskId?: string;
  githubIssueNumber?: number;
  githubIssueUrl?: string;
  githubRepo?: string;
  /** Claude Code --permission-mode. "acceptEdits" (default) | "bypassPermissions" (full CLI access). */
  permissionMode?: string;
}

// Read-only tools for plan phase — Claude can inspect the codebase but not modify it.
const PLAN_ALLOWED_TOOLS = ["Read", "Glob", "Grep", "LS", "Task"];
// Full tool access for implement phase.
const IMPLEMENT_ALLOWED_TOOLS = ["Read", "Glob", "Grep", "LS", "Task", "Edit", "Write", "MultiEdit", "Bash"];
// Read-only tools for review phase — same as plan.
const REVIEW_ALLOWED_TOOLS = ["Read", "Glob", "Grep", "LS", "Task"];

async function nextTaskNumber(userId: string): Promise<number> {
  const last = await prisma.agentTask.findFirst({
    where: { userId },
    orderBy: { number: "desc" },
    select: { number: true },
  });
  return (last?.number ?? 0) + 1;
}

export async function createAgentTask(input: CreateAgentTaskInput): Promise<TaskWithRuns> {
  const validAgents = [...new Set(input.agents.filter((a) => SUPPORTED_AGENTS.includes(a)))];
  if (validAgents.length === 0) {
    throw Object.assign(
      new Error(`At least one valid agent required. Supported: ${SUPPORTED_AGENTS.join(", ")}`),
      { statusCode: 400 }
    );
  }

  // If repoPaths array provided, fan out to one sub-task per repo URL.
  // Each URL is passed as repoPath so ensureRepo can clone/fetch it automatically.
  if (input.repoPaths && input.repoPaths.length > 0 && !input.repoPath) {
    const repoUrls = [...new Set(input.repoPaths.filter(Boolean))];
    const phase = input.phase ?? "implement";

    const parentNumber = await nextTaskNumber(input.userId);
    const parentTask = await prisma.agentTask.create({
      data: {
        userId: input.userId,
        number: parentNumber,
        title: input.title,
        description: input.description,
        repoPath: "",
        sourceEntryId: input.sourceEntryId ?? null,
        ticketId: input.ticketId ?? null,
        projectId: input.projectId ?? null,
        githubIssueNumber: input.githubIssueNumber ?? null,
        githubIssueUrl: input.githubIssueUrl ?? null,
        githubRepo: input.githubRepo ?? null,
        status: "RUNNING",
        runs: { create: [] },
      } as never,
      include: { runs: true },
    });

    logger.info({ parentTaskId: parentTask.id, repoCount: repoUrls.length }, "creating sub-tasks per repo URL");

    let childNumber = parentNumber + 1;
    for (const repoUrl of repoUrls) {
      const repoName = repoUrl.split("/").pop()?.replace(/\.git$/, "") ?? repoUrl;
      const childTask = await prisma.agentTask.create({
        data: {
          userId: input.userId,
          number: childNumber++,
          title: `${input.title} [${repoName}]`,
          description: input.description,
          repoPath: repoUrl,
          sourceEntryId: input.sourceEntryId ?? null,
          ticketId: input.ticketId ?? null,
          projectId: input.projectId ?? null,
          parentTaskId: parentTask.id,
          status: "PENDING",
          runs: { create: validAgents.map((agent) => ({ agent, phase, status: "PENDING" })) },
        },
        include: { runs: true },
      });
      dispatchTask(childTask).catch((err) => {
        logger.error({ err, taskId: childTask.id }, "child repo agent task dispatch crashed");
      });
    }

    return parentTask;
  }

  // If projectId provided but no repoPath, fan out to all project repos as sub-tasks
  if (input.projectId && !input.repoPath) {
    const project = await prisma.project.findFirst({
      where: { id: input.projectId, userId: input.userId },
      include: { repos: { orderBy: { createdAt: "asc" } } },
    });
    if (!project) throw Object.assign(new Error("Project not found"), { statusCode: 404 });
    if (project.repos.length === 0) {
      throw Object.assign(new Error("Project has no repos — add repos before creating a task"), { statusCode: 400 });
    }

    const phase = input.phase ?? "plan";

    // Create parent tracking task (no runs of its own)
    const parentNumber = await nextTaskNumber(input.userId);
    const parentTask = await prisma.agentTask.create({
      data: {
        userId: input.userId,
        number: parentNumber,
        title: input.title,
        description: input.description,
        repoPath: "",
        sourceEntryId: input.sourceEntryId ?? null,
        ticketId: input.ticketId ?? null,
        projectId: input.projectId,
        githubIssueNumber: input.githubIssueNumber ?? null,
        githubIssueUrl: input.githubIssueUrl ?? null,
        githubRepo: input.githubRepo ?? null,
        status: "RUNNING",
        runs: { create: [] },
      } as never,
      include: { runs: true },
    });

    logger.info({ parentTaskId: parentTask.id, repoCount: project.repos.length }, "creating sub-tasks per project repo");

    // Create a child task per repo and dispatch each
    let childNumber = parentNumber + 1;
    for (const repo of project.repos) {
      const childTask = await prisma.agentTask.create({
        data: {
          userId: input.userId,
          number: childNumber++,
          title: `${input.title} [${repo.name}]`,
          description: input.description,
          repoPath: repo.path,
          sourceEntryId: input.sourceEntryId ?? null,
          ticketId: input.ticketId ?? null,
          projectId: input.projectId,
          parentTaskId: parentTask.id,
          status: "PENDING",
          runs: { create: validAgents.map((agent) => ({ agent, phase, status: "PENDING" })) },
        },
        include: { runs: true },
      });
      dispatchTask(childTask).catch((err) => {
        logger.error({ err, taskId: childTask.id }, "child agent task dispatch crashed");
      });
    }

    return parentTask;
  }

  if (!input.repoPath) {
    throw Object.assign(new Error("repoPath is required when projectId is not provided"), { statusCode: 400 });
  }

  const phase = input.phase ?? "plan";
  const number = await nextTaskNumber(input.userId);

  const task = await prisma.agentTask.create({
    data: {
      userId: input.userId,
      number,
      title: input.title,
      description: input.description,
      repoPath: input.repoPath,
      sourceEntryId: input.sourceEntryId ?? null,
      ticketId: input.ticketId ?? null,
      projectId: input.projectId ?? null,
      parentTaskId: input.parentTaskId ?? null,
      githubIssueNumber: input.githubIssueNumber ?? null,
      githubIssueUrl: input.githubIssueUrl ?? null,
      githubRepo: input.githubRepo ?? null,
      status: "PENDING",
      runs: { create: validAgents.map((agent) => ({ agent, phase, status: "PENDING" })) },
    } as never,
    include: { runs: true },
  });

  logger.info({ taskId: task.id, agents: validAgents }, "agent task created — dispatching");

  // Fire-and-forget: dispatch runs in background, API returns immediately with taskId.
  dispatchTask(task, input.permissionMode).catch((err) => {
    logger.error({ err, taskId: task.id }, "agent task dispatch crashed unexpectedly");
  });

  return task;
}

async function dispatchTask(task: TaskWithRuns, permissionMode?: string): Promise<void> {
  await prisma.agentTask.update({ where: { id: task.id }, data: { status: "RUNNING" } });

  // All agents run in parallel — that's the point.
  await Promise.allSettled(task.runs.map((run) => executeRun(task, run, permissionMode)));

  const finalRuns = await prisma.agentRun.findMany({ where: { taskId: task.id } });
  const allFailed = finalRuns.every((r) => r.status === "FAILED");

  const updatedTask = await prisma.agentTask.update({
    where: { id: task.id },
    data: { status: allFailed ? "FAILED" : "DONE" },
  });

  logger.info(
    { taskId: task.id, succeeded: finalRuns.filter((r) => r.status === "SUCCEEDED").length, total: finalRuns.length },
    "agent task complete"
  );

  // Post agent summary to GitHub issue (single tasks and child tasks — not parent tracking tasks)
  const ghIssueNumber = (updatedTask as unknown as { githubIssueNumber?: number | null }).githubIssueNumber;
  const ghRepo = (updatedTask as unknown as { githubRepo?: string | null }).githubRepo;
  if (!allFailed && ghIssueNumber && ghRepo) {
    const succeededRun = finalRuns.find((r) => r.status === "SUCCEEDED");
    if (succeededRun) {
      const resultText = extractResultText(succeededRun.stdout);
      const branchName = `va-${task.id.slice(0, 8)}-${succeededRun.agent}`;
      const repoLine = updatedTask.parentTaskId
        ? `\n*Repo: \`${task.repoPath.split("/").pop()?.replace(/\.git$/, "") ?? task.repoPath}\`*`
        : "";
      const phase = succeededRun.phase as AgentRunPhase;

      if (phase === "plan") {
        // Plan phase: post the proposal for review
        const body = resultText
          ? `## 🔍 Analysis Complete\n\n${resultText}\n\n---\nReply \`/approve\` to start implementation.${repoLine}`
          : `## 🔍 Analysis Complete\n\nPlan phase finished. Reply \`/approve\` to start implementation.${repoLine}`;
        postGitHubComment(ghRepo, ghIssueNumber, body).catch(() => {});
      } else if (phase === "implement") {
        // Implement phase: post summary + branch + changed files
        const changedFiles = (succeededRun as unknown as { changedFiles?: string[] | null }).changedFiles;
        const fileLines = Array.isArray(changedFiles) && changedFiles.length > 0
          ? `\n\n**Changed files:**\n${changedFiles.map((f) => `- \`${f}\``).join("\n")}`
          : "";
        const body = resultText
          ? `## ✅ Implementation Complete\n\n${resultText}${fileLines}\n\n---\n*Branch: \`${branchName}\`*\nCreate a PR with \`Closes #${ghIssueNumber}\` in the description to auto-close this issue.${repoLine}`
          : `## ✅ Implementation Complete\n\nChanges committed to \`${branchName}\`.${fileLines}\n\nCreate a PR with \`Closes #${ghIssueNumber}\` in the description to auto-close this issue.${repoLine}`;
        postGitHubComment(ghRepo, ghIssueNumber, body).catch(() => {});
      }
    }
  }

  // Parent task status rollup: update parent when all siblings are terminal
  if (updatedTask.parentTaskId) {
    const siblings = await prisma.agentTask.findMany({ where: { parentTaskId: updatedTask.parentTaskId } });
    const allSiblingsDone = siblings.every((s) => s.status === "DONE" || s.status === "FAILED");
    if (allSiblingsDone) {
      const anyFailed = siblings.some((s) => s.status === "FAILED");
      await prisma.agentTask.update({
        where: { id: updatedTask.parentTaskId },
        data: { status: anyFailed ? "FAILED" : "DONE" },
      });
      logger.info({ parentTaskId: updatedTask.parentTaskId, anyFailed }, "parent task status rolled up");
    }
  }
}

async function executeRun(task: AgentTask, run: AgentRun, permissionMode?: string): Promise<void> {
  const cli = cliRegistry[run.agent as AgentName];
  if (!cli) {
    await prisma.agentRun.update({
      where: { id: run.id },
      data: { status: "FAILED", error: `Unknown agent: ${run.agent}`, completedAt: new Date() },
    });
    return;
  }

  const branchName = `va-${task.id.slice(0, 8)}-${run.agent}`;
  await prisma.agentRun.update({ where: { id: run.id }, data: { status: "RUNNING", branchName } });

  logger.info({ runId: run.id, agent: run.agent }, "agent run starting");

  let runSucceeded = false;
  let worktreeReady = false;
  let worktreePath = "";

  try {
    const localRepoPath = await ensureRepo(task.repoPath);

    // Reuse existing worktree for this branch if it's still on disk.
    // This keeps all partial work intact across retries and conversation turns.
    const { stdout: wtList } = await execAsync(`git -C "${localRepoPath}" worktree list --porcelain`).catch(() => ({ stdout: "" }));
    const existingBlock = wtList.split("\n\n").find((block) => block.includes(`branch refs/heads/${branchName}`));
    const registeredPath = existingBlock
      ?.split("\n")
      .find((line) => line.startsWith("worktree "))
      ?.replace("worktree ", "")
      .trim();

    if (registeredPath && fs.existsSync(registeredPath)) {
      // Worktree dir still exists — reuse it.
      worktreePath = registeredPath;
      logger.info({ runId: run.id, branchName, worktreePath }, "reusing existing worktree");
    } else {
      worktreePath = pickUniqueWorktreePath(WORKTREE_BASE, `${task.id.slice(0, 8)}-${run.agent}`);
      if (registeredPath) {
        // Dir is gone but git still has the registration — prune first.
        await execAsync(`git -C "${localRepoPath}" worktree prune`).catch(() => {});
      }
      const { stdout: branchOut } = await execAsync(`git -C "${localRepoPath}" branch --list "${branchName}"`).catch(() => ({ stdout: "" }));
      if (branchOut.trim()) {
        // Branch exists but no live worktree → add worktree without -b (checkout existing branch).
        await execAsync(`git -C "${localRepoPath}" worktree add "${worktreePath}" "${branchName}"`);
      } else {
        // Fresh task — fetch first so branch starts from actual remote HEAD, not stale local ref.
        await execAsync(`git -C "${localRepoPath}" fetch origin`).catch(() => {});
        const startPoint = await execAsync(`git -C "${localRepoPath}" rev-parse --verify origin/develop 2>/dev/null`)
          .then(() => "origin/develop")
          .catch(() => execAsync(`git -C "${localRepoPath}" rev-parse --verify origin/main 2>/dev/null`)
            .then(() => "origin/main").catch(() => "HEAD"));
        await execAsync(`git -C "${localRepoPath}" worktree add -b "${branchName}" "${worktreePath}" "${startPoint}"`);
      }
    }
    worktreeReady = true;

    // Accumulate stdout/stderr and flush to DB every 3s so the UI can show live progress.
    let liveStdout = "";
    let liveStderr = "";
    let dirty = false;
    let sessionIdSaved = false;

    const flushLive = async () => {
      if (!dirty) return;
      dirty = false;
      await prisma.agentRun
        .update({ where: { id: run.id }, data: { stdout: truncateStreamJson(liveStdout, 200_000), stderr: liveStderr.slice(0, 10_000) } })
        .catch(() => undefined);
    };

    const flushInterval = setInterval(flushLive, 3000);

    const phase = (run.phase as AgentRunPhase) ?? "implement";
    // Implement runs need git/gh/npm access — default to bypassPermissions unless caller overrides.
    const effectivePermissionMode = permissionMode ?? (phase === "implement" ? "bypassPermissions" : "acceptEdits");

    let taskPrompt = task.description;
    if (phase === "review") {
      taskPrompt =
        `You are performing a code review. Review the changes in this repository and provide:\n` +
        `1. Summary of what changed\n` +
        `2. Issues found (bugs, security, performance)\n` +
        `3. Suggestions for improvement\n` +
        `4. Overall assessment (approve / request changes)\n\n` +
        `Task: ${task.description}`;
    }

    const allowedTools =
      phase === "plan" ? PLAN_ALLOWED_TOOLS
      : phase === "review" ? REVIEW_ALLOWED_TOOLS
      : IMPLEMENT_ALLOWED_TOOLS;

    // Inject system prompt based on phase:
    // - implement: forbid mid-run questions (agent runs fully non-interactively)
    // - plan (auto-dispatch): instruct agent to include VERDICT line for trivial/proposal routing
    const taskRecord = await prisma.agentTask.findUnique({ where: { id: task.id }, select: { autoDispatch: true } }).catch(() => null);
    const systemPrompt =
      phase === "implement"
        ? "You are running fully non-interactively in an automated pipeline. You have FULL permission to read, edit, write, commit, and push files — no additional approval is needed. NEVER ask for user confirmation, permission, or input of any kind. NEVER output phrases like 'should I', 'please allow', 'do you want me to', or 'shall I'. Make all decisions yourself and proceed immediately without pausing."
        : phase === "plan" && taskRecord?.autoDispatch
          ? PLAN_SYSTEM_PROMPT_QUEUE
          : undefined;

    const abortController = new AbortController();
    activeRunControllers.set(run.id, abortController);
    const result = await cli.run({
      task: taskPrompt,
      worktreePath,
      timeoutMs: 2 * 60 * 60 * 1000, // 2 hours — complex tasks can take a while
      allowedTools,
      systemPrompt,
      permissionMode: effectivePermissionMode,
      onStdout: (chunk) => {
        liveStdout += chunk;
        dirty = true;
        // Extract session_id from first NDJSON system line so this run can be resumed later
        if (!sessionIdSaved) {
          const nl = liveStdout.indexOf("\n");
          if (nl !== -1) {
            sessionIdSaved = true;
            try {
              const ev = JSON.parse(liveStdout.slice(0, nl)) as { session_id?: string };
              if (ev.session_id) {
                prisma.agentRun.update({ where: { id: run.id }, data: { sessionId: ev.session_id } }).catch(() => {});
              }
            } catch { /* first line not yet parseable */ }
          }
        }
      },
      onStderr: (chunk) => { liveStderr += chunk; dirty = true; },
    }, abortController.signal);

    activeRunControllers.delete(run.id);
    clearInterval(flushInterval);
    runSucceeded = result.success;

    await prisma.agentRun.update({
      where: { id: run.id },
      data: {
        status: result.success ? "SUCCEEDED" : "FAILED",
        exitCode: result.exitCode,
        stdout: truncateStreamJson(result.stdout, 200_000),
        stderr: result.stderr.slice(0, 10_000),
        durationMs: result.durationMs,
        changedFiles: result.changedFiles as unknown as never,
        error: result.error?.safeMessage ?? null,
        completedAt: new Date(),
      },
    });

    logger.info({ runId: run.id, agent: run.agent, success: result.success }, "agent run done");

    // Post-plan hook: for auto-dispatched tasks, parse verdict and either
    // proceed straight to implement (trivial) or await user approval (proposal).
    if (phase === "plan" && result.success) {
      const taskRecord = await prisma.agentTask.findUnique({ where: { id: task.id } });
      if (taskRecord?.autoDispatch) {
        const verdict = extractVerdict(result.stdout);
        if (verdict === "trivial") {
          logger.info({ taskId: task.id }, "auto-dispatch: verdict trivial → starting implement run");
          await autoStartImplementRun(task.id, run.agent as AgentName);
        } else {
          logger.info({ taskId: task.id }, "auto-dispatch: verdict proposal → awaiting approval");
          await prisma.agentTask.update({ where: { id: task.id }, data: { status: "PENDING_APPROVAL" } });
          // Kick the queue so the next waiting task can start
          void runQueueStep();
        }
      }
    }
  } catch (err) {
    activeRunControllers.delete(run.id);
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ err, runId: run.id, agent: run.agent }, "agent run threw");
    await prisma.agentRun
      .update({ where: { id: run.id }, data: { status: "FAILED", error: message, completedAt: new Date() } })
      .catch(() => undefined);
  } finally {
    if (worktreeReady && worktreePath) {
      const localRepoPath = fs.existsSync(task.repoPath) ? task.repoPath
        : path.join(REPO_BASE, task.repoPath.split("/").pop()?.replace(/\.git$/, "") ?? "repo");

      // 1. Auto-commit any uncommitted changes. Set identity in case the repo has no user config.
      const { stdout: porcelain } = await execAsync(`git -C "${worktreePath}" status --porcelain`).catch(() => ({ stdout: "" }));
      if (porcelain.trim()) {
        const label = runSucceeded ? "agent changes" : `WIP: partial changes (run ${run.id.slice(0, 8)})`;
        const gitId = `-c user.name="VA Agent" -c user.email="agent@va.local"`;
        const commitResult = await execAsync(`git ${gitId} -C "${worktreePath}" add -A && git ${gitId} -C "${worktreePath}" commit -m "${label}" --no-verify`)
          .then(() => { logger.info({ runId: run.id, branchName }, "auto-committed agent changes"); return true; })
          .catch((err) => { logger.warn({ err, runId: run.id, worktreePath }, "auto-commit failed"); return false; });
        if (!commitResult) {
          logger.warn({ runId: run.id, worktreePath }, "uncommitted changes remain in worktree — files preserved");
        }
      }

      // 2. Always push — commit happened above (or Claude committed during the run).
      await autoPush({ task, run, worktreePath, branchName, localRepoPath }).catch((err) => {
        logger.warn({ err, branchName }, "auto push failed — branch kept locally, worktree preserved");
      });

      // 3. Worktree is kept until the user creates a PR and decides to clean up.
    }
  }
}

// ── Resume a failed / timed-out implement run ─────────────────────────────────

async function executeResumeRun(
  task: AgentTask,
  newRun: AgentRun,
  branchName: string,
  sessionId: string,
  userMessage?: string,
  permissionMode?: string,
): Promise<void> {
  await prisma.agentRun.update({ where: { id: newRun.id }, data: { status: "RUNNING", branchName } });

  logger.info({ runId: newRun.id, sessionId, branchName }, "agent resume run starting");

  const abortController = new AbortController();
  activeRunControllers.set(newRun.id, abortController);

  let runSucceeded = false;
  let worktreeReady = false;
  let worktreePath = "";

  let liveStdout = "";
  let liveStderr = "";
  let dirty = false;
  let sessionIdSaved = false;

  const flushLive = async () => {
    if (!dirty) return;
    dirty = false;
    await prisma.agentRun
      .update({ where: { id: newRun.id }, data: { stdout: truncateStreamJson(liveStdout, 200_000), stderr: liveStderr.slice(0, 10_000) } })
      .catch(() => undefined);
  };

  const flushInterval = setInterval(flushLive, 3000);

  try {
    const localRepoPath = await ensureRepo(task.repoPath);

    // Reuse existing worktree for the branch if still on disk.
    const { stdout: wtList } = await execAsync(`git -C "${localRepoPath}" worktree list --porcelain`).catch(() => ({ stdout: "" }));
    const existingBlock = wtList.split("\n\n").find((block) => block.includes(`branch refs/heads/${branchName}`));
    const registeredPath = existingBlock
      ?.split("\n")
      .find((line) => line.startsWith("worktree "))
      ?.replace("worktree ", "")
      .trim();

    if (registeredPath && fs.existsSync(registeredPath)) {
      worktreePath = registeredPath;
      logger.info({ runId: newRun.id, branchName, worktreePath }, "reusing existing worktree for resume");
    } else {
      worktreePath = pickUniqueWorktreePath(WORKTREE_BASE, `${task.id.slice(0, 8)}-${newRun.agent}-resume`);
      if (registeredPath) {
        await execAsync(`git -C "${localRepoPath}" worktree prune`).catch(() => {});
      }
      // Branch exists from prior run — add worktree without -b.
      await execAsync(`git -C "${localRepoPath}" worktree add "${worktreePath}" "${branchName}"`);
    }
    worktreeReady = true;

    const claudeBinary = process.env["CLAUDE_BINARY"] ?? "claude";
    const spawnEnv = mergeEnv(claudeEnv ?? {});

    const effectivePermissionMode = permissionMode ?? "bypassPermissions";
    const spawn = await spawnCli({
      binary: claudeBinary,
      args: [
        "--resume", sessionId,
        "--output-format", "stream-json",
        "--verbose",
        "--permission-mode", effectivePermissionMode,
        ...(userMessage ? ["-p", userMessage] : []),
      ],
      cwd: worktreePath,
      env: spawnEnv,
      timeoutMs: 2 * 60 * 60 * 1000,
      signal: abortController.signal,
      onStdout: (chunk) => {
        liveStdout += chunk;
        dirty = true;
        if (!sessionIdSaved) {
          const nl = liveStdout.indexOf("\n");
          if (nl !== -1) {
            sessionIdSaved = true;
            try {
              const ev = JSON.parse(liveStdout.slice(0, nl)) as { session_id?: string };
              if (ev.session_id) {
                prisma.agentRun.update({ where: { id: newRun.id }, data: { sessionId: ev.session_id } }).catch(() => {});
              }
            } catch { /* ok */ }
          }
        }
      },
      onStderr: (chunk) => { liveStderr += chunk; dirty = true; },
    });

    activeRunControllers.delete(newRun.id);
    clearInterval(flushInterval);
    runSucceeded = spawn.exitCode === 0 && !spawn.aborted && !spawn.timedOut;

    const changedFiles = await getChangedFiles(worktreePath);
    const errorMsg = !runSucceeded
      ? spawn.timedOut ? "claude-code subprocess exceeded its timeout."
        : spawn.aborted ? "claude-code subprocess was aborted."
        : `claude-code subprocess exited with code ${spawn.exitCode}.`
      : null;

    await prisma.agentRun.update({
      where: { id: newRun.id },
      data: {
        status: runSucceeded ? "SUCCEEDED" : "FAILED",
        exitCode: spawn.exitCode,
        stdout: truncateStreamJson(liveStdout, 200_000),
        stderr: liveStderr.slice(0, 10_000),
        durationMs: spawn.durationMs,
        changedFiles: changedFiles as unknown as never,
        error: errorMsg,
        completedAt: new Date(),
      },
    });

    logger.info({ runId: newRun.id, success: runSucceeded }, "agent resume run done");
  } catch (err) {
    activeRunControllers.delete(newRun.id);
    clearInterval(flushInterval);
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ err, runId: newRun.id }, "agent resume run threw");
    await prisma.agentRun
      .update({ where: { id: newRun.id }, data: { status: "FAILED", error: message, completedAt: new Date() } })
      .catch(() => undefined);
  } finally {
    if (worktreeReady && worktreePath) {
      const localRepoPath = fs.existsSync(task.repoPath) ? task.repoPath
        : path.join(REPO_BASE, task.repoPath.split("/").pop()?.replace(/\.git$/, "") ?? "repo");

      // 1. Auto-commit uncommitted changes.
      const { stdout: porcelainResume } = await execAsync(`git -C "${worktreePath}" status --porcelain`).catch(() => ({ stdout: "" }));
      if (porcelainResume.trim()) {
        const label = runSucceeded ? "agent changes" : `WIP: partial changes (resume run ${newRun.id.slice(0, 8)})`;
        const gitId = `-c user.name="VA Agent" -c user.email="agent@va.local"`;
        await execAsync(`git ${gitId} -C "${worktreePath}" add -A && git ${gitId} -C "${worktreePath}" commit -m "${label}" --no-verify`)
          .then(() => logger.info({ runId: newRun.id, branchName }, "auto-committed resume agent changes"))
          .catch((err) => logger.warn({ err, runId: newRun.id, worktreePath }, "auto-commit failed on resume"));
      }

      // 2. Always push any committed changes.
      await autoPush({ task, run: newRun, worktreePath, branchName, localRepoPath }).catch((err) => {
        logger.warn({ err, branchName }, "auto push failed on resume — branch kept locally");
      });

      // 3. Worktree is kept until the user creates a PR and decides to clean up.
    }
  }
}

export async function resumeAgentRun(taskId: string, runId: string, userId: string): Promise<{ task: AgentTask & { runs: AgentRun[] } }> {
  const task = await prisma.agentTask.findFirst({
    where: { id: taskId, userId },
    include: { runs: { orderBy: { createdAt: "asc" } } },
  });
  if (!task) throw Object.assign(new Error("Task not found"), { statusCode: 404 });

  const originalRun = task.runs.find((r) => r.id === runId);
  if (!originalRun) throw Object.assign(new Error("Run not found"), { statusCode: 404 });
  if (originalRun.status !== "FAILED" && originalRun.status !== "SUCCEEDED") {
    throw Object.assign(new Error("Only FAILED or SUCCEEDED runs can be resumed"), { statusCode: 400 });
  }

  const { sessionId, branchName } = originalRun as typeof originalRun & { sessionId?: string; branchName?: string };
  if (!sessionId) throw Object.assign(new Error("No session ID on this run — it cannot be resumed (session was not captured)"), { statusCode: 400 });
  if (!branchName) throw Object.assign(new Error("No branch name on this run — it cannot be resumed"), { statusCode: 400 });

  const newRun = await prisma.agentRun.create({
    data: { taskId: task.id, agent: originalRun.agent, phase: originalRun.phase, status: "PENDING" },
  });

  await prisma.agentTask.update({ where: { id: task.id }, data: { status: "RUNNING" } });

  void executeResumeRun(task, newRun, branchName, sessionId, undefined, "bypassPermissions");

  const updated = await prisma.agentTask.findFirst({
    where: { id: taskId },
    include: { runs: { orderBy: { createdAt: "asc" } }, subTasks: { include: { runs: { orderBy: { createdAt: "asc" } } } } },
  });
  return { task: updated! };
}

export async function sendAgentMessage(
  taskId: string,
  userId: string,
  message: string,
): Promise<{ task: AgentTask & { runs: AgentRun[] } }> {
  const task = await prisma.agentTask.findFirst({
    where: { id: taskId, userId },
    include: { runs: { orderBy: { createdAt: "asc" } } },
  });
  if (!task) throw Object.assign(new Error("Task not found"), { statusCode: 404 });

  // If a subprocess is currently in-flight, interrupt it before starting the new one.
  // Otherwise two claude processes would race on the same worktree.
  const inFlightRun = task.runs.find((r) => r.status === "RUNNING");
  if (inFlightRun) {
    const controller = activeRunControllers.get(inFlightRun.id);
    if (controller) {
      controller.abort();
      activeRunControllers.delete(inFlightRun.id);
    } else {
      // pkill fallback for resume runs or post-restart scenarios
      const branchName = (inFlightRun as unknown as { branchName?: string }).branchName;
      if (branchName && task.repoPath) {
        try {
          const localRepoPath = fs.existsSync(task.repoPath) ? task.repoPath
            : path.join(REPO_BASE, task.repoPath.split("/").pop()?.replace(/\.git$/, "") ?? "repo");
          const { stdout: wtList } = await execAsync(`git -C "${localRepoPath}" worktree list --porcelain`).catch(() => ({ stdout: "" }));
          const block = wtList.split("\n\n").find((b) => b.includes(`refs/heads/${branchName}`));
          const worktreePath = block?.split("\n").find((l) => l.startsWith("worktree "))?.replace("worktree ", "").trim();
          if (worktreePath) {
            await execAsync(`pkill -f "${worktreePath}" 2>/dev/null || true`).catch(() => {});
          }
        } catch { /* ignore */ }
      }
    }
    await prisma.agentRun.update({
      where: { id: inFlightRun.id },
      data: { status: "FAILED", error: "Interrupted by user message", completedAt: new Date() },
    }).catch(() => {});
    // Brief pause so the subprocess has time to exit before the new one touches the worktree.
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }

  // Find the most recent run with a sessionId to continue from
  const lastWithSession = [...task.runs].reverse().find((r) => r.sessionId);
  if (!lastWithSession) {
    throw Object.assign(
      new Error("No session to continue — run the agent first or the session was not captured"),
      { statusCode: 400 }
    );
  }

  const { sessionId, branchName, agent, phase } = lastWithSession as typeof lastWithSession & {
    sessionId: string; branchName?: string; agent: string; phase: string;
  };

  const newRun = await prisma.agentRun.create({
    data: {
      taskId: task.id,
      agent,
      phase: phase ?? "implement",
      status: "PENDING",
      userMessage: message,
    } as never,
  });

  await prisma.agentTask.update({ where: { id: task.id }, data: { status: "RUNNING" } });

  void executeResumeRun(
    task,
    newRun,
    branchName ?? `va-${task.id.slice(0, 8)}-${agent}`,
    sessionId,
    message,
    "bypassPermissions",
  );

  const updated = await prisma.agentTask.findFirst({
    where: { id: taskId },
    include: {
      runs: { orderBy: { createdAt: "asc" } },
      subTasks: { include: { runs: { orderBy: { createdAt: "asc" } } } },
    },
  });
  return { task: updated! };
}

function extractResultText(stdout: string): string | null {
  for (const line of stdout.split("\n").reverse()) {
    if (!line.trim()) continue;
    try {
      const ev = JSON.parse(line) as { type?: string; result?: string };
      if (ev.type === "result" && ev.result) return ev.result;
    } catch { /* skip non-JSON */ }
  }
  return null;
}

export async function postGitHubComment(repo: string, issueNumber: number, body: string): Promise<void> {
  const token = process.env["GITHUB_TOKEN"];
  if (!token) return;
  await fetch(`https://api.github.com/repos/${repo}/issues/${issueNumber}/comments`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: JSON.stringify({ body }),
  }).catch((err) => logger.warn({ err, repo, issueNumber }, "failed to post GitHub comment"));
}

async function autoPush(opts: {
  task: AgentTask;
  run: AgentRun;
  worktreePath: string;
  branchName: string;
  localRepoPath: string;
}): Promise<void> {
  const { task, run, worktreePath, branchName, localRepoPath } = opts;
  const ghToken = process.env["GITHUB_TOKEN"];
  if (!ghToken) { logger.warn("GITHUB_TOKEN not set — skipping auto push"); return; }

  const { stdout: remoteOut } = await execAsync(`git -C "${worktreePath}" remote get-url origin`).catch(() => ({ stdout: "" }));
  const rawRemote = remoteOut.trim()
    .replace(/^git@github\.com:/, "https://github.com/")
    .replace(/\.git$/, "");
  if (!rawRemote.includes("github.com")) { logger.warn({ branchName }, "remote is not GitHub — skipping auto push"); return; }

  // Skip if the branch HEAD is identical to local base — agent made no commits.
  const baseSha = await execAsync(`git -C "${localRepoPath}" rev-parse develop 2>/dev/null || git -C "${localRepoPath}" rev-parse main 2>/dev/null`).then(r => r.stdout.trim()).catch(() => "");
  const headSha = await execAsync(`git -C "${worktreePath}" rev-parse HEAD`).then(r => r.stdout.trim()).catch(() => "");
  if (!baseSha || baseSha === headSha) {
    logger.info({ runId: run.id, branchName }, "agent branch has no commits ahead of base — skipping push");
    return;
  }

  // Push branch so code is safe on GitHub. Use --force to handle rebases / retries on the same branch.
  const pushUrl = rawRemote.replace("https://github.com/", `https://${ghToken}@github.com/`) + ".git";
  await execAsync(`git -C "${worktreePath}" push "${pushUrl}" "${branchName}" --force`);
  logger.info({ runId: run.id, branchName }, "agent branch pushed to remote — PR can be created manually from the UI");

  void task; void localRepoPath; // kept for future use
}

function extractOwnerRepo(repoPath: string, remoteUrl: string | null): string | null {
  const url = repoPath.startsWith("https://github.com/") ? repoPath : (remoteUrl ?? "");
  const m = url.match(/github\.com[/:]([^/]+\/[^/.]+)/);
  return m ? m[1] : null;
}

export async function createPrForTask(
  taskId: string,
  userId: string,
  options: { title: string; body?: string; baseBranch: string; reviewers?: string[] }
): Promise<{ prUrl: string; prNumber: number; branchName: string }> {
  const task = await prisma.agentTask.findFirst({
    where: { id: taskId, userId },
    include: { runs: { orderBy: { createdAt: "asc" } } },
  });
  if (!task) throw Object.assign(new Error("Task not found"), { statusCode: 404 });

  const implementRun = task.runs.find((r) => r.phase === "implement" && r.status === "SUCCEEDED");
  if (!implementRun) throw Object.assign(new Error("No succeeded implement run found"), { statusCode: 400 });

  const branchName = `va-${task.id.slice(0, 8)}-${implementRun.agent}`;

  // Resolve remote URL for local repo paths
  let remoteUrl: string | null = null;
  if (!task.repoPath.startsWith("https://")) {
    const localPath = fs.existsSync(task.repoPath) ? task.repoPath
      : path.join(REPO_BASE, task.repoPath.split("/").pop()?.replace(/\.git$/, "") ?? "repo");
    const { stdout } = await execAsync(`git -C "${localPath}" remote get-url origin`).catch(() => ({ stdout: "" }));
    remoteUrl = stdout.trim().replace(/^git@github\.com:/, "https://github.com/").replace(/\.git$/, "") || null;
  }

  const ownerRepo = extractOwnerRepo(task.repoPath, remoteUrl);
  if (!ownerRepo) throw Object.assign(new Error("Repository is not on GitHub — cannot create PR"), { statusCode: 400 });

  const token = process.env["GITHUB_TOKEN"];
  if (!token) throw Object.assign(new Error("GITHUB_TOKEN not configured on server"), { statusCode: 500 });

  const ghHeaders = {
    "Authorization": `Bearer ${token}`,
    "Content-Type": "application/json",
    "Accept": "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };

  // Verify branch exists on remote before attempting PR; try to push locally if not.
  const branchCheck = await fetch(`https://api.github.com/repos/${ownerRepo}/branches/${encodeURIComponent(branchName)}`, { headers: ghHeaders });
  if (!branchCheck.ok) {
    // Attempt recovery: push from local repo if the branch still exists there.
    const localPath = task.repoPath.startsWith("https://")
      ? path.join(REPO_BASE, task.repoPath.split("/").pop()?.replace(/\.git$/, "") ?? "repo")
      : fs.existsSync(task.repoPath)
        ? task.repoPath
        : path.join(REPO_BASE, task.repoPath.split("/").pop()?.replace(/\.git$/, "") ?? "repo");

    let recovered = false;
    if (fs.existsSync(localPath)) {
      const { stdout: branchList } = await execAsync(`git -C "${localPath}" branch --list "${branchName}"`).catch(() => ({ stdout: "" }));
      if (branchList.trim()) {
        const pushUrl = `https://${token}@github.com/${ownerRepo}.git`;
        recovered = await execAsync(`git -C "${localPath}" push "${pushUrl}" "${branchName}" --force-with-lease`)
          .then(() => { logger.info({ branchName }, "recovered: pushed local branch to GitHub for PR"); return true; })
          .catch((err) => { logger.warn({ err, branchName }, "recovery push failed"); return false; });
      }
    }

    if (!recovered) {
      throw Object.assign(
        new Error(`Branch "${branchName}" not found on GitHub. Please create a new agent task to re-run the implementation.`),
        { statusCode: 400 }
      );
    }
  }

  // Append issue close reference so GitHub auto-links the PR to the issue.
  const issueRef = (task as unknown as { githubIssueNumber?: number | null; githubRepo?: string | null }).githubIssueNumber
    ? `\n\nCloses #${(task as unknown as { githubIssueNumber: number }).githubIssueNumber}`
    : "";
  const prBody = (options.body ?? "") + issueRef;

  const prRes = await fetch(`https://api.github.com/repos/${ownerRepo}/pulls`, {
    method: "POST",
    headers: ghHeaders,
    body: JSON.stringify({ title: options.title, body: prBody, head: branchName, base: options.baseBranch }),
  });
  if (!prRes.ok) {
    const e = await prRes.json().catch(() => ({})) as { message?: string; errors?: { message?: string }[] };
    const detail = e.errors?.map((x) => x.message).filter(Boolean).join("; ");
    throw Object.assign(new Error(detail ? `${e.message}: ${detail}` : (e.message ?? `GitHub API ${prRes.status}`)), { statusCode: 422 });
  }
  const pr = await prRes.json() as { html_url: string; number: number };

  if (options.reviewers && options.reviewers.length > 0) {
    await fetch(`https://api.github.com/repos/${ownerRepo}/pulls/${pr.number}/requested_reviewers`, {
      method: "POST", headers: ghHeaders,
      body: JSON.stringify({ reviewers: options.reviewers }),
    }).catch((err) => logger.warn({ err }, "reviewer assignment failed"));
  }

  if (task.ticketId) {
    await prisma.ticket.update({
      where: { id: task.ticketId },
      data: { linkedPrUrl: pr.html_url, linkedBranch: branchName },
    }).catch((err) => logger.warn({ err }, "failed to link PR to ticket"));
  }

  // Post PR link back to the GitHub issue so it's visible in the ticket thread
  const ghIssueNumber = (task as unknown as { githubIssueNumber?: number | null }).githubIssueNumber;
  const ghRepo = (task as unknown as { githubRepo?: string | null }).githubRepo;
  if (ghIssueNumber && ghRepo) {
    postGitHubComment(ghRepo, ghIssueNumber,
      `## 🚀 Pull Request Created\n\n${pr.html_url}\n\nThis PR includes \`Closes #${ghIssueNumber}\` and will auto-close this issue when merged.`
    ).catch((err) => logger.warn({ err }, "failed to post PR link to GitHub issue"));
  }

  logger.info({ taskId, prUrl: pr.html_url, ownerRepo, branchName }, "PR created");
  return { prUrl: pr.html_url, prNumber: pr.number, branchName };
}

export async function approveAgentTask(taskId: string, userId: string, userFeedback?: string, permissionMode?: string): Promise<TaskWithRuns> {
  const task = await prisma.agentTask.findFirst({ where: { id: taskId, userId }, include: { runs: true } });
  if (!task) throw Object.assign(new Error("Task not found"), { statusCode: 404 });

  const planRuns = task.runs.filter((r) => r.phase === "plan" && r.status === "SUCCEEDED");

  // Pick agents: prefer those that ran the plan phase; fall back to any agent that ran on this task.
  const agents = planRuns.length > 0
    ? [...new Set(planRuns.map((r) => r.agent as AgentName))]
    : [...new Set(task.runs.map((r) => r.agent as AgentName))].filter((a) => SUPPORTED_AGENTS.includes(a));

  if (agents.length === 0) {
    agents.push("claude-code");
  }

  const updated = await prisma.agentTask.update({
    where: { id: taskId },
    data: {
      status: "PENDING",
      runs: { create: agents.map((agent) => ({ agent, phase: "implement", status: "PENDING" })) },
    },
    include: { runs: { orderBy: { createdAt: "asc" } } },
  });

  logger.info({ taskId, agents, hasFeedback: !!userFeedback }, "agent task approved — dispatching implement runs");

  // Build the implement prompt from the plan result text.
  // The plan description often says "Do NOT make changes" — we must NOT pass that
  // to the implement run. Use the plan's result text (the proposal) as the brief instead.
  const planResultText = planRuns
    .map((r) => extractResultText(r.stdout))
    .filter(Boolean)
    .join("\n\n");

  let implementDescription: string;
  if (planResultText) {
    implementDescription =
      `Implement the following proposal. You have full read/write access to the codebase.\n\n` +
      `## Proposal\n${planResultText}` +
      (userFeedback ? `\n\n## User feedback\n${userFeedback}` : "");
  } else {
    // No plan result available — use original description but strip any "do not make changes" instruction
    // and add the user's feedback so Claude knows it is now in implement mode.
    implementDescription = userFeedback
      ? `${task.description}\n\n---\n**User approved. Feedback:**\n${userFeedback}\n\nPlease implement the changes now. You have full read/write access.`
      : `${task.description}\n\n---\nUser has approved. Please implement the changes now. You have full read/write access.`;
  }

  const newRuns = updated.runs.filter((r) => r.phase === "implement" && r.status === "PENDING");
  dispatchTask({ ...updated, description: implementDescription, runs: newRuns }, permissionMode).catch((err) => {
    logger.error({ err, taskId }, "implement dispatch crashed");
  });

  return updated;
}

export async function listAgentTasks(userId: string): Promise<TaskWithRuns[]> {
  return prisma.agentTask.findMany({
    where: { userId },
    include: {
      runs: { orderBy: { createdAt: "asc" } },
      subTasks: {
        include: { runs: { orderBy: { createdAt: "asc" } } },
        orderBy: { createdAt: "asc" },
      },
    },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
}

export async function listAgentTasksForTicket(ticketId: string, userId: string): Promise<TaskWithRuns[]> {
  return prisma.agentTask.findMany({
    where: { ticketId, userId },
    include: {
      runs: { orderBy: { createdAt: "asc" } },
      subTasks: {
        include: { runs: { orderBy: { createdAt: "asc" } } },
        orderBy: { createdAt: "asc" },
      },
    },
    orderBy: { createdAt: "desc" },
  });
}

export async function getAgentTask(id: string, userId: string): Promise<TaskWithRuns | null> {
  return prisma.agentTask.findFirst({
    where: { id, userId },
    include: {
      runs: { orderBy: { createdAt: "asc" } },
      subTasks: {
        include: { runs: { orderBy: { createdAt: "asc" } } },
        orderBy: { createdAt: "asc" },
      },
    },
  });
}

export async function listRepoCollaborators(taskId: string, userId: string): Promise<{ login: string; avatarUrl: string }[]> {
  const task = await prisma.agentTask.findFirst({ where: { id: taskId, userId } });
  if (!task) throw Object.assign(new Error("Task not found"), { statusCode: 404 });

  const token = process.env["GITHUB_TOKEN"];
  if (!token) return [];

  const ghHeaders = { "Authorization": `Bearer ${token}`, "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };

  let remoteUrl: string | null = null;
  if (!task.repoPath.startsWith("https://")) {
    const localPath = fs.existsSync(task.repoPath) ? task.repoPath
      : path.join(REPO_BASE, task.repoPath.split("/").pop()?.replace(/\.git$/, "") ?? "repo");
    const { stdout } = await execAsync(`git -C "${localPath}" remote get-url origin`).catch(() => ({ stdout: "" }));
    remoteUrl = stdout.trim().replace(/^git@github\.com:/, "https://github.com/").replace(/\.git$/, "") || null;
  }

  const ownerRepo = extractOwnerRepo(task.repoPath, remoteUrl);
  if (!ownerRepo) return [];

  const res = await fetch(`https://api.github.com/repos/${ownerRepo}/collaborators?per_page=100`, { headers: ghHeaders });
  if (!res.ok) return [];

  const users = await res.json() as { login: string; avatar_url: string }[];
  return users.map((u) => ({ login: u.login, avatarUrl: u.avatar_url }));
}

export async function stopAgentTask(taskId: string, userId: string): Promise<void> {
  const task = await prisma.agentTask.findFirst({ where: { id: taskId, userId }, include: { runs: true } });
  if (!task) throw Object.assign(new Error("Task not found"), { statusCode: 404 });

  const activeRuns = task.runs.filter((r) => r.status === "RUNNING" || r.status === "PENDING");
  for (const run of activeRuns) {
    const controller = activeRunControllers.get(run.id);
    if (controller) {
      controller.abort();
      activeRunControllers.delete(run.id);
    } else {
      // No in-memory controller (server restarted or resume run). Kill by worktree path.
      const branchName = (run as unknown as { branchName?: string }).branchName;
      if (branchName && task.repoPath) {
        try {
          const localRepoPath = fs.existsSync(task.repoPath) ? task.repoPath
            : path.join(REPO_BASE, task.repoPath.split("/").pop()?.replace(/\.git$/, "") ?? "repo");
          const { stdout: wtList } = await execAsync(`git -C "${localRepoPath}" worktree list --porcelain`).catch(() => ({ stdout: "" }));
          const block = wtList.split("\n\n").find((b) => b.includes(`refs/heads/${branchName}`));
          const worktreePath = block?.split("\n").find((l) => l.startsWith("worktree "))?.replace("worktree ", "").trim();
          if (worktreePath) {
            await execAsync(`pkill -f "${worktreePath}" 2>/dev/null || true`).catch(() => {});
            logger.info({ taskId, branchName, worktreePath }, "pkill fallback: sent SIGTERM to claude processes");
          }
        } catch { /* ignore */ }
      }
    }
    await prisma.agentRun
      .update({ where: { id: run.id }, data: { status: "FAILED", error: "Stopped by user", completedAt: new Date() } })
      .catch(() => {});
  }
  if (activeRuns.length > 0) {
    await prisma.agentTask.update({ where: { id: taskId }, data: { status: "FAILED" } }).catch(() => {});
  }
  logger.info({ taskId, stoppedRuns: activeRuns.length }, "agent task stopped by user");
}

export async function commitAndPushTask(taskId: string, userId: string): Promise<{ pushed: boolean; branchName: string }> {
  const task = await prisma.agentTask.findFirst({
    where: { id: taskId, userId },
    include: { runs: { orderBy: { createdAt: "desc" } } },
  });
  if (!task) throw Object.assign(new Error("Task not found"), { statusCode: 404 });

  const run = task.runs.find((r) => r.branchName);
  if (!run?.branchName) throw Object.assign(new Error("No branch found for this task"), { statusCode: 400 });

  const branchName = run.branchName;
  const localRepoPath = fs.existsSync(task.repoPath)
    ? task.repoPath
    : path.join(REPO_BASE, task.repoPath.split("/").pop()?.replace(/\.git$/, "") ?? "repo");

  const { stdout: wtList } = await execAsync(`git -C "${localRepoPath}" worktree list --porcelain`).catch(() => ({ stdout: "" }));
  const existingBlock = wtList.split("\n\n").find((block) => block.includes(`branch refs/heads/${branchName}`));
  const worktreePath = existingBlock
    ?.split("\n")
    .find((line) => line.startsWith("worktree "))
    ?.replace("worktree ", "")
    .trim();

  if (!worktreePath || !fs.existsSync(worktreePath)) {
    throw Object.assign(new Error("Worktree not found — the agent run may have been cleaned up"), { statusCode: 400 });
  }

  const { stdout: porcelain } = await execAsync(`git -C "${worktreePath}" status --porcelain`).catch(() => ({ stdout: "" }));
  if (porcelain.trim()) {
    const gitId = `-c user.name="VA Agent" -c user.email="agent@va.local"`;
    await execAsync(`git ${gitId} -C "${worktreePath}" add -A && git ${gitId} -C "${worktreePath}" commit -m "agent changes" --no-verify`);
    logger.info({ taskId, branchName }, "manual commit triggered");
  }

  await autoPush({ task, run, worktreePath, branchName, localRepoPath });
  return { pushed: true, branchName };
}

export async function markTaskComplete(taskId: string, userId: string): Promise<TaskWithRuns> {
  const task = await prisma.agentTask.findFirst({
    where: { id: taskId, userId },
    include: { runs: true },
  });
  if (!task) throw Object.assign(new Error("Task not found"), { statusCode: 404 });

  // Clean up all worktrees for this task so disk space is reclaimed.
  if (task.repoPath) {
    const localRepoPath = fs.existsSync(task.repoPath)
      ? task.repoPath
      : path.join(REPO_BASE, task.repoPath.split("/").pop()?.replace(/\.git$/, "") ?? "repo");
    try {
      const { stdout: wtList } = await execAsync(`git -C "${localRepoPath}" worktree list --porcelain`).catch(() => ({ stdout: "" }));
      const blocks = wtList.split("\n\n").filter(Boolean);
      for (const run of task.runs) {
        const branchName = (run as unknown as { branchName?: string }).branchName;
        if (!branchName) continue;
        const block = blocks.find((b) => b.includes(`refs/heads/${branchName}`));
        const worktreePath = block?.split("\n").find((l) => l.startsWith("worktree "))?.replace("worktree ", "").trim();
        if (worktreePath && fs.existsSync(worktreePath)) {
          await execAsync(`git -C "${localRepoPath}" worktree remove --force "${worktreePath}"`).catch(() => {});
          logger.info({ taskId, branchName, worktreePath }, "worktree removed on task complete");
        }
      }
      await execAsync(`git -C "${localRepoPath}" worktree prune`).catch(() => {});
    } catch { /* non-fatal */ }
  }

  return prisma.agentTask.update({
    where: { id: taskId },
    data: { status: "DONE" },
    include: {
      runs: { orderBy: { createdAt: "asc" } },
      subTasks: { include: { runs: { orderBy: { createdAt: "asc" } } }, orderBy: { createdAt: "asc" } },
    },
  }) as unknown as TaskWithRuns;
}

// ── Verdict parsing ───────────────────────────────────────────────────────────

/**
 * Extract VERDICT: trivial|proposal from the agent's plan output.
 * The plan system prompt instructs the agent to include this on its own line.
 * Falls back to "proposal" (safe default — always ask) when not found.
 */
function extractVerdict(stdout: string): "trivial" | "proposal" {
  const lines = stdout.split("\n");
  for (const line of lines.reverse()) {
    const m = line.match(/VERDICT\s*:\s*(trivial|proposal)/i);
    if (m) return m[1].toLowerCase() as "trivial" | "proposal";
  }
  return "proposal"; // safe default
}

/** Start an implement run for a task (used after auto-dispatch trivial verdict). */
async function autoStartImplementRun(taskId: string, agent: AgentName): Promise<void> {
  const task = await prisma.agentTask.findUnique({
    where: { id: taskId },
    include: { runs: { orderBy: { createdAt: "asc" } } },
  });
  if (!task) return;

  const planRun = [...task.runs].reverse().find((r) => r.phase === "plan" && r.status === "SUCCEEDED");
  const planResult = planRun ? extractResultText(planRun.stdout) : null;
  const implementDescription = planResult
    ? `Implement the following plan. You have full read/write access.\n\n## Plan\n${planResult}`
    : `${task.description}\n\nImplement the changes now. You have full read/write access.`;

  const updated = await prisma.agentTask.update({
    where: { id: taskId },
    data: {
      status: "PENDING",
      runs: { create: [{ agent, phase: "implement", status: "PENDING" }] },
    },
    include: { runs: { orderBy: { createdAt: "asc" } } },
  });

  const newRun = updated.runs.find((r) => r.phase === "implement" && r.status === "PENDING");
  if (newRun) {
    dispatchTask({ ...updated, description: implementDescription, runs: [newRun] }).catch((err) => {
      logger.error({ err, taskId }, "auto-implement dispatch crashed");
    });
  }
}

// ── Queue runner ──────────────────────────────────────────────────────────────

const PLAN_SYSTEM_PROMPT_QUEUE =
  `You are analysing a software ticket to decide how to proceed.\n` +
  `1. Read the description carefully.\n` +
  `2. Explore the codebase to understand context (use Read/Grep/Glob freely).\n` +
  `3. Produce a clear, step-by-step implementation plan.\n` +
  `4. At the very end of your response, output EXACTLY one line:\n` +
  `   VERDICT: trivial   (if the change is small, well-defined, < ~50 LOC, no architectural risk)\n` +
  `   VERDICT: proposal  (if requirements are unclear, the change is large, or carries risk)\n` +
  `Do NOT make any code changes — read-only analysis only.`;

export async function runQueueStep(): Promise<void> {
  // Find all QUEUED tasks, oldest first
  const queued = await prisma.agentTask.findMany({
    where: { status: "QUEUED", parentTaskId: null },
    orderBy: { createdAt: "asc" },
  });
  if (queued.length === 0) return;

  // Group by userId; for each user, only start a task if none is currently RUNNING
  const byUser = new Map<string, typeof queued[number]>();
  for (const t of queued) {
    if (!byUser.has(t.userId)) byUser.set(t.userId, t); // oldest per user
  }

  for (const [userId, task] of byUser) {
    const running = await prisma.agentTask.count({
      where: { userId, status: { in: ["RUNNING", "PENDING"] } },
    });
    if (running > 0) continue;

    // Mark RUNNING and create plan run
    const run = await prisma.agentRun.create({
      data: { taskId: task.id, agent: task.agentName as AgentName, phase: "plan", status: "PENDING" },
    });
    await prisma.agentTask.update({ where: { id: task.id }, data: { status: "RUNNING" } });

    logger.info({ taskId: task.id, userId }, "queue runner: dispatching plan run");

    const taskWithRuns: TaskWithRuns = {
      ...(task as unknown as AgentTask & { autoDispatch: boolean }),
      runs: [run],
      subTasks: [],
    } as unknown as TaskWithRuns;

    // Override description with plan-focused prompt; autoDispatch flag triggers post-plan logic
    dispatchTask({
      ...taskWithRuns,
      description: `${task.description}\n\nREMINDER: This is a plan-only analysis. Do NOT make any code changes.`,
    }, undefined).catch((err) => {
      logger.error({ err, taskId: task.id }, "queue runner: plan dispatch crashed");
      prisma.agentTask.update({ where: { id: task.id }, data: { status: "FAILED" } }).catch(() => {});
    });
  }
}

/** Start the per-user queue runner. Called once at app startup. */
export function startQueueRunner(): void {
  const INTERVAL_MS = 20_000;
  setInterval(() => { runQueueStep().catch((err) => logger.error({ err }, "queue runner error")); }, INTERVAL_MS);
  logger.info({ intervalMs: INTERVAL_MS }, "agent queue runner started");
}

// ── Auto-create a QUEUED task when a ticket is created with a repo ────────────

/** Queue an agent task triggered by a GitHub issue (no DB Ticket required). */
export async function queueAgentTaskForGithubIssue(input: {
  userId: string;
  repoFullName: string;
  issueNumber: number;
  issueTitle: string;
  issueBody: string;
  issueUrl: string;
}): Promise<void> {
  const { userId, repoFullName, issueNumber, issueTitle, issueBody, issueUrl } = input;

  // Deduplicate: skip if a task already exists for this issue
  const existing = await prisma.agentTask.findFirst({
    where: { userId, githubIssueNumber: issueNumber, githubRepo: repoFullName } as never,
  });
  if (existing) {
    logger.info({ taskId: existing.id, issueNumber, repoFullName }, "queue: task already exists for issue — skipping");
    return;
  }

  const number = await (async () => {
    const last = await prisma.agentTask.findFirst({ where: { userId }, orderBy: { number: "desc" }, select: { number: true } });
    return (last?.number ?? 0) + 1;
  })();

  const description =
    `GitHub issue #${issueNumber} in ${repoFullName}\n\n` +
    `**Title:** ${issueTitle}\n\n` +
    `**Description:**\n${issueBody || "(No description provided)"}\n\n` +
    `Repository: https://github.com/${repoFullName}\nIssue URL: ${issueUrl}`;

  const task = await prisma.agentTask.create({
    data: {
      number,
      userId,
      title: `${repoFullName}#${issueNumber}: ${issueTitle}`,
      description,
      repoPath: `https://github.com/${repoFullName}`,
      agentName: "claude-code",
      githubIssueNumber: issueNumber,
      githubIssueUrl: issueUrl,
      githubRepo: repoFullName,
      status: "QUEUED",
      autoDispatch: true,
    } as never,
  });

  logger.info({ taskId: task.id, issueNumber, repoFullName }, "queued agent task for GitHub issue");
  void runQueueStep();
}

export async function queueAgentTaskForTicket(
  ticket: { id: string; userId: string; title: string; body: string | null; number: number },
  repoPath: string,
): Promise<void> {
  const number = await (async () => {
    const last = await prisma.agentTask.findFirst({ where: { userId: ticket.userId }, orderBy: { number: "desc" }, select: { number: true } });
    return (last?.number ?? 0) + 1;
  })();

  const task = await prisma.agentTask.create({
    data: {
      number,
      userId: ticket.userId,
      title: ticket.title,
      description: ticket.body ?? ticket.title,
      repoPath,
      agentName: "claude-code",
      ticketId: ticket.id,
      status: "QUEUED",
      autoDispatch: true,
    } as never,
  });

  logger.info({ taskId: task.id, ticketId: ticket.id }, "queued agent task for ticket");
  // Kick the queue immediately in case no other task is running
  void runQueueStep();
}
