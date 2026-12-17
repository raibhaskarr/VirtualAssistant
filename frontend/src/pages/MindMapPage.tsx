import { useState, useEffect, useCallback } from "react";
import {
  api,
  type Project, type ProjectRepo,
  type GitHubPR, type GitHubIssue, type Signal,
} from "../api";
import { cn } from "../lib/utils";
import {
  RefreshCw, ChevronRight, GitPullRequest, AlertCircle,
  FolderGit2, MessageSquare, ExternalLink, GitMerge,
  Clock, CheckCircle2, XCircle, Circle, Zap, Tag,
} from "lucide-react";

// ── Helpers ───────────────────────────────────────────────────────────────────

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

/** Extract "owner/repo" from a GitHub remote URL. */
function repoNameFromUrl(url: string | null): string | null {
  if (!url) return null;
  const m = url.match(/github\.com[:/](.+?)(?:\.git)?$/);
  return m ? m[1] : null;
}

/** Initials avatar for a GitHub login. */
function Avatar({ login, size = 20 }: { login: string; size?: number }) {
  const initials = login.slice(0, 2).toUpperCase();
  const hue = [...login].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 0);
  return (
    <span
      className="inline-flex items-center justify-center rounded-full text-white font-bold shrink-0"
      style={{ width: size, height: size, fontSize: size * 0.4, background: `hsl(${hue},55%,50%)` }}
      title={login}
    >
      {initials}
    </span>
  );
}

// ── PR review state ───────────────────────────────────────────────────────────

function ReviewBadge({ state }: { state: GitHubPR["reviewState"] }) {
  if (state === "APPROVED") return (
    <span className="inline-flex items-center gap-1 text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded-full font-medium">
      <CheckCircle2 size={10} /> Approved
    </span>
  );
  if (state === "CHANGES_REQUESTED") return (
    <span className="inline-flex items-center gap-1 text-xs text-red-700 bg-red-50 border border-red-200 px-1.5 py-0.5 rounded-full font-medium">
      <XCircle size={10} /> Changes
    </span>
  );
  if (state === "PENDING") return (
    <span className="inline-flex items-center gap-1 text-xs text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded-full font-medium">
      <Clock size={10} /> Pending
    </span>
  );
  return (
    <span className="inline-flex items-center gap-1 text-xs text-zinc-500 bg-zinc-100 px-1.5 py-0.5 rounded-full">
      <Circle size={10} /> No review
    </span>
  );
}

// ── PR card ───────────────────────────────────────────────────────────────────

function PrCard({ pr }: { pr: GitHubPR }) {
  const leftColor = pr.reviewState === "APPROVED" ? "bg-emerald-500"
    : pr.reviewState === "CHANGES_REQUESTED" ? "bg-red-500"
    : pr.reviewState === "PENDING" ? "bg-amber-400"
    : "bg-zinc-300";

  return (
    <a
      href={pr.htmlUrl}
      target="_blank"
      rel="noopener noreferrer"
      className="flex gap-0 border border-zinc-200 rounded-xl bg-white hover:shadow-sm hover:border-zinc-300 transition-all overflow-hidden group"
    >
      <div className={cn("w-1 shrink-0 rounded-l-xl", leftColor)} />
      <div className="flex-1 px-3 py-3 space-y-1.5 min-w-0">
        <div className="flex items-start gap-2">
          <GitPullRequest size={13} className="text-indigo-500 mt-0.5 shrink-0" />
          <span className="text-sm font-medium text-zinc-800 leading-snug group-hover:text-indigo-700 transition-colors line-clamp-2 flex-1">
            {pr.title}
          </span>
          <ExternalLink size={11} className="text-zinc-300 group-hover:text-zinc-500 shrink-0 mt-0.5 transition-colors" />
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          <ReviewBadge state={pr.reviewState} />
          {pr.draft && (
            <span className="text-xs text-zinc-500 bg-zinc-100 px-1.5 py-0.5 rounded-full">Draft</span>
          )}
          <code className="text-xs text-zinc-400 bg-zinc-50 px-1.5 py-0.5 rounded border border-zinc-100 truncate max-w-24">
            {pr.head.ref}
          </code>
        </div>
        <div className="flex items-center gap-2">
          {pr.user && <Avatar login={pr.user.login} size={16} />}
          <span className="text-xs text-zinc-400">{pr.user?.login}</span>
          <span className="text-xs text-zinc-300 ml-auto">{timeAgo(pr.updatedAt)}</span>
        </div>
      </div>
    </a>
  );
}

