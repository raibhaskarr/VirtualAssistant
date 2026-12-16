import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/requireAuth";
import {
  listProjects,
  createProject,
  getProject,
  updateProject,
  deleteProject,
  addRepo,
  removeRepo,
} from "./project.service";

export const projectRouter = Router();

projectRouter.use(requireAuth);

const CreateProjectSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
});

const UpdateProjectSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).optional(),
});

const AddRepoSchema = z.object({
  name: z.string().min(1).max(200),
  path: z.string().min(1),
  remoteUrl: z.string().optional(),
  platform: z.enum(["linux", "windows", "both"]).default("linux"),
});

projectRouter.get("/projects", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const projects = await listProjects(req.user!.id);
    res.json({ projects });
  } catch (err) {
    next(err);
  }
});

projectRouter.post("/projects", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { name, description } = CreateProjectSchema.parse(req.body);
    const project = await createProject(req.user!.id, name, description);
    res.status(201).json({ project });
  } catch (err) {
    next(err);
  }
});

projectRouter.get("/projects/:id", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const project = await getProject(req.params.id, req.user!.id);
    if (!project) return res.status(404).json({ error: "Project not found." });
    res.json({ project });
  } catch (err) {
    next(err);
  }
});

projectRouter.patch("/projects/:id", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = UpdateProjectSchema.parse(req.body);
    const existing = await getProject(req.params.id, req.user!.id);
    if (!existing) return res.status(404).json({ error: "Project not found." });
    const project = await updateProject(req.params.id, req.user!.id, data);
    res.json({ project });
  } catch (err) {
    next(err);
  }
});

projectRouter.delete("/projects/:id", async (req: Request, res: Response, next: NextFunction) => {
  try {
    await deleteProject(req.params.id, req.user!.id);
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

projectRouter.post("/projects/:id/repos", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = AddRepoSchema.parse(req.body);
    const repo = await addRepo(req.params.id, req.user!.id, body);
    res.status(201).json({ repo });
  } catch (err) {
    next(err);
  }
});

projectRouter.delete("/projects/:id/repos/:repoId", async (req: Request, res: Response, next: NextFunction) => {
  try {
    await removeRepo(req.params.id, req.params.repoId, req.user!.id);
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

projectRouter.get("/github/repos", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const token = process.env["GITHUB_TOKEN"];
    if (!token) return res.json({ repos: [] });

    const response = await fetch(
      "https://api.github.com/user/repos?per_page=100&sort=updated&type=all",
      { headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" } },
    );
    if (!response.ok) return res.json({ repos: [] });

    const data = (await response.json()) as Array<{ name: string; html_url: string; archived: boolean }>;
    const repos = data
      .filter((r) => !r.archived)
      .map((r) => ({
        name: r.name,
        remoteUrl: r.html_url,
        localPath: `/home/tsadmin/tradesocio/${r.name}`,
      }));
    res.json({ repos });
  } catch (err) {
    next(err);
  }
});
