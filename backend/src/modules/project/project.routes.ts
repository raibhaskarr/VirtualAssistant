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

// Create a GitHub issue in a specific repo
projectRouter.post("/github/issues", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const token = process.env["GITHUB_TOKEN"];
    if (!token) return res.status(500).json({ error: "GITHUB_TOKEN not configured" });

    const { repo, title, body, labels, assignees } = req.body as {
      repo?: string; title?: string; body?: string;
      labels?: string[]; assignees?: string[];
    };
    if (!repo?.trim() || !title?.trim()) {
      return res.status(400).json({ error: "repo and title are required" });
    }

    const ghRes = await fetch(`https://api.github.com/repos/${repo}/issues`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify({
        title: title.trim(),
        body: body?.trim() || undefined,
        labels: labels?.length ? labels : undefined,
        assignees: assignees?.length ? assignees : undefined,
      }),
    });

    if (!ghRes.ok) {
      const e = await ghRes.json().catch(() => ({})) as { message?: string };
      return res.status(ghRes.status).json({ error: e.message ?? `GitHub API ${ghRes.status}` });
    }

    const issue = await ghRes.json() as Record<string, unknown>;
    res.status(201).json({
      issue: {
        number: issue["number"],
        title: issue["title"],
        htmlUrl: issue["html_url"],
        repo,
      },
    });
  } catch (err) {
    next(err);
  }
});

// Fetch open GitHub issues from repos the token has access to.
// Optional query params: ?repo=owner/repo (filter to one repo), ?limit=50
projectRouter.get("/github/issues", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const token = process.env["GITHUB_TOKEN"];
    if (!token) return res.json({ issues: [] });

    const ghHeaders = {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    };

    const filterRepo = typeof req.query["repo"] === "string" ? req.query["repo"] : null;
    const limit = Math.min(parseInt(String(req.query["limit"] ?? "100"), 10) || 100, 200);

    // If a specific repo is requested, fetch directly; otherwise fetch from all user repos.
    let repoSlugs: string[] = [];
    if (filterRepo) {
      repoSlugs = [filterRepo];
    } else {
      const reposRes = await fetch(
        "https://api.github.com/user/repos?per_page=100&sort=updated&type=all",
        { headers: ghHeaders },
      );
      if (!reposRes.ok) return res.json({ issues: [] });
      const reposData = (await reposRes.json()) as Array<{ full_name: string; archived: boolean }>;
      repoSlugs = reposData.filter((r) => !r.archived).map((r) => r.full_name);
    }

    // Fetch open issues from each repo (skip PRs which also appear as issues).
    const allIssues: unknown[] = [];
    await Promise.all(
      repoSlugs.map(async (slug) => {
        try {
          const r = await fetch(
            `https://api.github.com/repos/${slug}/issues?state=open&per_page=${limit}&sort=updated`,
            { headers: ghHeaders },
          );
          if (!r.ok) return;
          const data = (await r.json()) as Array<Record<string, unknown>>;
          for (const issue of data) {
            if (issue["pull_request"]) continue; // skip PRs
            allIssues.push({
              number: issue["number"],
              title: issue["title"],
              body: issue["body"] ?? null,
              state: issue["state"],
              htmlUrl: issue["html_url"],
              repo: slug,
              repoName: slug.split("/")[1] ?? slug,
              labels: ((issue["labels"] as Array<Record<string, unknown>>) ?? []).map((l) => ({
                name: l["name"],
                color: l["color"],
              })),
              assignees: ((issue["assignees"] as Array<Record<string, unknown>>) ?? []).map((a) => ({
                login: a["login"],
                avatarUrl: a["avatar_url"],
              })),
              user: { login: (issue["user"] as Record<string, unknown>)?.["login"], avatarUrl: (issue["user"] as Record<string, unknown>)?.["avatar_url"] },
              createdAt: issue["created_at"],
              updatedAt: issue["updated_at"],
              commentsCount: issue["comments"] ?? 0,
            });
          }
        } catch { /* skip failed repo */ }
      })
    );

    // Sort by updatedAt descending
    allIssues.sort((a, b) => {
      const ta = new Date((a as Record<string, string>)["updatedAt"]).getTime();
      const tb = new Date((b as Record<string, string>)["updatedAt"]).getTime();
      return tb - ta;
    });

    res.json({ issues: allIssues.slice(0, limit) });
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