// ── Issue card ────────────────────────────────────────────────────────────────

function IssueCard({ issue }: { issue: GitHubIssue }) {
  const priorityLabel = issue.labels.find((l) =>
    ["urgent", "critical", "high", "medium", "low"].includes(l.name.toLowerCase())
  );

  return (
    <a
      href={issue.htmlUrl}
      target="_blank"
      rel="noopener noreferrer"
      className="flex gap-0 border border-zinc-200 rounded-xl bg-white hover:shadow-sm hover:border-zinc-300 transition-all overflow-hidden group"
    >
      <div className="w-1 shrink-0 rounded-l-xl bg-zinc-300" />
      <div className="flex-1 px-3 py-3 space-y-1.5 min-w-0">
        <div className="flex items-start gap-2">
          <AlertCircle size={13} className="text-amber-500 mt-0.5 shrink-0" />
          <span className="text-sm font-medium text-zinc-800 leading-snug group-hover:text-indigo-700 transition-colors line-clamp-2 flex-1">
            {issue.title}
          </span>
          <ExternalLink size={11} className="text-zinc-300 group-hover:text-zinc-500 shrink-0 mt-0.5 transition-colors" />
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          {issue.labels.slice(0, 3).map((l) => (
            <span
              key={l.name}
              className="text-xs px-1.5 py-0.5 rounded-full border font-medium"
              style={{
                background: `#${l.color}22`,
                borderColor: `#${l.color}44`,
                color: `#${l.color}`,
              }}
            >
              {l.name}
            </span>
          ))}
          {priorityLabel && (
            <span className="text-xs text-zinc-400 ml-auto">#{issue.number}</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {issue.assignees[0] && <Avatar login={issue.assignees[0].login} size={16} />}
          <span className="text-xs text-zinc-400">{issue.assignees[0]?.login ?? issue.user?.login}</span>
          <span className="text-xs text-zinc-300 ml-auto">{timeAgo(issue.updatedAt)}</span>
        </div>
      </div>
    </a>
  );
}

// ── Repo card (project level) ─────────────────────────────────────────────────

function RepoCard({
  repo, prs, issues, onClick,
}: {
  repo: ProjectRepo;
  prs: GitHubPR[];
  issues: GitHubIssue[];
  onClick: () => void;
}) {
  const approved = prs.filter((p) => p.reviewState === "APPROVED").length;
  const needsReview = prs.filter((p) => p.reviewState === "PENDING" || p.reviewState === null).length;
  const changesRequested = prs.filter((p) => p.reviewState === "CHANGES_REQUESTED").length;
  const ghUrl = repo.remoteUrl;

  return (
    <button
      onClick={onClick}
      className="w-full text-left border border-zinc-200 rounded-2xl bg-white hover:shadow-md hover:border-indigo-200 transition-all p-4 space-y-3 group"
    >
      {/* Repo name */}
      <div className="flex items-center gap-2">
        <div className="w-8 h-8 rounded-lg bg-indigo-50 flex items-center justify-center shrink-0">
          <FolderGit2 size={15} className="text-indigo-500" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-zinc-800 truncate group-hover:text-indigo-700 transition-colors">
            {repo.name}
          </p>
          {ghUrl && (
            <p className="text-xs text-zinc-400 truncate">{repoNameFromUrl(ghUrl) ?? ghUrl}</p>
          )}
        </div>
        <ChevronRight size={14} className="text-zinc-300 group-hover:text-indigo-400 transition-colors shrink-0" />
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-lg bg-zinc-50 px-3 py-2 text-center">
          <p className="text-lg font-bold text-zinc-800">{prs.length}</p>
          <p className="text-xs text-zinc-400">Open PRs</p>
        </div>
        <div className="rounded-lg bg-zinc-50 px-3 py-2 text-center">
          <p className="text-lg font-bold text-zinc-800">{issues.length}</p>
          <p className="text-xs text-zinc-400">Issues</p>
        </div>
      </div>

      {/* PR review state breakdown */}
      {prs.length > 0 && (
        <div className="space-y-1">
          <div className="flex h-1.5 rounded-full overflow-hidden gap-0.5">
            {approved > 0 && <div className="bg-emerald-500 rounded-full" style={{ flex: approved }} />}
            {needsReview > 0 && <div className="bg-amber-400 rounded-full" style={{ flex: needsReview }} />}
            {changesRequested > 0 && <div className="bg-red-500 rounded-full" style={{ flex: changesRequested }} />}
          </div>
          <div className="flex gap-3 text-xs text-zinc-400">
            {approved > 0 && <span className="flex items-center gap-0.5"><span className="w-2 h-2 rounded-full bg-emerald-500 inline-block" />{approved} approved</span>}
            {needsReview > 0 && <span className="flex items-center gap-0.5"><span className="w-2 h-2 rounded-full bg-amber-400 inline-block" />{needsReview} pending</span>}
            {changesRequested > 0 && <span className="flex items-center gap-0.5"><span className="w-2 h-2 rounded-full bg-red-500 inline-block" />{changesRequested} changes</span>}
          </div>
        </div>
      )}
    </button>
  );
}

// ── Project card (top level) ──────────────────────────────────────────────────

const PROJECT_GRADIENTS = [
  "from-indigo-500 to-purple-600",
  "from-emerald-500 to-teal-600",
  "from-orange-500 to-rose-600",
  "from-sky-500 to-indigo-600",
  "from-violet-500 to-fuchsia-600",
  "from-amber-500 to-orange-600",
];

function ProjectCard({
  project, prs, issues, colorIdx, onClick,
}: {
  project: Project;
  prs: GitHubPR[];
  issues: GitHubIssue[];
  colorIdx: number;
  onClick: () => void;
}) {
  const gradient = PROJECT_GRADIENTS[colorIdx % PROJECT_GRADIENTS.length];
  const openPrs = prs.length;
  const openIssues = issues.length;
  const needsAttention = prs.filter((p) => p.reviewState === "CHANGES_REQUESTED").length;

  return (
    <button
      onClick={onClick}
      className="w-full text-left rounded-2xl border border-zinc-200 bg-white hover:shadow-lg transition-all overflow-hidden group"
    >
      {/* Gradient header */}
      <div className={cn("px-5 py-5 bg-gradient-to-br text-white relative overflow-hidden", gradient)}>
        <div className="absolute inset-0 opacity-10">
          <div className="absolute -right-6 -top-6 w-24 h-24 rounded-full border-4 border-white" />
          <div className="absolute -right-2 bottom-2 w-14 h-14 rounded-full border-2 border-white" />
        </div>
        <div className="relative">
          <p className="text-lg font-bold tracking-tight">{project.name}</p>
          {project.description && (
            <p className="text-sm text-white/70 mt-0.5 line-clamp-1">{project.description}</p>
          )}
        </div>
      </div>

      {/* Stats row */}
      <div className="grid grid-cols-3 divide-x divide-zinc-100 border-b border-zinc-100">
        <div className="px-4 py-3 text-center">
          <p className="text-xl font-bold text-zinc-800">{project.repos.length}</p>
          <p className="text-xs text-zinc-400">Repos</p>
        </div>
        <div className="px-4 py-3 text-center">
          <p className={cn("text-xl font-bold", openPrs > 0 ? "text-indigo-600" : "text-zinc-400")}>{openPrs}</p>
          <p className="text-xs text-zinc-400">Open PRs</p>
        </div>
        <div className="px-4 py-3 text-center">
          <p className={cn("text-xl font-bold", openIssues > 0 ? "text-amber-600" : "text-zinc-400")}>{openIssues}</p>
          <p className="text-xs text-zinc-400">Issues</p>
        </div>
      </div>

      {/* Footer */}
      <div className="px-4 py-3 flex items-center justify-between">
        {needsAttention > 0 ? (
          <span className="text-xs text-red-600 bg-red-50 border border-red-200 px-2 py-0.5 rounded-full font-medium">
            {needsAttention} PR{needsAttention > 1 ? "s" : ""} need changes
          </span>
        ) : (
          <span className="text-xs text-zinc-400">{timeAgo(project.updatedAt)}</span>
        )}
        <span className="text-xs text-indigo-600 font-medium flex items-center gap-1 group-hover:gap-2 transition-all">
          View <ChevronRight size={12} />
        </span>
      </div>
    </button>
  );
}

// ── Signal / discussion card ──────────────────────────────────────────────────

function SignalCard({ signal }: { signal: Signal }) {
  return (
    <div className="border border-zinc-100 rounded-xl bg-zinc-50 px-3 py-2.5 space-y-1.5">
      <div className="flex items-center gap-2">
        <span className="text-xs font-semibold text-zinc-700 truncate flex-1">{signal.topic}</span>
        <span className="text-xs text-zinc-400 shrink-0">{(signal.confidence * 100).toFixed(0)}%</span>
      </div>
      {signal.entry?.title && (
        <p className="text-xs text-zinc-500 line-clamp-2 leading-relaxed">{signal.entry.title}</p>
      )}
      <div className="flex items-center gap-1.5">
        {signal.urgency > 0.6 && (
          <Zap size={9} className="text-amber-500" />
        )}
        {signal.entry?.tags.slice(0, 2).map((t) => (
          <span key={t} className="text-xs text-zinc-400 bg-zinc-100 px-1.5 py-0.5 rounded-full flex items-center gap-0.5">
            <Tag size={8} /> {t}
          </span>
        ))}
        <span className="ml-auto text-xs text-zinc-300">{timeAgo(signal.createdAt)}</span>
      </div>
    </div>
  );
}

// ── Breadcrumb ────────────────────────────────────────────────────────────────

function Breadcrumb({ items }: { items: { label: string; onClick?: () => void }[] }) {
  return (
    <div className="flex items-center gap-1.5 text-sm">
      {items.map((item, i) => (
        <span key={i} className="flex items-center gap-1.5">
          {i > 0 && <ChevronRight size={13} className="text-zinc-300" />}
          {item.onClick ? (
            <button onClick={item.onClick} className="text-indigo-600 hover:text-indigo-800 font-medium transition-colors">
              {item.label}
            </button>
          ) : (
            <span className="text-zinc-700 font-semibold">{item.label}</span>
          )}
        </span>
      ))}
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

type Level = "projects" | "project" | "repo";

interface NavState {
  level: Level;
  project: Project | null;
  repo: ProjectRepo | null;
}

export default function MindMapPage() {
  const [nav, setNav] = useState<NavState>({ level: "projects", project: null, repo: null });
  const [projects, setProjects] = useState<Project[]>([]);
  const [allPrs, setAllPrs] = useState<GitHubPR[]>([]);
  const [allIssues, setAllIssues] = useState<GitHubIssue[]>([]);
  const [signals, setSignals] = useState<Signal[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const [projRes, prRes, issueRes, sigRes] = await Promise.allSettled([
        api.listProjects(),
        api.listGitHubPrs({ limit: 100 }),
        api.listGitHubIssues({ limit: 100 }),
        api.listSignals({ limit: 50 }),
      ]);
      if (projRes.status === "fulfilled") setProjects(projRes.value.projects);
      if (prRes.status === "fulfilled") setAllPrs(prRes.value.prs);
      if (issueRes.status === "fulfilled") setAllIssues(issueRes.value.issues);
      if (sigRes.status === "fulfilled") setSignals(sigRes.value.signals);
      if (projRes.status === "rejected") throw new Error("Failed to load projects");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load");
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  // ── Helpers to get PRs/issues for a repo ────────────────────────────────
  function prsForRepo(repo: ProjectRepo): GitHubPR[] {
    const name = repoNameFromUrl(repo.remoteUrl);
    if (!name) return [];
    return allPrs.filter((p) => p.repo === name || p.repoName === repo.name);
  }

  function issuesForRepo(repo: ProjectRepo): GitHubIssue[] {
    const name = repoNameFromUrl(repo.remoteUrl);
    if (!name) return [];
    return allIssues.filter((i) => i.repo === name || i.repoName === repo.name);
  }

  function prsForProject(project: Project): GitHubPR[] {
    return project.repos.flatMap(prsForRepo);
  }

  function issuesForProject(project: Project): GitHubIssue[] {
    return project.repos.flatMap(issuesForRepo);
  }

  // ── Loading / error ──────────────────────────────────────────────────────
  if (loading) return (
    <div className="flex items-center justify-center h-full bg-zinc-50">
      <div className="flex flex-col items-center gap-3">
        <RefreshCw size={22} className="text-indigo-400 animate-spin" />
        <p className="text-sm text-zinc-400">Loading projects…</p>
      </div>
    </div>
  );

  if (error) return (
    <div className="flex items-center justify-center h-full bg-zinc-50">
      <div className="text-center space-y-2">
        <p className="text-sm text-red-500">{error}</p>
        <button onClick={load} className="text-xs text-indigo-600 underline">Retry</button>
      </div>
    </div>
  );

  // ── Level: Repo detail ───────────────────────────────────────────────────
  if (nav.level === "repo" && nav.project && nav.repo) {
    const prs = prsForRepo(nav.repo);
    const issues = issuesForRepo(nav.repo);
    const ghUrl = nav.repo.remoteUrl;

    return (
      <div className="flex flex-col h-full bg-zinc-50 overflow-hidden">
        {/* Header */}
        <div className="shrink-0 px-6 py-4 bg-white border-b border-zinc-200 flex items-center justify-between gap-4">
          <div className="space-y-1">
            <Breadcrumb items={[
              { label: "Projects", onClick: () => setNav({ level: "projects", project: null, repo: null }) },
              { label: nav.project.name, onClick: () => setNav({ level: "project", project: nav.project, repo: null }) },
              { label: nav.repo.name },
            ]} />
            <p className="text-xs text-zinc-400">{prs.length} open PRs · {issues.length} open issues</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {ghUrl && (
              <a href={ghUrl} target="_blank" rel="noopener noreferrer"
                className="text-xs text-zinc-500 hover:text-indigo-600 flex items-center gap-1 border border-zinc-200 px-3 py-1.5 rounded-lg hover:border-indigo-200 transition-colors">
                <ExternalLink size={12} /> GitHub
              </a>
            )}
            <button onClick={load} className="text-zinc-400 hover:text-zinc-700 p-1.5 rounded-lg hover:bg-zinc-100 transition-colors">
              <RefreshCw size={14} />
            </button>
          </div>
        </div>

        {/* Two-column PRs + Issues */}
        <div className="flex-1 overflow-hidden grid grid-cols-2 divide-x divide-zinc-200">

          {/* PRs column */}
          <div className="overflow-y-auto">
            <div className="sticky top-0 bg-white/90 backdrop-blur-sm px-5 py-3 border-b border-zinc-100 flex items-center gap-2">
              <GitPullRequest size={15} className="text-indigo-500" />
              <span className="text-sm font-semibold text-zinc-700">Pull Requests</span>
              <span className="ml-auto text-xs text-zinc-400">{prs.length}</span>
            </div>
            <div className="p-4 space-y-3">
              {prs.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-12 text-zinc-300 gap-2">
                  <GitMerge size={28} />
                  <p className="text-sm">No open PRs</p>
                </div>
              ) : prs.map((pr) => <PrCard key={`${pr.repo}-${pr.number}`} pr={pr} />)}
            </div>
          </div>

          {/* Issues column */}
          <div className="overflow-y-auto">
            <div className="sticky top-0 bg-white/90 backdrop-blur-sm px-5 py-3 border-b border-zinc-100 flex items-center gap-2">
              <AlertCircle size={15} className="text-amber-500" />
              <span className="text-sm font-semibold text-zinc-700">Issues</span>
              <span className="ml-auto text-xs text-zinc-400">{issues.length}</span>
            </div>
            <div className="p-4 space-y-3">
              {issues.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-12 text-zinc-300 gap-2">
                  <CheckCircle2 size={28} />
                  <p className="text-sm">No open issues</p>
                </div>
              ) : issues.map((issue) => <IssueCard key={`${issue.repo}-${issue.number}`} issue={issue} />)}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ── Level: Project detail ────────────────────────────────────────────────
  if (nav.level === "project" && nav.project) {
    const project = nav.project;

    return (
      <div className="flex flex-col h-full bg-zinc-50 overflow-hidden">
        {/* Header */}
        <div className="shrink-0 px-6 py-4 bg-white border-b border-zinc-200 flex items-center justify-between gap-4">
          <div className="space-y-1">
            <Breadcrumb items={[
              { label: "Projects", onClick: () => setNav({ level: "projects", project: null, repo: null }) },
              { label: project.name },
            ]} />
            {project.description && (
              <p className="text-xs text-zinc-400">{project.description}</p>
            )}
          </div>
          <button onClick={load} className="text-zinc-400 hover:text-zinc-700 p-1.5 rounded-lg hover:bg-zinc-100 transition-colors shrink-0">
            <RefreshCw size={14} />
          </button>
        </div>

        {/* Body: repos grid + signals sidebar */}
        <div className="flex-1 overflow-hidden flex gap-0">

          {/* Repos grid */}
          <div className="flex-1 overflow-y-auto p-6">
            <div className="flex items-center gap-2 mb-4">
              <FolderGit2 size={15} className="text-zinc-500" />
              <h2 className="text-sm font-semibold text-zinc-700">Repositories</h2>
              <span className="text-xs text-zinc-400">{project.repos.length}</span>
            </div>
            {project.repos.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 text-zinc-300 gap-2">
                <FolderGit2 size={32} />
                <p className="text-sm">No repositories in this project</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4">
                {project.repos.map((repo) => (
                  <RepoCard
                    key={repo.id}
                    repo={repo}
                    prs={prsForRepo(repo)}
                    issues={issuesForRepo(repo)}
                    onClick={() => setNav({ level: "repo", project, repo })}
                  />
                ))}
              </div>
            )}
          </div>

          {/* Signals sidebar */}
          <aside className="w-72 shrink-0 border-l border-zinc-200 bg-white overflow-y-auto">
            <div className="sticky top-0 bg-white px-4 py-3 border-b border-zinc-100 flex items-center gap-2">
              <MessageSquare size={14} className="text-zinc-500" />
              <span className="text-sm font-semibold text-zinc-700">Discussion Points</span>
              <span className="ml-auto text-xs text-zinc-400">{signals.length}</span>
            </div>
            <div className="p-3 space-y-2">
              {signals.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-10 text-zinc-300 gap-2">
                  <MessageSquare size={24} />
                  <p className="text-xs text-center">No signals yet. Capture team discussions to see them here.</p>
                </div>
              ) : signals.map((s) => <SignalCard key={s.id} signal={s} />)}
            </div>
          </aside>
        </div>
      </div>
    );
  }

  // ── Level: Projects overview ─────────────────────────────────────────────
  return (
    <div className="flex flex-col h-full bg-zinc-50 overflow-hidden">
      {/* Header */}
      <div className="shrink-0 px-6 py-4 bg-white border-b border-zinc-200 flex items-center justify-between">
        <div>
          <h1 className="text-base font-semibold text-zinc-800">Projects</h1>
          <p className="text-xs text-zinc-400">{projects.length} project{projects.length !== 1 ? "s" : ""} · {allPrs.length} open PRs · {allIssues.length} open issues</p>
        </div>
        <button onClick={load} className="text-zinc-400 hover:text-zinc-700 p-1.5 rounded-lg hover:bg-zinc-100 transition-colors">
          <RefreshCw size={14} />
        </button>
      </div>

      {/* Projects grid */}
      <div className="flex-1 overflow-y-auto p-6">
        {projects.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full gap-3 text-zinc-300">
            <FolderGit2 size={40} />
            <p className="text-sm">No projects yet. Create one in the Projects page.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
            {projects.map((project, i) => (
              <ProjectCard
                key={project.id}
                project={project}
                prs={prsForProject(project)}
                issues={issuesForProject(project)}
                colorIdx={i}
                onClick={() => setNav({ level: "project", project, repo: null })}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
