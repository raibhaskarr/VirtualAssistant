#!/usr/bin/env tsx
/**
 * Ingest git commit history from GitHub repos into the VA knowledge base.
 *
 * Usage (from backend/ directory):
 *   npx tsx scripts/ingest-git-history.ts [options]
 *
 * Options:
 *   --org <name>     GitHub org/user to discover all repos from (repeatable)
 *   --repo <owner/name>  Specific repo (repeatable)
 *   --since <date>   ISO date, default: 365 days ago
 *   --dry-run        Print without writing to DB
 *   --delay <ms>     ms between GitHub API calls (default 300)
 *
 * Required env:
 *   DATABASE_URL, MCP_USER_EMAIL
 *   GITHUB_TOKEN     Personal access token (needed for private repos + 5000 req/hr)
 */

import path from "path";
import dotenv from "dotenv";
dotenv.config({ path: path.resolve(__dirname, "../../.env") });
import { PrismaClient } from "@prisma/client";
import { captureEntry } from "../src/modules/entries/entries.service";
import { logger } from "../src/config/logger";

const prisma = new PrismaClient({ log: ["error"] });

// ── CLI arg parsing ──────────────────────────────────────────────────────────

const argv = process.argv.slice(2);

function flagValues(flag: string): string[] {
  const values: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === flag && argv[i + 1]) values.push(argv[++i]);
  }
  return values;
}

function flagValue(flag: string, defaultVal?: string): string | undefined {
  const idx = argv.indexOf(flag);
  return idx !== -1 && argv[idx + 1] ? argv[idx + 1] : defaultVal;
}

const orgs = flagValues("--org");
const explicitRepos = flagValues("--repo");
const dryRun = argv.includes("--dry-run");
const delayMs = Number(flagValue("--delay", "300"));
const sinceArg = flagValue("--since");
const sinceDate = sinceArg
  ? new Date(sinceArg)
  : new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);

if (orgs.length === 0 && explicitRepos.length === 0) {
  console.error(
    "Usage: npx tsx scripts/ingest-git-history.ts --org TradesocioSG [--org PravnyaAdmin] [--repo owner/name] [--since 2024-01-01] [--dry-run]"
  );
  process.exit(1);
}

// ── GitHub API helpers ───────────────────────────────────────────────────────

const GITHUB_TOKEN = process.env["GITHUB_TOKEN"];
const BASE = "https://api.github.com";

const headers: Record<string, string> = {
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": "va-ingest-script/1.0",
};
if (GITHUB_TOKEN) headers["Authorization"] = `Bearer ${GITHUB_TOKEN}`;

async function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function ghFetch<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers });
  if (res.status === 403 || res.status === 429) {
    const reset = res.headers.get("x-ratelimit-reset");
    const wait = reset ? (Number(reset) * 1000 - Date.now() + 2000) : 60_000;
    console.warn(`Rate limited. Waiting ${Math.round(wait / 1000)}s…`);
    await sleep(wait);
    return ghFetch<T>(url);
  }
  if (!res.ok) throw new Error(`GitHub API ${res.status} for ${url}: ${await res.text()}`);
  return res.json() as Promise<T>;
}

interface GhRepo {
  full_name: string;
  private: boolean;
  archived: boolean;
  fork: boolean;
  default_branch: string;
}

interface GhCommit {
  sha: string;
  commit: {
    message: string;
    author: { name: string; email: string; date: string };
    committer: { name: string; date: string };
  };
  author: { login: string } | null;
  html_url: string;
}

async function listOrgRepos(org: string): Promise<GhRepo[]> {
  const repos: GhRepo[] = [];
  let page = 1;
  while (true) {
    const url = `${BASE}/orgs/${org}/repos?per_page=100&page=${page}&type=all`;
    const batch = await ghFetch<GhRepo[]>(url).catch(async () => {
      // fall back to user repos if not an org
      const userUrl = `${BASE}/users/${org}/repos?per_page=100&page=${page}`;
      return ghFetch<GhRepo[]>(userUrl);
    });
    if (batch.length === 0) break;
    repos.push(...batch);
    if (batch.length < 100) break;
    page++;
    await sleep(delayMs);
  }
  return repos;
}

async function listRepoCommits(
  repoFullName: string,
  since: Date,
  defaultBranch: string,
): Promise<GhCommit[]> {
  const commits: GhCommit[] = [];
  let page = 1;
  const sinceIso = since.toISOString();
  while (true) {
    const url = `${BASE}/repos/${repoFullName}/commits?sha=${defaultBranch}&since=${sinceIso}&per_page=100&page=${page}`;
    let batch: GhCommit[];
    try {
      batch = await ghFetch<GhCommit[]>(url);
    } catch (err) {
      console.warn(`  [skip] ${repoFullName}: ${(err as Error).message}`);
      break;
    }
    if (batch.length === 0) break;
    commits.push(...batch);
    if (batch.length < 100) break;
    page++;
    await sleep(delayMs);
  }
  return commits;
}

// ── Deduplication ────────────────────────────────────────────────────────────

