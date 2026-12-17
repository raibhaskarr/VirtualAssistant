import { useState, useEffect, useCallback } from "react";
import { api, type GitHubPR, type AgentTask, type AgentName } from "../api";
import { cn } from "../lib/utils";
import {
  RefreshCw, ExternalLink, X, Search, Filter, GitPullRequest,
  CheckCircle, XCircle, Clock, MinusCircle, GitBranch, Bot, ChevronRight,
} from "lucide-react";

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

type ReviewState = GitHubPR["reviewState"];

function ReviewBadge({ state }: { state: ReviewState }) {
  if (state === "APPROVED")
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-xs font-medium border border-emerald-200">
        <CheckCircle size={10} /> Approved
      </span>
    );
  if (state === "CHANGES_REQUESTED")
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-red-50 text-red-700 text-xs font-medium border border-red-200">
        <XCircle size={10} /> Changes requested
      </span>
    );
  if (state === "PENDING")
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-amber-50 text-amber-700 text-xs font-medium border border-amber-200">
        <Clock size={10} /> Review pending
      </span>
    );
  return (
    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-zinc-100 text-zinc-500 text-xs font-medium border border-zinc-200">
      <MinusCircle size={10} /> No review
    </span>
  );
}

function LabelChip({ label }: { label: { name: string; color: string } }) {
  const bg = `#${label.color}22`;
  const text = `#${label.color}`;
  return (
    <span
      style={{ background: bg, color: text, borderColor: `#${label.color}44` }}
      className="inline-flex items-center px-1.5 py-0.5 rounded-full text-xs font-medium border"
    >
      {label.name}
    </span>
  );
}

function PrCard({ pr, selected, onClick }: { pr: GitHubPR; selected: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "w-full text-left px-4 py-3 border-b border-zinc-100 hover:bg-zinc-50 transition-colors",
        selected && "bg-indigo-50 border-l-2 border-l-indigo-500",
      )}
    >
      <div className="flex items-start gap-2">
        <GitPullRequest size={13} className="text-indigo-400 shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 mb-0.5 flex-wrap">
            <span className="text-xs font-mono text-zinc-400">#{pr.number}</span>
            <span className="text-xs text-zinc-400">{pr.repoName}</span>
            {pr.draft && (
              <span className="inline-flex items-center px-1.5 py-0.5 rounded-full bg-zinc-100 text-zinc-500 text-xs font-medium border border-zinc-200">
                Draft
              </span>
            )}
            <ReviewBadge state={pr.reviewState} />
          </div>
          <p className="text-sm font-medium text-zinc-800 leading-snug truncate">{pr.title}</p>
          {pr.labels.length > 0 && (
            <div className="flex flex-wrap gap-1 mt-1">
              {pr.labels.slice(0, 2).map((l) => <LabelChip key={l.name} label={l} />)}
              {pr.labels.length > 2 && <span className="text-xs text-zinc-400">+{pr.labels.length - 2}</span>}
            </div>
          )}
          <div className="flex items-center gap-2 mt-1 text-xs text-zinc-400">
            <span className="flex items-center gap-0.5">
              <img src={pr.user.avatarUrl} alt={pr.user.login} className="w-3.5 h-3.5 rounded-full inline" />
              {pr.user.login}
            </span>
            <span className="flex items-center gap-0.5">
              <GitBranch size={10} />
              &#8592; {pr.base.ref}
            </span>
            <span className="ml-auto">{timeAgo(pr.updatedAt)}</span>
          </div>
        </div>
      </div>
    </button>
  );
}

const STATUS_RUN_COLOR: Record<string, string> = {
  PENDING:   "bg-zinc-100 text-zinc-500",
  RUNNING:   "bg-blue-50 text-blue-600",
  DONE:      "bg-emerald-50 text-emerald-700",
  FAILED:    "bg-red-50 text-red-600",
  SUCCEEDED: "bg-emerald-50 text-emerald-700",
};

