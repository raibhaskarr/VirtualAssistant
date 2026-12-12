import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/requireAuth";
import { createAgentTask, getAgentTask, listAgentTasks, SUPPORTED_AGENTS } from "./agent.service";

export const agentRouter = Router();

agentRouter.use(requireAuth);

const AgentNameSchema = z.enum(["claude-code", "codex", "gemini-cli"]);

const CreateTaskSchema = z.object({
  title: z.string().min(1).max(500),
  description: z.string().min(1).max(10_000),
  repoPath: z.string().min(1),
  agents: z.array(AgentNameSchema).min(1).max(3),
  sourceEntryId: z.string().uuid().optional(),
});

agentRouter.get("/agent/supported", (_req: Request, res: Response) => {
  res.json({ agents: SUPPORTED_AGENTS });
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