async function fetchKnownShas(userId: string, repoFullName: string): Promise<Set<string>> {
  const existing = await prisma.entry.findMany({
    where: {
      userId,
      tags: { has: "commit" },
      // Filter to this repo using the metadata JSON — Postgres jsonb @> operator via Prisma raw
      // Fall back to tag-based filter + post-filter since Prisma json filter support varies
    },
    select: { metadata: true },
  });
  const set = new Set<string>();
  for (const e of existing) {
    const m = e.metadata as Record<string, unknown> | null;
    if (m && m["repo"] === repoFullName && typeof m["sha"] === "string") {
      set.add(m["sha"]);
    }
  }
  return set;
}

// ── Entry builder ────────────────────────────────────────────────────────────

function buildCommitEntry(
  commit: GhCommit,
  repoFullName: string,
): { text: string; title: string; tags: string[] } {
  const sha7 = commit.sha.slice(0, 7);
  const firstLine = commit.commit.message.split("\n")[0] ?? "";
  const body = commit.commit.message.slice(firstLine.length).trim();
  const author = commit.author?.login ?? commit.commit.author.name;
  const date = new Date(commit.commit.author.date).toISOString().slice(0, 10);
  const repoShort = repoFullName.split("/")[1] ?? repoFullName;

  const lines = [
    `Commit ${sha7} by ${author} on ${date} in ${repoFullName}`,
    `Summary: ${firstLine}`,
  ];
  if (body) lines.push(`\n${body}`);

  return {
    title: `${sha7} ${firstLine} — ${repoShort}`,
    text: lines.join("\n"),
    tags: ["github", "commit", repoShort],
  };
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const mcpEmail = process.env["MCP_USER_EMAIL"];
  if (!mcpEmail) {
    console.error("MCP_USER_EMAIL env var is required");
    process.exit(1);
  }

  const user = await prisma.user.findUnique({ where: { email: mcpEmail } });
  if (!user) {
    console.error(`No user found with email ${mcpEmail}`);
    process.exit(1);
  }

  console.log(`Bot user: ${user.email} (${user.id})`);
  console.log(`Since: ${sinceDate.toISOString().slice(0, 10)}`);
  console.log(`Dry run: ${dryRun}`);
  if (!GITHUB_TOKEN) console.warn("GITHUB_TOKEN not set — rate limit: 60 req/hr, private repos inaccessible");

  // Collect all repos to process
  const reposToProcess: GhRepo[] = [];

  for (const org of orgs) {
    console.log(`\nDiscovering repos in ${org}…`);
    const repos = await listOrgRepos(org);
    const active = repos.filter((r) => !r.archived);
    console.log(`  Found ${active.length} active repos (${repos.length - active.length} archived, skipped)`);
    reposToProcess.push(...active);
    await sleep(delayMs);
  }

  for (const repoFull of explicitRepos) {
    const [owner, name] = repoFull.split("/");
    if (!owner || !name) {
      console.warn(`Invalid repo format (expected owner/name): ${repoFull}`);
      continue;
    }
    const repoInfo = await ghFetch<GhRepo>(`${BASE}/repos/${repoFull}`).catch(() => null);
    if (!repoInfo) {
      console.warn(`Could not fetch repo info for ${repoFull} — skipping`);
      continue;
    }
    reposToProcess.push(repoInfo);
    await sleep(delayMs);
  }

  // Deduplicate repos list
  const seen = new Set<string>();
  const uniqueRepos = reposToProcess.filter((r) => {
    if (seen.has(r.full_name)) return false;
    seen.add(r.full_name);
    return true;
  });

  console.log(`\nTotal repos to process: ${uniqueRepos.length}`);

  let totalIngested = 0;
  let totalSkipped = 0;

  for (const repo of uniqueRepos) {
    console.log(`\n── ${repo.full_name} (${repo.default_branch}) ──`);

    const commits = await listRepoCommits(repo.full_name, sinceDate, repo.default_branch);
    if (commits.length === 0) {
      console.log(`  No commits since ${sinceDate.toISOString().slice(0, 10)}`);
      continue;
    }

    // Load known SHAs for deduplication (one DB query per repo)
    const knownShas = await fetchKnownShas(user.id, repo.full_name);

    let ingested = 0;
    let skipped = 0;

    for (const commit of commits) {
      if (knownShas.has(commit.sha)) {
        skipped++;
        continue;
      }

      const entry = buildCommitEntry(commit, repo.full_name);

      if (dryRun) {
        console.log(`  [dry] ${entry.title}`);
        ingested++;
        continue;
      }

      try {
        await captureEntry({
          text: entry.text,
          title: entry.title,
          source: "API",
          tags: entry.tags,
          metadata: {
            githubEvent: "commit_history",
            sha: commit.sha,
            repo: repo.full_name,
            author: commit.author?.login ?? commit.commit.author.name,
            authorDate: commit.commit.author.date,
            url: commit.html_url,
          },
          userId: user.id,
        });
        ingested++;
        process.stdout.write(".");
      } catch (err) {
        console.warn(`\n  [error] ${commit.sha.slice(0, 7)}: ${(err as Error).message}`);
      }

      await sleep(delayMs);
    }

    console.log(`\n  ${ingested} ingested, ${skipped} already existed (${commits.length} total)`);
    totalIngested += ingested;
    totalSkipped += skipped;
  }

  console.log(`\n${"═".repeat(50)}`);
  console.log(`Done. ${totalIngested} commits ingested, ${totalSkipped} skipped across ${uniqueRepos.length} repos.`);

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  prisma.$disconnect().finally(() => process.exit(1));
});