function AgentTaskLink({ task }: { task: AgentTask }) {
  const label = task.number != null ? `#${task.number}` : `#${task.id.slice(0, 8)}`;
  const isRunning = task.status === "RUNNING" || task.status === "PENDING";
  const latestRun = task.runs[task.runs.length - 1];
  return (
    <div className="flex items-center gap-2 px-3 py-2 text-xs border-b border-zinc-100 last:border-b-0">
      <Bot size={12} className={cn("shrink-0", isRunning ? "text-blue-500 animate-pulse" : "text-zinc-400")} />
      <span className="font-mono text-zinc-400 shrink-0">{label}</span>
      <span className="text-zinc-700 flex-1 truncate">{task.title}</span>
      {latestRun && (
        <span className="text-zinc-400 shrink-0">{latestRun.agent}</span>
      )}
      <span className={cn("text-xs font-medium px-2 py-0.5 rounded-full shrink-0", STATUS_RUN_COLOR[task.status] ?? STATUS_RUN_COLOR.PENDING)}>
        {task.status}
      </span>
    </div>
  );
}

function AgentSection({ pr }: { pr: GitHubPR }) {
  const [tasks, setTasks] = useState<AgentTask[]>([]);
  const [ghRepos, setGhRepos] = useState<{ name: string; path: string; remoteUrl: string | null }[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [selectedRepoPath, setSelectedRepoPath] = useState("");
  const [agents, setAgents] = useState<AgentName[]>(["claude-code"]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const loadTasks = useCallback(async () => {
    try {
      const { tasks: t } = await api.listAgentTasksByGitHubIssue(pr.htmlUrl);
      setTasks(t);
    } catch {}
  }, [pr.htmlUrl]);

  useEffect(() => {
    loadTasks();
    api.listAgentRepos().then(({ repos: r }) => {
      setGhRepos(r);
      if (r.length > 0) setSelectedRepoPath(r[0].path);
    }).catch(() => {});
  }, [loadTasks]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRepoPath) { setError("Select a repo."); return; }
    setSubmitting(true); setError("");
    try {
      await api.createAgentTask({
        title: `${pr.repoName}#${pr.number}: ${pr.title}`,
        description: pr.body ?? pr.title,
        agents,
        phase: "review",
        repoPath: selectedRepoPath,
      });
      setShowForm(false);
      await loadTasks();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed.");
    } finally { setSubmitting(false); }
  };

  return (
    <div className="border border-zinc-200 rounded-xl overflow-hidden">
      <div className="flex items-center gap-2 px-4 py-2.5 bg-zinc-50 border-b border-zinc-200">
        <Bot size={13} className="text-indigo-500" />
        <span className="text-xs font-semibold text-zinc-700">Agent tasks</span>
        <span className="text-xs text-zinc-400 ml-auto">{tasks.length} task{tasks.length !== 1 ? "s" : ""}</span>
        {!showForm && (
          <button
            onClick={() => setShowForm(true)}
            className="flex items-center gap-1 text-xs font-medium px-2 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg transition-colors"
          >
            <Bot size={10} /> Link task
          </button>
        )}
      </div>

      {showForm && (
        <form onSubmit={handleSubmit} className="px-4 py-3 space-y-2 bg-white border-b border-zinc-100">
          <div>
            <label className="block text-xs text-zinc-500 mb-1">Repo</label>
            <select
              className="w-full border border-zinc-200 rounded-lg px-2 py-1.5 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-indigo-300"
              value={selectedRepoPath}
              onChange={(e) => setSelectedRepoPath(e.target.value)}
            >
              {ghRepos.map((r) => <option key={r.path} value={r.path}>{r.name}</option>)}
            </select>
          </div>
          <div className="flex gap-1.5">
            {(["claude-code", "codex", "gemini-cli"] as AgentName[]).map((a) => (
              <button key={a} type="button"
                onClick={() => setAgents((prev) => prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a])}
                className={cn("px-2 py-0.5 rounded text-xs font-medium border transition-colors",
                  agents.includes(a) ? "bg-indigo-600 text-white border-indigo-600" : "border-zinc-200 text-zinc-600 hover:border-zinc-300")}>
                {a}
              </button>
            ))}
          </div>
          {error && <p className="text-xs text-red-600">{error}</p>}
          <div className="flex gap-2">
            <button type="submit" disabled={submitting || !selectedRepoPath || agents.length === 0}
              className="flex items-center gap-1 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white rounded-lg text-xs font-medium transition-colors">
              <Bot size={11} /> {submitting ? "Starting…" : "Start task"}
            </button>
            <button type="button" onClick={() => { setShowForm(false); setError(""); }}
              className="px-3 py-1.5 text-xs text-zinc-500 hover:text-zinc-700 border border-zinc-200 rounded-lg transition-colors">
              Cancel
            </button>
          </div>
        </form>
      )}

      {tasks.length === 0 && !showForm ? (
        <p className="text-xs text-zinc-400 px-4 py-3">No agent tasks linked.</p>
      ) : (
        <div>
          {tasks.map((task) => <AgentTaskLink key={task.id} task={task} />)}
        </div>
      )}
    </div>
  );
}

