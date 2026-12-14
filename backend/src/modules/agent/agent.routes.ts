import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/requireAuth";
import { createAgentTask, approveAgentTask, getAgentTask, listAgentTasksForTicket, listAgentTasks, SUPPORTED_AGENTS } from "./agent.service";

export const agentRouter = Router();

agentRouter.use(requireAuth);

const AgentNameSchema = z.enum(["claude-code", "codex", "gemini-cli"]);

const CreateTaskSchema = z.object({
  title: z.string().min(1).max(500),
  description: z.string().min(1).max(10_000),
  repoPath: z.string().min(1),
  agents: z.array(AgentNameSchema).min(1).max(3),
  phase: z.enum(["plan", "implement"]).optional(),
  sourceEntryId: z.string().uuid().optional(),
  ticketId: z.string().uuid().optional(),
});

agentRouter.get("/agent/supported", (_req: Request, res: Response) => {
  res.json({ agents: SUPPORTED_AGENTS });
});

// List local git repos the agent can work on
agentRouter.get("/agent/repos", (_req: Request, res: Response) => {
  const searchRoots = [
    os.homedir(),
    path.join(os.homedir(), "tradesocio"),
  ];
  const repos: { name: string; path: string }[] = [];
  for (const root of searchRoots) {
    try {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const full = path.join(root, entry.name);
        if (fs.existsSync(path.join(full, ".git"))) {
          repos.push({ name: entry.name, path: full });
        }
      }
    } catch { /* dir may not exist */ }
  }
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
    const task = await approveAgentTask(req.params.id, req.user!.id);
    res.json({ task });
  } catch (err) {
    next(err);
  }
});

// List agent tasks linked to a specific ticket
agentRouter.get("/agent/tasks/by-ticket/:ticketId", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const tasks = await listAgentTasksForTicket(req.params.ticketId, req.user!.id);
    res.json({ tasks });
  } catch (err) {
    next(err);
  }
});
