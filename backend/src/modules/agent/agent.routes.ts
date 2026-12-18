import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/requireAuth";
import { createAgentTask, approveAgentTask, getAgentTask, listAgentTasksForTicket, listAgentTasks, createPrForTask, listRepoCollaborators, resumeAgentRun, sendAgentMessage, stopAgentTask, commitAndPushTask, markTaskComplete, SUPPORTED_AGENTS } from "./agent.service";

export const agentRouter = Router();

agentRouter.use(requireAuth);

const AgentNameSchema = z.enum(["claude-code", "codex", "gemini-cli"]);

const PermissionModeSchema = z.enum(["acceptEdits", "bypassPermissions"]).optional();

const CreateTaskSchema = z.object({
  title: z.string().min(1).max(500),
  description: z.string().min(1).max(10_000),
  repoPath: z.string().min(1).optional(),
  repoPaths: z.array(z.string().min(1)).min(1).max(20).optional(),
  agents: z.array(AgentNameSchema).min(1).max(3),
  phase: z.enum(["plan", "implement", "review"]).optional(),
  sourceEntryId: z.string().uuid().optional(),
  ticketId: z.string().uuid().optional(),
  projectId: z.string().uuid().optional(),
  parentTaskId: z.string().uuid().optional(),
  githubIssueNumber: z.number().int().positive().optional(),
  githubIssueUrl: z.string().url().optional(),
  githubRepo: z.string().optional(),
  permissionMode: PermissionModeSchema,
});

agentRouter.get("/agent/supported", (_req: Request, res: Response) => {
  res.json({ agents: SUPPORTED_AGENTS });
});

// List local git repos the agent can work on, with their GitHub remote URLs
agentRouter.get("/agent/repos", async (_req: Request, res: Response) => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const execFileAsync = promisify(execFile);

  const searchRoots = [os.homedir(), path.join(os.homedir(), "tradesocio")];
  const seen = new Set<string>();
  const repoList: { name: string; path: string }[] = [];

  for (const root of searchRoots) {
    try {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const full = path.join(root, entry.name);
        if (!seen.has(full) && fs.existsSync(path.join(full, ".git"))) {
          seen.add(full);
          repoList.push({ name: entry.name, path: full });
        }
      }
    } catch { /* dir may not exist */ }
  }

  const repos = await Promise.all(
    repoList.map(async (r) => {
      try {
        const { stdout } = await execFileAsync("git", ["-C", r.path, "remote", "get-url", "origin"], { timeout: 3000 });
        const remoteUrl = stdout.trim().replace(/^git@github\.com:/, "https://github.com/").replace(/\.git$/, "");
        return { ...r, remoteUrl };
      } catch {
        return { ...r, remoteUrl: null };
      }
    })
  );

  res.json({ repos });
});

agentRouter.post("/agent/tasks", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = CreateTaskSchema.parse(req.body);
    const task = await createAgentTask({ ...body, userId: req.user!.id });
    res.status(201).json({ task });
  } catch (err) {
    next(err);
  }
});

agentRouter.get("/agent/tasks", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const tasks = await listAgentTasks(req.user!.id);
    res.json({ tasks });
  } catch (err) {
    next(err);
  }
});

// List agent tasks linked to a specific ticket — must be before /:id wildcard
agentRouter.get("/agent/tasks/by-ticket/:ticketId", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const tasks = await listAgentTasksForTicket(req.params.ticketId, req.user!.id);
    res.json({ tasks });
  } catch (err) {
    next(err);
  }
});

// List agent tasks linked to a GitHub issue URL — must be before /:id wildcard
agentRouter.get("/agent/tasks/by-github-issue", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const issueUrl = typeof req.query["issueUrl"] === "string" ? req.query["issueUrl"] : null;
    if (!issueUrl) return res.status(400).json({ error: "issueUrl query param required" });
    const { prisma } = await import("../../config/prisma");
    const tasks = await prisma.agentTask.findMany({
      where: { userId: req.user!.id, githubIssueUrl: issueUrl } as never,
      include: { runs: { orderBy: { createdAt: "asc" } }, subTasks: { include: { runs: { orderBy: { createdAt: "asc" } } } } },
      orderBy: { createdAt: "desc" },
    });
    res.json({ tasks });
  } catch (err) {
    next(err);
  }
});

agentRouter.get("/agent/tasks/:id", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const task = await getAgentTask(req.params.id, req.user!.id);
    if (!task) return res.status(404).json({ error: "Task not found." });
    res.json({ task });
  } catch (err) {
    next(err);
  }
});

// Approve a plan run → triggers implement runs on the same task
agentRouter.post("/agent/tasks/:id/approve", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const comment = typeof req.body?.comment === "string" ? req.body.comment.trim() : undefined;
    const permissionMode = PermissionModeSchema.parse(req.body?.permissionMode);
    const task = await approveAgentTask(req.params.id, req.user!.id, comment || undefined, permissionMode);
    res.json({ task });
  } catch (err) {
    next(err);
  }
});

// Send a message to continue the conversation with the agent
agentRouter.post("/agent/tasks/:id/message", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
    if (!message) return res.status(400).json({ error: "message is required." });
    const { task } = await sendAgentMessage(req.params.id, req.user!.id, message);
    res.json({ task });
  } catch (err) {
    next(err);
  }
});

// Resume a FAILED implement run using its saved claude session_id
agentRouter.post("/agent/tasks/:taskId/runs/:runId/resume", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { task } = await resumeAgentRun(req.params.taskId, req.params.runId, req.user!.id);
    res.json({ task });
  } catch (err) {
    next(err);
  }
});

// List GitHub collaborators for reviewer selection
agentRouter.get("/agent/tasks/:id/collaborators", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const collaborators = await listRepoCollaborators(req.params.id, req.user!.id);
    res.json({ collaborators });
  } catch (err) {
    next(err);
  }
});

// Create a GitHub PR from a succeeded implement run
agentRouter.post("/agent/tasks/:id/pr", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { title, body, baseBranch, reviewers } = req.body as {
      title?: string; body?: string; baseBranch?: string; reviewers?: string[];
    };
    if (!title?.trim() || !baseBranch?.trim()) {
      return res.status(400).json({ error: "title and baseBranch are required." });
    }
    const result = await createPrForTask(req.params.id, req.user!.id, {
      title: title.trim(),
      body: body?.trim(),
      baseBranch: baseBranch.trim(),
      reviewers: Array.isArray(reviewers) ? reviewers.filter(Boolean) : [],
    });
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

agentRouter.delete("/agent/tasks", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { prisma } = await import("../../config/prisma");
    const userId = req.user!.id;
    await prisma.agentRun.deleteMany({ where: { task: { userId } } });
    const { count } = await prisma.agentTask.deleteMany({ where: { userId } });
    res.json({ deleted: count });
  } catch (err) {
    next(err);
  }
});

agentRouter.post("/agent/tasks/:id/stop", async (req: Request, res: Response, next: NextFunction) => {
  try {
    await stopAgentTask(req.params.id, req.user!.id);
    res.json({ stopped: true });
  } catch (err) { next(err); }
});

agentRouter.post("/agent/tasks/:id/commit", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await commitAndPushTask(req.params.id, req.user!.id);
    res.json(result);
  } catch (err) { next(err); }
});

agentRouter.post("/agent/tasks/:id/complete", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const task = await markTaskComplete(req.params.id, req.user!.id);
    res.json(task);
  } catch (err) { next(err); }
});