function ReviewStateDetail({ state }: { state: ReviewState }) {
  if (state === "APPROVED")
    return (
      <div className="flex items-center gap-3 px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200">
        <CheckCircle size={18} className="text-emerald-600 shrink-0" />
        <div>
          <p className="text-sm font-semibold text-emerald-800">Approved</p>
          <p className="text-xs text-emerald-700">All reviewers have approved this pull request.</p>
        </div>
      </div>
    );
  if (state === "CHANGES_REQUESTED")
    return (
      <div className="flex items-center gap-3 px-4 py-3 rounded-xl bg-red-50 border border-red-200">
        <XCircle size={18} className="text-red-600 shrink-0" />
        <div>
          <p className="text-sm font-semibold text-red-800">Changes requested</p>
          <p className="text-xs text-red-700">A reviewer has requested changes before this can be merged.</p>
        </div>
      </div>
    );
  if (state === "PENDING")
    return (
      <div className="flex items-center gap-3 px-4 py-3 rounded-xl bg-amber-50 border border-amber-200">
        <Clock size={18} className="text-amber-600 shrink-0" />
        <div>
          <p className="text-sm font-semibold text-amber-800">Review pending</p>
          <p className="text-xs text-amber-700">Waiting for reviewers to complete their review.</p>
        </div>
      </div>
    );
  return (
    <div className="flex items-center gap-3 px-4 py-3 rounded-xl bg-zinc-50 border border-zinc-200">
      <MinusCircle size={18} className="text-zinc-400 shrink-0" />
      <div>
        <p className="text-sm font-semibold text-zinc-700">No reviews yet</p>
        <p className="text-xs text-zinc-500">No reviewers have been assigned or submitted a review.</p>
      </div>
    </div>
  );
}

function PrDetailPanel({ pr, onClose }: { pr: GitHubPR; onClose: () => void }) {
  return (
    <div className="flex flex-col h-full overflow-y-auto">
      <div className="flex items-start gap-3 px-5 py-4 border-b border-zinc-100 bg-white shrink-0">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1 flex-wrap">
            <span className="text-xs font-mono text-zinc-400">{pr.repoName}#{pr.number}</span>
            <span className={cn(
              "inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium border",
              pr.state === "merged" ? "bg-purple-50 text-purple-700 border-purple-200" :
              pr.state === "open" ? "bg-emerald-50 text-emerald-700 border-emerald-200" :
              "bg-zinc-100 text-zinc-600 border-zinc-200"
            )}>
              <GitPullRequest size={10} />
              {pr.state.charAt(0).toUpperCase() + pr.state.slice(1)}
            </span>
            {pr.draft && (
              <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-zinc-100 text-zinc-500 text-xs font-medium border border-zinc-200">
                Draft
              </span>
            )}
          </div>
          <h2 className="font-semibold text-zinc-900 text-base leading-snug">{pr.title}</h2>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <a
            href={pr.htmlUrl}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1 text-xs text-indigo-600 hover:text-indigo-800 font-medium"
          >
            <ExternalLink size={12} /> GitHub
          </a>
          <button onClick={onClose} className="text-zinc-400 hover:text-zinc-600"><X size={16} /></button>
        </div>
      </div>

      <div className="flex-1 px-5 py-4 space-y-4">
        <div className="flex items-center gap-2 text-xs text-zinc-600 font-mono bg-zinc-50 border border-zinc-200 rounded-lg px-3 py-2">
          <GitBranch size={12} className="text-zinc-400 shrink-0" />
          <span className="text-indigo-700 font-medium">{pr.head.ref}</span>
          <ChevronRight size={12} className="text-zinc-400" />
          <span className="text-zinc-600">{pr.base.ref}</span>
        </div>

        <div className="flex flex-wrap gap-3 text-xs text-zinc-500">
          <span className="flex items-center gap-1">
            <img src={pr.user.avatarUrl} alt={pr.user.login} className="w-4 h-4 rounded-full" />
            <span className="font-medium text-zinc-700">{pr.user.login}</span>
            <span className="text-zinc-400">author</span>
          </span>
          {pr.assignees.map((a) => (
            <span key={a.login} className="flex items-center gap-1">
              <img src={a.avatarUrl} alt={a.login} className="w-4 h-4 rounded-full" />
              <span>{a.login}</span>
              <span className="text-zinc-400">assignee</span>
            </span>
          ))}
          {pr.requestedReviewers.map((r) => (
            <span key={r.login} className="flex items-center gap-1">
              <img src={r.avatarUrl} alt={r.login} className="w-4 h-4 rounded-full" />
              <span>{r.login}</span>
              <span className="text-zinc-400">reviewer</span>
            </span>
          ))}
          <span className="ml-auto text-zinc-400">{timeAgo(pr.updatedAt)}</span>
        </div>

        {pr.body && (
          <pre className="bg-zinc-50 border border-zinc-200 rounded-xl px-4 py-3 text-xs text-zinc-700 leading-relaxed whitespace-pre-wrap max-h-48 overflow-y-auto font-sans">
            {pr.body}
          </pre>
        )}

        {pr.labels.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {pr.labels.map((l) => <LabelChip key={l.name} label={l} />)}
          </div>
        )}

        <ReviewStateDetail state={pr.reviewState} />

        <AgentSection pr={pr} />
      </div>
    </div>
  );
}

