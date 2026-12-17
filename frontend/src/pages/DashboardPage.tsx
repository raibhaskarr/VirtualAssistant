import { useState, useEffect, useCallback } from "react";
import { Link } from "react-router-dom";
import { api, type AgentTask, type DeploymentRecord, type GitHubPR, type GitHubIssue } from "../api";
import { cn } from "../lib/utils";
import { Bot, RefreshCw, GitPullRequest, Rocket, GitBranch, ExternalLink, AlertCircle } from "lucide-react";

function timeAgo(iso: string) {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function runningDuration(iso: string) {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m`;
}

function repoShort(full: string) {
  return full.includes("/") ? full.split("/").slice(-1)[0] : full;
}

function repoName(task: AgentTask) {
  if (task.githubRepo) return repoShort(task.githubRepo);
  if (task.repoPath) return task.repoPath.split("/").slice(-1)[0];
  return "—";
}

function latestAgentName(task: AgentTask): string {
  const run = task.runs[task.runs.length - 1];
  if (!run) return "—";
  const map: Record<string, string> = {
    "claude-code": "Claude Code",
    "gemini-cli": "Gemini CLI",
    "codex": "Codex",
  };
  return map[run.agent] ?? run.agent;
}

function SectionCard({ title, icon, children }: { title: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="bg-white border border-zinc-200 rounded-xl shadow-sm overflow-hidden">
      <div className="flex items-center gap-2 px-4 py-3 border-b border-zinc-100 bg-zinc-50">
        <span className="text-zinc-500">{icon}</span>
        <h2 className="text-sm font-semibold text-zinc-800">{title}</h2>
      </div>
      <div className="divide-y divide-zinc-100">{children}</div>
    </div>
  );
}

function EmptyRow({ text }: { text: string }) {
  return (
    <div className="px-4 py-6 text-center text-sm text-zinc-400">{text}</div>
  );
}

function TaskStatusDot({ status }: { status: string }) {
  const cls =
    status === "RUNNING" ? "bg-blue-500 animate-pulse" :
    status === "PENDING" ? "bg-amber-400" :
    status === "DONE" ? "bg-emerald-500" :
    "bg-red-500";
  return <span className={cn("inline-block w-2 h-2 rounded-full shrink-0", cls)} />;
}

function TaskStatusBadge({ status }: { status: string }) {
  const cls =
    status === "DONE" ? "bg-emerald-100 text-emerald-700" :
    status === "FAILED" ? "bg-red-100 text-red-700" :
    status === "RUNNING" ? "bg-blue-100 text-blue-700" :
    "bg-zinc-100 text-zinc-600";
  return (
    <span className={cn("text-xs font-medium px-2 py-0.5 rounded-full", cls)}>{status}</span>
  );
}

function DeployStatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    success: "bg-emerald-100 text-emerald-700",
    failure: "bg-red-100 text-red-700",
    error: "bg-red-100 text-red-700",
    pending: "bg-amber-100 text-amber-700",
    inactive: "bg-zinc-100 text-zinc-500",
  };
  return (
    <span className={cn("text-xs font-medium px-2 py-0.5 rounded-full", styles[status] ?? "bg-zinc-100 text-zinc-400")}>
      {status}
    </span>
  );
}

function ReviewBadge({ state }: { state: GitHubPR["reviewState"] }) {
  if (state === "APPROVED") return <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700">Approved</span>;
  if (state === "CHANGES_REQUESTED") return <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-red-100 text-red-700">Changes</span>;
  if (state === "PENDING") return <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-amber-100 text-amber-700">Pending</span>;
  return <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-zinc-100 text-zinc-500">No review</span>;
}

function ActiveAgents({ tasks }: { tasks: AgentTask[] }) {
  const active = tasks.filter((t) => t.status === "RUNNING" || t.status === "PENDING");
  return (
    <SectionCard title="Active Agents" icon={<Bot size={14} />}>
      {active.length === 0 ? (
        <EmptyRow text="No active agents" />
      ) : (
        active.map((t) => (
          <Link key={t.id} to="/agent-queue" className="flex items-center gap-3 px-4 py-3 hover:bg-zinc-50 transition-colors">
            <TaskStatusDot status={t.status} />
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 mb-0.5">
                <span className="text-xs font-mono text-zinc-400">#{t.number ?? t.id.slice(0, 6)}</span>
                <span className="text-xs text-zinc-400 bg-zinc-100 px-1.5 py-0.5 rounded">{repoName(t)}</span>
              </div>
              <p className="text-sm text-zinc-800 font-medium truncate">{t.title}</p>
              <p className="text-xs text-zinc-400 mt-0.5">{latestAgentName(t)}</p>
            </div>
            <div className="shrink-0 text-right">
              <TaskStatusBadge status={t.status} />
              <p className="text-xs text-zinc-400 mt-1">{runningDuration(t.createdAt)}</p>
            </div>
          </Link>
        ))
      )}
    </SectionCard>
  );
}

function RecentCompletions({ tasks }: { tasks: AgentTask[] }) {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  const recent = tasks
    .filter((t) => (t.status === "DONE" || t.status === "FAILED") && new Date(t.updatedAt).getTime() > cutoff)
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
    .slice(0, 10);

  return (
    <SectionCard title="Recent Completions (24h)" icon={<RefreshCw size={14} />}>
      {recent.length === 0 ? (
        <EmptyRow text="No completions in the last 24h" />
      ) : (
        recent.map((t) => (
          <Link key={t.id} to="/agent-queue" className="flex items-center gap-3 px-4 py-3 hover:bg-zinc-50 transition-colors">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 mb-0.5">
                <TaskStatusBadge status={t.status} />
                <span className="text-xs text-zinc-400 bg-zinc-100 px-1.5 py-0.5 rounded">{repoName(t)}</span>
              </div>
              <p className="text-sm text-zinc-700 truncate">{t.title}</p>
            </div>
            <span className="text-xs text-zinc-400 shrink-0">{timeAgo(t.updatedAt)}</span>
          </Link>
        ))
      )}
    </SectionCard>
  );
}

function RecentDeployments({ deployments }: { deployments: DeploymentRecord[] }) {
  const recent = [...deployments]
    .sort((a, b) => new Date(b.deployedAt).getTime() - new Date(a.deployedAt).getTime())
    .slice(0, 5);

  return (
    <SectionCard title="Recent Deployments" icon={<Rocket size={14} />}>
      {recent.length === 0 ? (
        <EmptyRow text="No deployments" />
      ) : (
        recent.map((d, i) => (
          <div key={i} className="flex items-center gap-3 px-4 py-3">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 mb-0.5">
                <span className="text-sm font-medium text-zinc-800">{repoShort(d.repo)}</span>
                <span className="text-xs bg-purple-50 text-purple-700 px-2 py-0.5 rounded-full font-medium">{d.environment}</span>
                <DeployStatusBadge status={d.status} />
              </div>
              <div className="flex items-center gap-1 text-xs text-zinc-400">
                <GitBranch size={10} />
                <span className="font-mono">{d.ref}</span>
                <span className="mx-1">·</span>
                <span>{d.deployedBy}</span>
              </div>
            </div>
            <span className="text-xs text-zinc-400 shrink-0">{timeAgo(d.deployedAt)}</span>
          </div>
        ))
      )}
    </SectionCard>
  );
}

function OpenPRs({ prs }: { prs: GitHubPR[] }) {
  return (
    <SectionCard title="Open PRs" icon={<GitPullRequest size={14} />}>
      {prs.length === 0 ? (
        <EmptyRow text="No open PRs" />
      ) : (
        prs.map((pr) => (
          <a key={`${pr.repo}#${pr.number}`} href={pr.htmlUrl} target="_blank" rel="noreferrer"
            className="flex items-start gap-3 px-4 py-3 hover:bg-zinc-50 transition-colors">
            <img src={pr.user.avatarUrl} alt={pr.user.login} className="w-6 h-6 rounded-full shrink-0 mt-0.5" />
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 mb-0.5 flex-wrap">
                <span className="text-xs text-zinc-400 font-mono">{repoShort(pr.repo)}#{pr.number}</span>
                <ReviewBadge state={pr.reviewState} />
                {pr.draft && (
                  <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-zinc-100 text-zinc-500">Draft</span>
                )}
              </div>
              <p className="text-sm text-zinc-800 truncate">{pr.title}</p>
              <p className="text-xs text-zinc-400 mt-0.5">{pr.user.login}</p>
            </div>
            <ExternalLink size={12} className="text-zinc-300 shrink-0 mt-1" />
          </a>
        ))
      )}
    </SectionCard>
  );
}

