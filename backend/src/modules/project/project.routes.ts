import path from "node:path";
import fs from "node:fs";
import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import multer from "multer";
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

// Image upload — served as static files from /api/uploads/<filename>
const UPLOADS_DIR = path.join(__dirname, "../../../../uploads");
const upload = multer({
  dest: UPLOADS_DIR,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith("image/")) cb(null, true);
    else cb(Object.assign(new Error("Only image files are allowed"), { statusCode: 400 }));
  },
});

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

// Fetch open pull requests across repos the token has access to.
// Optional query params: ?repo=owner/repo (filter to one repo), ?limit=50
projectRouter.get("/github/prs", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const token = process.env["GITHUB_TOKEN"];
    if (!token) return res.json({ prs: [] });

    const ghHeaders = {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    };

    const filterRepo = typeof req.query["repo"] === "string" ? req.query["repo"] : null;
    const limit = Math.min(parseInt(String(req.query["limit"] ?? "50"), 10) || 50, 100);

    let repoSlugs: string[] = [];
    if (filterRepo) {
      repoSlugs = [filterRepo];
    } else {
      const reposRes = await fetch(
        "https://api.github.com/user/repos?per_page=100&sort=updated&type=all",
        { headers: ghHeaders },
      );
      if (!reposRes.ok) return res.json({ prs: [] });
      const reposData = (await reposRes.json()) as Array<{ full_name: string; archived: boolean }>;
      repoSlugs = reposData.filter((r) => !r.archived).map((r) => r.full_name);
    }

    const allPrs: unknown[] = [];
    await Promise.all(
      repoSlugs.map(async (slug) => {
        try {
          const r = await fetch(
            `https://api.github.com/repos/${slug}/pulls?state=open&per_page=${limit}&sort=updated`,
            { headers: ghHeaders },
          );
          if (!r.ok) return;
          const data = (await r.json()) as Array<Record<string, unknown>>;

          // For each PR, fetch the combined review decision (a single extra call per PR)
          await Promise.all(data.map(async (pr) => {
            let reviewState: string | null = null;
            try {
              const revRes = await fetch(
                `https://api.github.com/repos/${slug}/pulls/${pr["number"]}/reviews`,
                { headers: ghHeaders },
              );
              if (revRes.ok) {
                const reviews = (await revRes.json()) as Array<Record<string, unknown>>;
                // Latest review per reviewer
                const latest = new Map<string, string>();
                for (const rev of reviews) {
                  const key = String((rev["user"] as Record<string, unknown>)?.["login"] ?? rev["submitted_at"]);
                  latest.set(key, String(rev["state"]));
                }
                const states = [...latest.values()];
                if (states.some((s) => s === "CHANGES_REQUESTED")) reviewState = "CHANGES_REQUESTED";
                else if (states.some((s) => s === "APPROVED")) reviewState = "APPROVED";
                else if (states.length > 0) reviewState = "PENDING";
              }
            } catch { /* skip */ }

            allPrs.push({
              number: pr["number"],
              title: pr["title"],
              body: pr["body"] ?? null,
              state: pr["merged_at"] ? "merged" : pr["state"],
              draft: pr["draft"] ?? false,
              htmlUrl: pr["html_url"],
              repo: slug,
              repoName: slug.split("/")[1] ?? slug,
              head: { ref: (pr["head"] as Record<string, string>)?.["ref"], sha: (pr["head"] as Record<string, string>)?.["sha"] },
              base: { ref: (pr["base"] as Record<string, string>)?.["ref"] },
              labels: ((pr["labels"] as Array<Record<string, unknown>>) ?? []).map((l) => ({ name: l["name"], color: l["color"] })),
              assignees: ((pr["assignees"] as Array<Record<string, unknown>>) ?? []).map((a) => ({ login: a["login"], avatarUrl: a["avatar_url"] })),
              requestedReviewers: ((pr["requested_reviewers"] as Array<Record<string, unknown>>) ?? []).map((u) => ({ login: u["login"], avatarUrl: u["avatar_url"] })),
              user: { login: (pr["user"] as Record<string, unknown>)?.["login"], avatarUrl: (pr["user"] as Record<string, unknown>)?.["avatar_url"] },
              reviewState,
              createdAt: pr["created_at"],
              updatedAt: pr["updated_at"],
              commentsCount: (pr["comments"] as number ?? 0) + (pr["review_comments"] as number ?? 0),
            });
          }));
        } catch { /* skip failed repo */ }
      })
    );

    allPrs.sort((a, b) => {
      const ta = new Date((a as Record<string, string>)["updatedAt"]).getTime();
      const tb = new Date((b as Record<string, string>)["updatedAt"]).getTime();
      return tb - ta;
    });

    res.json({ prs: allPrs.slice(0, limit) });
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

// Upload an image; returns a URL path accessible as /api/uploads/<filename>
projectRouter.post("/uploads", upload.single("file"), (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No file uploaded" });
    const ext = req.file.originalname.split(".").pop() ?? "png";
    const newName = `${req.file.filename}.${ext}`;
    fs.renameSync(req.file.path, path.join(UPLOADS_DIR, newName));
    res.json({ url: `/api/uploads/${newName}` });
  } catch (err) { next(err); }
});