export default function PrsPage() {
  const [prs, setPrs] = useState<GitHubPR[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<GitHubPR | null>(null);
  const [search, setSearch] = useState("");
  const [repoFilter, setRepoFilter] = useState("all");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { prs: p } = await api.listGitHubPrs({ limit: 100 });
      setPrs(p);
    } catch {
      setPrs([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const repos = [...new Set(prs.map((p) => p.repo))].sort();

  const filtered = prs.filter((p) => {
    if (repoFilter !== "all" && p.repo !== repoFilter) return false;
    if (search) {
      const q = search.toLowerCase();
      return (
        p.title.toLowerCase().includes(q) ||
        String(p.number).includes(q) ||
        p.user.login.toLowerCase().includes(q) ||
        p.labels.some((l) => l.name.toLowerCase().includes(q))
      );
    }
    return true;
  });

  return (
    <div className="flex h-full bg-white">
      <div className={cn("flex flex-col border-r border-zinc-200", selected ? "w-80 shrink-0" : "flex-1")}>
        <div className="px-4 py-3 border-b border-zinc-100 space-y-2">
          <div className="flex items-center gap-2">
            <h1 className="font-semibold text-zinc-900 text-sm flex items-center gap-1.5">
              <GitPullRequest size={14} className="text-indigo-500" /> Pull Requests
            </h1>
            <span className="text-xs text-zinc-400 ml-auto">{filtered.length}</span>
            <button onClick={load} className="text-zinc-400 hover:text-zinc-600 transition-colors">
              <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
            </button>
          </div>
          <div className="flex gap-2">
            <div className="flex-1 relative">
              <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400" />
              <input
                className="w-full pl-7 pr-3 py-1.5 text-xs border border-zinc-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-indigo-300"
                placeholder="Search PRs…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            {repos.length > 1 && (
              <div className="relative">
                <Filter size={11} className="absolute left-2 top-1/2 -translate-y-1/2 text-zinc-400" />
                <select
                  className="pl-6 pr-2 py-1.5 text-xs border border-zinc-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-indigo-300 appearance-none"
                  value={repoFilter}
                  onChange={(e) => setRepoFilter(e.target.value)}
                >
                  <option value="all">All repos</option>
                  {repos.map((r) => <option key={r} value={r}>{r.split("/")[1] ?? r}</option>)}
                </select>
              </div>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          {loading ? (
            <div className="flex items-center justify-center h-32">
              <RefreshCw size={18} className="text-zinc-300 animate-spin" />
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-32 gap-2">
              <GitPullRequest size={20} className="text-zinc-300" />
              <p className="text-sm text-zinc-400">
                {search || repoFilter !== "all" ? "No matching pull requests" : "No open pull requests"}
              </p>
            </div>
          ) : (
            filtered.map((pr) => (
              <PrCard
                key={`${pr.repo}#${pr.number}`}
                pr={pr}
                selected={selected?.htmlUrl === pr.htmlUrl}
                onClick={() => setSelected(pr)}
              />
            ))
          )}
        </div>
      </div>

      {selected && (
        <div className="flex-1 overflow-hidden">
          <PrDetailPanel pr={selected} onClose={() => setSelected(null)} />
        </div>
      )}
    </div>
  );
}