function IssuesSummary({ issues }: { issues: GitHubIssue[] }) {
  const byRepo: Record<string, number> = {};
  for (const issue of issues) {
    byRepo[issue.repo] = (byRepo[issue.repo] ?? 0) + 1;
  }
  const entries = Object.entries(byRepo).sort((a, b) => b[1] - a[1]);

  return (
    <SectionCard title="Open Issues by Repo" icon={<AlertCircle size={14} />}>
      {entries.length === 0 ? (
        <EmptyRow text="No open issues" />
      ) : (
        <div className="px-4 py-3 flex flex-wrap gap-2">
          {entries.map(([repo, count]) => (
            <Link key={repo} to="/tickets"
              className="flex items-center gap-1.5 px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-100 rounded-full text-xs font-medium transition-colors">
              <span>{repoShort(repo)}</span>
              <span className="bg-indigo-200 text-indigo-800 rounded-full px-1.5 py-0.5 text-xs font-bold">{count}</span>
            </Link>
          ))}
        </div>
      )}
    </SectionCard>
  );
}

export default function DashboardPage() {
  const [tasks, setTasks] = useState<AgentTask[]>([]);
  const [deployments, setDeployments] = useState<DeploymentRecord[]>([]);
  const [prs, setPrs] = useState<GitHubPR[]>([]);
  const [issues, setIssues] = useState<GitHubIssue[]>([]);
  const [loading, setLoading] = useState(true);
  const [lastRefresh, setLastRefresh] = useState(Date.now());

  const hasActive = tasks.some((t) => t.status === "RUNNING" || t.status === "PENDING");

  const loadAll = useCallback(async () => {
    try {
      const [tasksRes, deploymentsRes, prsRes, issuesRes] = await Promise.allSettled([
        api.listAgentTasks(),
        api.listDeployments(),
        api.listGitHubPrs({ limit: 10 }),
        api.listGitHubIssues({ limit: 100 }),
      ]);
      if (tasksRes.status === "fulfilled") setTasks(tasksRes.value.tasks);
      if (deploymentsRes.status === "fulfilled") setDeployments(deploymentsRes.value.deployments);
      if (prsRes.status === "fulfilled") setPrs(prsRes.value.prs);
      if (issuesRes.status === "fulfilled") setIssues(issuesRes.value.issues);
    } finally {
      setLoading(false);
      setLastRefresh(Date.now());
    }
  }, []);

  useEffect(() => { loadAll(); }, [loadAll]);

  useEffect(() => {
    if (!hasActive) return;
    const id = setInterval(() => { loadAll(); }, 5000);
    return () => clearInterval(id);
  }, [hasActive, loadAll]);

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="bg-white border-b border-zinc-200 px-6 py-4 shrink-0 flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold text-zinc-900">Dashboard</h1>
          <p className="text-xs text-zinc-400">Team overview · refreshed {timeAgo(new Date(lastRefresh).toISOString())}</p>
        </div>
        <button
          onClick={loadAll}
          className="flex items-center gap-1.5 text-xs px-3 py-1.5 border border-zinc-200 rounded-lg text-zinc-600 hover:bg-zinc-50 transition-colors"
        >
          <RefreshCw size={12} className={cn(loading && "animate-spin")} /> Refresh
        </button>
      </div>

      {loading ? (
        <div className="flex-1 flex items-center justify-center text-zinc-400 text-sm">Loading dashboard…</div>
      ) : (
        <div className="flex-1 overflow-y-auto px-6 py-5">
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-5 max-w-7xl mx-auto">
            {/* Left column */}
            <div className="space-y-5">
              <ActiveAgents tasks={tasks} />
              <RecentCompletions tasks={tasks} />
            </div>
            {/* Right column */}
            <div className="space-y-5">
              <RecentDeployments deployments={deployments} />
              <OpenPRs prs={prs} />
              <IssuesSummary issues={issues} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
