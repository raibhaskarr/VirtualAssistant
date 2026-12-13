import { Router, type Request, type Response, type NextFunction } from "express";
import { requireAuth } from "../../middleware/requireAuth";

export const deploymentsRouter = Router();
deploymentsRouter.use(requireAuth);

const GITHUB_TOKEN = process.env["GITHUB_TOKEN"];
const BASE = "https://api.github.com";

const TRACKED_REPOS = [
  "TradesocioSG/ORMSV2",
  "TradesocioSG/ORMSV2-Admin",
  "TradesocioSG/AppMonitor",
  "TradesocioSG/BrunoAPI",
  "TradesocioSG/BrunoAdminAPI",
  "TradesocioSG/BrunoEngineShared",
  "TradesocioSG/ExecutionHub",
  "TradesocioSG/EH-API",
  "TradesocioSG/EH-AdminPanel",
  "TradesocioSG/MT4API",
  "TradesocioSG/MT5Feeder",
  "TradesocioSG/MT5Gateway",
  "TradesocioSG/OZFeeder",
  "TradesocioSG/OZGateway",
  "TradesocioSG/PXMFeeder",
  "TradesocioSG/GDSFeeder",
  "TradesocioSG/RedisFeeder",
  "TradesocioSG/VirtualDealer",
  "TradesocioSG/GlobalRHMService",
  "TradesocioSG/FeedHealthMonitor",
  "TradesocioSG/ObservabilityTicketBot",
  "TradesocioSG/StressRunner",
  "TradesocioSG/CommonLibraryLinux",
  "TradesocioSG/CommonLibraryWindows",
  "TradesocioSG/E2ETesting",
  "raibhaskarr/VirtualAssistant",
];

async function ghGet<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    headers: {
      Authorization: `Bearer ${GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
    },
  });
  if (!res.ok) throw new Error(`GitHub ${path}: ${res.status}`);
  return res.json() as Promise<T>;
}

interface GhDeployment {
  id: number;
  ref: string;
  sha: string;
  environment: string;
  description: string | null;
  created_at: string;
  creator: { login: string } | null;
}

interface GhDeploymentStatus {
  state: string;
  environment_url: string | null;
  created_at: string;
}

interface GhTag {
  name: string;
  commit: { sha: string };
}

export interface DeploymentRecord {
  repo: string;
  environment: string;
  ref: string;
  sha: string;
  version: string | null;
  status: string;
  environmentUrl: string | null;
  deployedAt: string;
  deployedBy: string;
}

async function fetchTagMap(repo: string): Promise<Map<string, string>> {
  try {
    const tags = await ghGet<GhTag[]>(`/repos/${repo}/tags?per_page=50`);
    const map = new Map<string, string>();
    for (const t of tags) map.set(t.commit.sha, t.name);
    return map;
  } catch {
    return new Map();
  }
}

async function latestPerEnv(repo: string): Promise<DeploymentRecord[]> {
  let deployments: GhDeployment[];
  try {
    deployments = await ghGet<GhDeployment[]>(`/repos/${repo}/deployments?per_page=30`);
  } catch {
    return [];
  }
  if (!Array.isArray(deployments) || deployments.length === 0) return [];

  // Keep only the latest deployment per environment
  const seen = new Map<string, GhDeployment>();
  for (const d of deployments) {
    if (!seen.has(d.environment)) seen.set(d.environment, d);
  }

  const tagMap = await fetchTagMap(repo);

  const results: DeploymentRecord[] = [];
  for (const dep of seen.values()) {
    let status = "unknown";
    let envUrl: string | null = null;
    try {
      const statuses = await ghGet<GhDeploymentStatus[]>(
        `/repos/${repo}/deployments/${dep.id}/statuses?per_page=1`,
      );
      if (statuses.length > 0) {
        status = statuses[0].state;
        envUrl = statuses[0].environment_url ?? null;
      }
    } catch {}
    results.push({
      repo,
      environment: dep.environment,
      ref: dep.ref,
      sha: dep.sha.slice(0, 7),
      version: tagMap.get(dep.sha) ?? null,
      status,
      environmentUrl: envUrl,
      deployedAt: dep.created_at,
      deployedBy: dep.creator?.login ?? "unknown",
    });
  }
  return results;
}

deploymentsRouter.get("/deployments", async (_req: Request, res: Response, next: NextFunction) => {
  if (!GITHUB_TOKEN) return res.status(503).json({ error: "GITHUB_TOKEN not configured." });
  try {
    const all = await Promise.all(TRACKED_REPOS.map(latestPerEnv));
    const deployments = all.flat().sort((a, b) =>
      new Date(b.deployedAt).getTime() - new Date(a.deployedAt).getTime()
    );
    res.json({ deployments });
  } catch (err) {
    next(err);
  }
});
