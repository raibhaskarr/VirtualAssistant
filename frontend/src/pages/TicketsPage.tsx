import { useState, useEffect, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { api, type Ticket, type TicketComment, type TicketStatus, type TicketPriority, type TicketIssueType, type TodoItem, type AgentTask, type AgentName, type Project } from "../api";
import { TRADESOCIO_REPOS, repoFromLabels, repoToLabel } from "../lib/repos";
import { cn } from "../lib/utils";
import { Plus, X, ChevronDown, Bug, Star, Zap, ClipboardList, Wrench, CheckSquare, Bot, Play, RefreshCw, Terminal, ChevronRight, CheckCircle, FlaskConical, GitPullRequest, ExternalLink, Layers, SearchCode, Send } from "lucide-react";

// ── Constants ─────────────────────────────────────────────────────────────────

const STATUS_STYLES: Record<TicketStatus, string> = {
  OPEN:        "bg-blue-50 text-blue-700 border border-blue-200",
  IN_PROGRESS: "bg-amber-50 text-amber-700 border border-amber-200",
  IN_REVIEW:   "bg-purple-50 text-purple-700 border border-purple-200",
  QA:          "bg-orange-50 text-orange-700 border border-orange-200",
  DEPLOYED:    "bg-emerald-50 text-emerald-700 border border-emerald-200",
  CLOSED:      "bg-zinc-100 text-zinc-500 border border-zinc-200",
};

const STATUS_DOT: Record<TicketStatus, string> = {
  OPEN:        "bg-blue-500",
  IN_PROGRESS: "bg-amber-500",
  IN_REVIEW:   "bg-purple-500",
  QA:          "bg-orange-500",
  DEPLOYED:    "bg-emerald-500",
  CLOSED:      "bg-zinc-400",
};

const PRIORITY_COLOR: Record<TicketPriority, string> = {
  LOW:    "text-zinc-400",
  MEDIUM: "text-blue-500",
  HIGH:   "text-orange-500",
  URGENT: "text-red-600",
};

const TYPE_ICON: Record<TicketIssueType, React.ReactNode> = {
  BUG:         <Bug size={12} className="text-red-500" />,
  FEATURE:     <Star size={12} className="text-indigo-500" />,
  ENHANCEMENT: <Zap size={12} className="text-yellow-500" />,
  TASK:        <ClipboardList size={12} className="text-zinc-500" />,
  CHORE:       <Wrench size={12} className="text-zinc-400" />,
};

const STATUSES: TicketStatus[] = ["OPEN", "IN_PROGRESS", "IN_REVIEW", "QA", "DEPLOYED", "CLOSED"];

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

// ── Shared bits ───────────────────────────────────────────────────────────────

function StatusBadge({ status }: { status: TicketStatus }) {
  return (
    <span className={cn("px-2 py-0.5 rounded-full text-xs font-medium", STATUS_STYLES[status])}>
      {status.replace("_", " ")}
    </span>
  );
}

function PriorityBadge({ priority }: { priority: TicketPriority }) {
  return (
    <span className={cn("text-xs font-medium", PRIORITY_COLOR[priority])}>{priority}</span>
  );
}

// ── Comment ───────────────────────────────────────────────────────────────────

function CommentItem({ comment }: { comment: TicketComment }) {
  return (
    <div className="border-t border-zinc-100 pt-3 first:border-0 first:pt-0">
      <div className="flex items-center gap-2 mb-1">
        <span className="w-5 h-5 rounded-full bg-indigo-100 text-indigo-700 text-xs flex items-center justify-center font-bold uppercase shrink-0">
          {comment.author[0]}
        </span>
        <span className="text-xs font-medium text-zinc-700">{comment.author}</span>
        <span className="text-xs text-zinc-400">{timeAgo(comment.createdAt)}</span>
      </div>
      <p className="text-sm text-zinc-700 whitespace-pre-wrap pl-7">{comment.text}</p>
    </div>
  );
}

// ── Todos mini panel ──────────────────────────────────────────────────────────

function TodoMini() {
  const [todos, setTodos] = useState<TodoItem[]>([]);
  useEffect(() => {
    api.listTodos(false).then(({ todos: t }) => setTodos(t)).catch(() => {});
  }, []);
  if (todos.length === 0) return null;
  return (
    <div className="border-t border-zinc-100 pt-3">
      <p className="text-xs font-semibold text-zinc-500 uppercase tracking-wide mb-2">Todos</p>
      <ul className="space-y-1">
        {todos.slice(0, 5).map((t) => (
          <li key={t.id} className="flex items-start gap-2 text-xs text-zinc-600">
            <CheckSquare size={12} className="mt-0.5 shrink-0 text-zinc-400" />
            <span className="line-clamp-1">{t.title}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ── Ticket list item ──────────────────────────────────────────────────────────

function TicketRow({ ticket, selected, onClick }: { ticket: Ticket; selected: boolean; onClick: () => void }) {
  const repo = repoFromLabels(ticket.labels);
  return (
    <button
      onClick={onClick}
      className={cn(
        "w-full text-left px-4 py-3 border-b border-zinc-100 hover:bg-zinc-50 transition-colors",
        selected && "bg-indigo-50 border-l-2 border-l-indigo-500"
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 mb-1">
            <span className="text-zinc-400 text-xs font-mono">#{ticket.number}</span>
            {TYPE_ICON[ticket.issueType]}
            {repo && (
              <span className="text-xs bg-indigo-50 text-indigo-600 px-1.5 py-0.5 rounded font-medium">{repo}</span>
            )}
          </div>
          <p className={cn("text-sm font-medium truncate", selected ? "text-indigo-900" : "text-zinc-800")}>
            {ticket.title}
          </p>
          <div className="flex items-center gap-2 mt-1">
            <span className={cn("w-1.5 h-1.5 rounded-full inline-block", STATUS_DOT[ticket.status])} />
            <span className="text-xs text-zinc-400">{ticket.status.replace("_", " ")}</span>
            {ticket.assigneeEmails[0] && (
              <span className="text-xs text-zinc-400 ml-auto">{ticket.assigneeEmails[0].split("@")[0]}</span>
            )}
          </div>
        </div>
        <div className="shrink-0 mt-0.5">
          <PriorityBadge priority={ticket.priority} />
        </div>
      </div>
    </button>
  );
}

// ── Create form ───────────────────────────────────────────────────────────────

function CreatePanel({ onCreated, onClose }: { onCreated: (t: Ticket) => void; onClose: () => void }) {
  const [form, setForm] = useState({
    title: "", body: "",
    issueType: "TASK" as TicketIssueType,
    priority: "MEDIUM" as TicketPriority,
    repo: "", assigneeEmail: "",
  });
  const [users, setUsers] = useState<{ email: string; name: string | null }[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api.listUsers().then(({ users: u }) => setUsers(u)).catch(() => {});
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      const labels = form.repo ? [repoToLabel(form.repo)] : [];
      const { ticket } = await api.createTicket({
        title: form.title.trim(),
        body: form.body.trim() || undefined,
        issueType: form.issueType,
        priority: form.priority,
        labels,
        assigneeEmails: form.assigneeEmail ? [form.assigneeEmail] : [],
      });
      onCreated(ticket);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create ticket.");
    } finally {
      setSubmitting(false);
    }
  };

  const sel = "w-full border border-zinc-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-300 text-zinc-800";

  return (
    <form onSubmit={handleSubmit} className="flex flex-col h-full">
      <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-100">
        <h2 className="font-semibold text-zinc-900">New ticket</h2>
        <button type="button" onClick={onClose} className="text-zinc-400 hover:text-zinc-600"><X size={16} /></button>
      </div>
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
        <div>
          <label className="block text-xs font-medium text-zinc-500 mb-1">Title *</label>
          <input
            className={sel}
            placeholder="Short description of the issue"
            value={form.title}
            onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
            required
            autoFocus
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-zinc-500 mb-1">Description</label>
          <textarea
            className={cn(sel, "resize-none")}
            rows={4}
            placeholder="More detail…"
            value={form.body}
            onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))}
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-zinc-500 mb-1">Type</label>
            <select className={sel} value={form.issueType} onChange={(e) => setForm((f) => ({ ...f, issueType: e.target.value as TicketIssueType }))}>
              {(["TASK", "BUG", "FEATURE", "ENHANCEMENT", "CHORE"] as TicketIssueType[]).map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-zinc-500 mb-1">Priority</label>
            <select className={sel} value={form.priority} onChange={(e) => setForm((f) => ({ ...f, priority: e.target.value as TicketPriority }))}>
              {(["LOW", "MEDIUM", "HIGH", "URGENT"] as TicketPriority[]).map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-zinc-500 mb-1">Assign to</label>
            <select className={sel} value={form.assigneeEmail} onChange={(e) => setForm((f) => ({ ...f, assigneeEmail: e.target.value }))}>
              <option value="">Unassigned</option>
              {users.map((u) => <option key={u.email} value={u.email}>{u.name ?? u.email}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-zinc-500 mb-1">Repository</label>
            <select className={sel} value={form.repo} onChange={(e) => setForm((f) => ({ ...f, repo: e.target.value }))}>
              <option value="">No repo</option>
              <option value="all">All repos</option>
              {TRADESOCIO_REPOS.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </div>
        </div>
        {error && <p className="text-xs text-red-600">{error}</p>}
      </div>
      <div className="px-5 py-4 border-t border-zinc-100 flex gap-2">
        <button
          type="submit"
          disabled={submitting || !form.title.trim()}
          className="flex-1 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white px-4 py-2 rounded-lg text-sm font-medium transition-colors"
        >
          {submitting ? "Creating…" : "Create ticket"}
        </button>
        <button type="button" onClick={onClose} className="px-4 py-2 rounded-lg text-sm text-zinc-500 hover:bg-zinc-100 transition-colors">
          Cancel
        </button>
      </div>
    </form>
  );
}

// ── Agent section ─────────────────────────────────────────────────────────────

const STATUS_RUN_COLOR: Record<string, string> = {
  PENDING:   "bg-zinc-100 text-zinc-600",
  RUNNING:   "bg-blue-100 text-blue-700",
  DONE:      "bg-emerald-100 text-emerald-700",
  SUCCEEDED: "bg-emerald-100 text-emerald-700",
  FAILED:    "bg-red-100 text-red-700",
};

function extractAgentResult(stdout: string): string | null {
  for (const line of stdout.split("\n")) {
    try {
      const ev = JSON.parse(line) as { type?: string; result?: string };
      if (ev.type === "result" && ev.result) return ev.result;
    } catch { /* skip */ }
  }
  return null;
}

function TaskPrPanel({ task }: { task: AgentTask }) {
  const [open, setOpen] = useState(false);
  const [baseBranch, setBaseBranch] = useState("develop");
  const [body, setBody] = useState(() => {
    const lastSucceeded = [...task.runs].reverse().find((r) => r.status === "SUCCEEDED" && r.stdout);
    return lastSucceeded ? (extractAgentResult(lastSucceeded.stdout) ?? "") : "";
  });
  const [selectedReviewers, setSelectedReviewers] = useState<string[]>([]);
  const [collaborators, setCollaborators] = useState<{ login: string; avatarUrl: string }[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [prUrl, setPrUrl] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (open) {
      api.listTaskCollaborators(task.id).then(({ collaborators: c }) => setCollaborators(c)).catch(() => {});
    }
  }, [open, task.id]);

  const toggle = (login: string) =>
    setSelectedReviewers((prev) => prev.includes(login) ? prev.filter((r) => r !== login) : [...prev, login]);

  if (prUrl) return (
    <div className="border-t border-zinc-100 px-3 py-2 flex items-center gap-2 text-xs">
      <CheckCircle size={11} className="text-emerald-600" />
      <a href={prUrl} target="_blank" rel="noreferrer" className="text-indigo-600 hover:underline flex items-center gap-1 truncate">
        {prUrl.replace("https://github.com/", "github.com/")} <ExternalLink size={10} />
      </a>
    </div>
  );

  return (
    <div className="border-t border-zinc-100">
      <button onClick={() => setOpen((o) => !o)} className="flex items-center gap-1.5 w-full px-3 py-2 text-xs text-indigo-600 hover:bg-indigo-50 transition-colors font-medium">
        <GitPullRequest size={11} /> Create Pull Request {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
      </button>
      {open && (
        <div className="px-3 pb-3 space-y-2 bg-zinc-50">
          <div>
            <label className="block text-xs text-zinc-500 mb-0.5">Description</label>
            <textarea className="w-full border border-zinc-200 rounded px-2 py-1 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-indigo-300 resize-y" rows={5} value={body} onChange={(e) => setBody(e.target.value)} placeholder="PR description…" />
          </div>
          <div>
            <label className="block text-xs text-zinc-500 mb-0.5">Base branch</label>
            <input className="w-full border border-zinc-200 rounded px-2 py-1 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-indigo-300" value={baseBranch} onChange={(e) => setBaseBranch(e.target.value)} placeholder="develop" />
          </div>
          <div>
            <label className="block text-xs text-zinc-500 mb-0.5">
              Reviewers {selectedReviewers.length > 0 && <span className="text-indigo-500">({selectedReviewers.length})</span>}
            </label>
            {collaborators.length === 0 ? (
              <p className="text-xs text-zinc-400 italic">Loading collaborators…</p>
            ) : (
              <div className="flex flex-wrap gap-1">
                {collaborators.map((c) => (
                  <button key={c.login} type="button" onClick={() => toggle(c.login)}
                    className={cn(
                      "flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border transition-colors",
                      selectedReviewers.includes(c.login)
                        ? "bg-indigo-600 text-white border-indigo-600"
                        : "border-zinc-200 text-zinc-600 hover:border-zinc-400 bg-white"
                    )}>
                    <img src={c.avatarUrl} alt={c.login} className="w-3.5 h-3.5 rounded-full" />
                    {c.login}
                  </button>
                ))}
              </div>
            )}
          </div>
          {error && <p className="text-xs text-red-600">{error}</p>}
          <button
            disabled={submitting}
            onClick={async () => {
              setSubmitting(true);
              setError("");
              try {
                const { prUrl: url } = await api.createAgentTaskPr(task.id, { title: task.title, body: body.trim() || undefined, baseBranch, reviewers: selectedReviewers });
                setPrUrl(url);
              } catch (err) {
                setError(err instanceof Error ? err.message : "Failed.");
              } finally {
                setSubmitting(false);
              }
            }}
            className="flex items-center gap-1 text-xs font-medium px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white rounded-lg transition-colors"
          >
            <GitPullRequest size={10} /> {submitting ? "Creating…" : "Create PR"}
          </button>
        </div>
      )}
    </div>
  );
}

function taskLabel(task: AgentTask): string {
  return task.number != null ? `#${task.number}` : `#${task.id.slice(0, 8)}`;
}

type RunMode = "single" | "project";

function AgentSection({ ticket }: { ticket: Ticket }) {
  const navigate = useNavigate();
  const [tasks, setTasks] = useState<AgentTask[]>([]);
  const [repos, setRepos] = useState<{ name: string; path: string; remoteUrl: string | null }[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [runMode, setRunMode] = useState<RunMode>("single");
  const [form, setForm] = useState({ repoPath: "", agents: ["claude-code"] as AgentName[], projectId: "" });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [replyTexts, setReplyTexts] = useState<Record<string, string>>({});
  const [reviewModes, setReviewModes] = useState<Record<string, boolean>>({});
  const [sendingMsg, setSendingMsg] = useState<Record<string, boolean>>({});
  const [implementingTask, setImplementingTask] = useState<Record<string, boolean>>({});
  const [creatingReview, setCreatingReview] = useState<Record<string, boolean>>({});

  const loadTasks = useCallback(async () => {
    try {
      const { tasks: t } = await api.listTicketAgentTasks(ticket.id);
      setTasks(t);
    } catch {}
  }, [ticket.id]);

  useEffect(() => {
    loadTasks();
    api.listAgentRepos().then(({ repos: r }) => {
      setRepos(r);
      if (r.length > 0) setForm((f) => ({ ...f, repoPath: r[0].path }));
    }).catch(() => {});
    api.listProjects().then(({ projects: p }) => {
      setProjects(p);
      if (p.length > 0) setForm((f) => ({ ...f, projectId: p[0].id }));
    }).catch(() => {});
  }, [loadTasks]);

  // Poll while any task is running
  useEffect(() => {
    const hasRunning = tasks.some((t) => t.status === "RUNNING" || t.status === "PENDING");
    if (!hasRunning) return;
    const id = setInterval(loadTasks, 5000);
    return () => clearInterval(id);
  }, [tasks, loadTasks]);

  const handleStart = async () => {
    if (runMode === "single" && !form.repoPath) return;
    if (runMode === "project" && !form.projectId) return;
    setSubmitting(true);
    setError("");
    try {
      const instructions = [
        ticket.title,
        ticket.body ?? "",
        ticket.labels.length ? `Labels: ${ticket.labels.join(", ")}` : "",
      ].filter(Boolean).join("\n\n");

      const payload =
        runMode === "project"
          ? {
              title: ticket.title,
              description: instructions,
              agents: form.agents,
              phase: "plan" as const,
              ticketId: ticket.id,
              projectId: form.projectId,
            }
          : {
              title: ticket.title,
              description: instructions,
              repoPath: form.repoPath,
              agents: form.agents,
              phase: "plan" as const,
              ticketId: ticket.id,
            };

      const { task } = await api.createAgentTask(payload);
      setTasks((prev) => [task, ...prev]);
      setShowForm(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start agent.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleRequestReview = async (task: AgentTask) => {
    setCreatingReview((prev) => ({ ...prev, [task.id]: true }));
    try {
      const { task: reviewTask } = await api.createAgentTask({
        title: task.title,
        description: task.description,
        repoPath: task.repoPath || undefined,
        agents: form.agents,
        phase: "review",
        ticketId: ticket.id,
      });
      setTasks((prev) => [reviewTask, ...prev]);
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed to request review.");
    } finally {
      setCreatingReview((prev) => ({ ...prev, [task.id]: false }));
    }
  };

  const inp = "w-full border border-zinc-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-300";

  return (
    <div className="px-5 py-4 border-t border-zinc-100">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <Bot size={14} className="text-indigo-500" />
          <p className="text-xs font-semibold text-zinc-500 uppercase tracking-wide">Agent Runs</p>
        </div>
        <div className="flex items-center gap-1.5">
          <button onClick={loadTasks} className="p-1 text-zinc-400 hover:text-zinc-600 hover:bg-zinc-100 rounded transition-colors" title="Refresh">
            <RefreshCw size={12} />
          </button>
          {!showForm && (
            <button
              onClick={() => setShowForm(true)}
              className="flex items-center gap-1 text-xs px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg transition-colors font-medium"
            >
              <Play size={11} /> Start
            </button>
          )}
        </div>
      </div>

      {/* Launch form */}
      {showForm && (
        <div className="bg-zinc-50 rounded-xl border border-zinc-200 p-4 mb-3 space-y-3">
          {/* Run mode toggle */}
          <div>
            <label className="block text-xs font-medium text-zinc-500 mb-1">Run mode</label>
            <div className="flex gap-1.5">
              {(["single", "project"] as RunMode[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setRunMode(mode)}
                  className={cn(
                    "text-xs px-3 py-1.5 rounded-full border transition-colors font-medium capitalize",
                    runMode === mode
                      ? "bg-indigo-600 text-white border-indigo-600"
                      : "border-zinc-200 text-zinc-500 hover:border-zinc-400"
                  )}
                >
                  {mode === "single" ? "Single repo" : "Project"}
                </button>
              ))}
            </div>
          </div>

          {runMode === "single" ? (
            <div>
              <label className="block text-xs font-medium text-zinc-500 mb-1">Repository</label>
              <input
                list="repo-suggestions"
                className={inp}
                placeholder="https://github.com/org/repo or /local/path"
                value={form.repoPath}
                onChange={(e) => setForm((f) => ({ ...f, repoPath: e.target.value }))}
              />
              {repos.length > 0 && (
                <datalist id="repo-suggestions">
                  {repos.map((r) => (
                    <option key={r.path} value={r.path}>
                      {r.name}{r.remoteUrl ? ` — ${r.remoteUrl.replace("https://github.com/", "")}` : ""}
                    </option>
                  ))}
                </datalist>
              )}
              {(() => {
                const matched = repos.find((r) => r.path === form.repoPath);
                const url = matched?.remoteUrl ?? (form.repoPath.startsWith("https://") ? form.repoPath : null);
                return url ? (
                  <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-indigo-500 hover:text-indigo-700 mt-1">
                    ↗ {url.replace("https://github.com/", "github.com/")}
                  </a>
                ) : (
                  <p className="text-xs text-zinc-400 mt-1">Pick a cloned repo or paste a GitHub URL — it will be cloned automatically.</p>
                );
              })()}
            </div>
          ) : (
            <div>
              <label className="block text-xs font-medium text-zinc-500 mb-1">Project</label>
              {projects.length === 0 ? (
                <p className="text-xs text-zinc-400 italic">No projects yet. Create one on the Projects page.</p>
              ) : (
                <select
                  className={inp}
                  value={form.projectId}
                  onChange={(e) => setForm((f) => ({ ...f, projectId: e.target.value }))}
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.repos.length} {p.repos.length === 1 ? "repo" : "repos"})
                    </option>
                  ))}
                </select>
              )}
              {form.projectId && (() => {
                const proj = projects.find((p) => p.id === form.projectId);
                return proj && proj.repos.length > 0 ? (
                  <p className="text-xs text-zinc-400 mt-1">
                    Runs on: {proj.repos.map((r) => r.name).join(", ")}
                  </p>
                ) : null;
              })()}
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-zinc-500 mb-1">Agent</label>
            <div className="flex gap-2">
              {(["claude-code", "codex", "gemini-cli"] as AgentName[]).map((a) => (
                <button
                  key={a}
                  type="button"
                  onClick={() => setForm((f) => ({ ...f, agents: [a] }))}
                  className={cn(
                    "text-xs px-3 py-1.5 rounded-full border transition-colors font-medium",
                    form.agents[0] === a ? "bg-indigo-600 text-white border-indigo-600" : "border-zinc-200 text-zinc-500 hover:border-zinc-400"
                  )}
                >
                  {a === "claude-code" ? "Claude Code" : a === "codex" ? "Codex" : "Gemini CLI"}
                </button>
              ))}
            </div>
          </div>
          <div className="text-xs text-zinc-400 bg-white border border-zinc-200 rounded-lg px-3 py-2 leading-relaxed max-h-20 overflow-y-auto">
            <span className="font-medium text-zinc-500">Instructions: </span>
            {ticket.title}{ticket.body ? ` — ${ticket.body.slice(0, 120)}…` : ""}
          </div>
          {error && <p className="text-xs text-red-600">{error}</p>}
          <div className="flex gap-2">
            <button
              onClick={handleStart}
              disabled={submitting || (runMode === "single" ? !form.repoPath : !form.projectId)}
              className="flex items-center gap-1.5 text-xs px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white rounded-lg font-medium transition-colors"
            >
              <Play size={11} /> {submitting ? "Starting…" : "Start agent"}
            </button>
            <button onClick={() => setShowForm(false)} className="text-xs px-3 py-1.5 text-zinc-500 hover:bg-zinc-100 rounded-lg transition-colors">
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Task list */}
      {tasks.length === 0 && !showForm ? (
        <p className="text-xs text-zinc-400 py-1">No agent runs yet.</p>
      ) : (
        <div className="space-y-2">
          {tasks.map((task) => {
            const latestRun = task.runs[task.runs.length - 1];
            const isRunning = task.status === "RUNNING" || task.status === "PENDING";
            const planRun = task.runs.find((r) => r.phase === "plan" && r.status === "SUCCEEDED");
            const isDone = task.status === "DONE";
            const hasImplementSuccess = task.runs.some((r) => r.phase === "implement" && r.status === "SUCCEEDED");
            const hasSubTasks = task.subTasks && task.subTasks.length > 0;
            const hasSession = task.runs.some((r) => r.sessionId);
            const canInteract = !isRunning && hasSession;

            // Parse the latest finished run's output to get a readable result preview
            const resultSourceRun = [...task.runs].reverse().find((r) => r.status === "SUCCEEDED" && r.stdout) ?? planRun;
            let planResult: string | null = null;
            if (resultSourceRun?.stdout) {
              const lines = resultSourceRun.stdout.split("\n").filter((l) => l.trim());
              for (const line of lines) {
                try {
                  const ev = JSON.parse(line) as { type?: string; result?: string };
                  if (ev.type === "result" && ev.result) { planResult = ev.result; break; }
                } catch { /* skip */ }
              }
              if (!planResult) {
                try { planResult = (JSON.parse(resultSourceRun.stdout) as { result?: string }).result ?? resultSourceRun.stdout; }
                catch { planResult = resultSourceRun.stdout; }
              }
            }

            return (
              <div key={task.id} className={cn("border rounded-lg overflow-hidden", canInteract ? "border-indigo-200 bg-indigo-50/30" : "border-zinc-200 bg-zinc-50")}>
                <div className="flex items-center gap-2 px-3 py-2">
                  <Bot size={12} className={cn("shrink-0", isRunning ? "text-blue-500 animate-pulse" : "text-zinc-400")} />
                  <span className="text-xs font-mono text-zinc-400 shrink-0">{taskLabel(task)}</span>
                  <span className="text-xs text-zinc-700 flex-1 truncate font-medium">{task.title}</span>
                  {hasSubTasks && (
                    <span className="flex items-center gap-0.5 text-xs font-medium px-1.5 py-0.5 rounded-full bg-indigo-50 text-indigo-600 shrink-0">
                      <Layers size={9} /> Project
                    </span>
                  )}
                  {canInteract && !isRunning && (
                    <span className="flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 shrink-0">
                      <FlaskConical size={10} /> Needs input
                    </span>
                  )}
                  <span className={cn("text-xs font-medium px-2 py-0.5 rounded-full shrink-0", STATUS_RUN_COLOR[task.status] ?? STATUS_RUN_COLOR.PENDING)}>
                    {task.status}
                  </span>
                </div>

                {/* Sub-tasks mini list */}
                {hasSubTasks && (
                  <div className="px-3 pb-1.5 space-y-0.5">
                    {task.subTasks!.map((sub) => (
                      <div key={sub.id} className="flex items-center gap-1.5 text-xs text-zinc-500">
                        <span className={cn("w-1.5 h-1.5 rounded-full shrink-0",
                          sub.status === "DONE" ? "bg-emerald-500" :
                          sub.status === "RUNNING" ? "bg-blue-500" :
                          sub.status === "FAILED" ? "bg-red-500" : "bg-zinc-300"
                        )} />
                        <span className="font-mono text-zinc-400">{taskLabel(sub)}</span>
                        <span className="truncate">{sub.repoPath ? sub.repoPath.split("/").pop() : sub.title}</span>
                        <span className={cn("px-1.5 py-0.5 rounded-full text-xs font-medium ml-auto shrink-0", STATUS_RUN_COLOR[sub.status] ?? STATUS_RUN_COLOR.PENDING)}>
                          {sub.status}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Agent result preview */}
                {canInteract && planResult && (
                  <div className="px-3 pb-2">
                    <p className="text-xs text-zinc-600 leading-relaxed bg-white border border-indigo-100 rounded-lg p-2.5 max-h-32 overflow-y-auto whitespace-pre-wrap">
                      {planResult}
                    </p>
                  </div>
                )}

                {latestRun && !canInteract && (
                  <div className="px-3 pb-2 flex items-center gap-2 text-xs text-zinc-400">
                    <span>{latestRun.agent}</span>
                    {latestRun.durationMs != null && <span>· {(latestRun.durationMs / 1000).toFixed(1)}s</span>}
                    {latestRun.changedFiles.length > 0 && <span className="text-emerald-600">· {latestRun.changedFiles.length} files changed</span>}
                    {latestRun.error && <span className="text-red-500 truncate">· {latestRun.error}</span>}
                  </div>
                )}

                <div className="border-t border-zinc-100 px-3 py-2 space-y-2">
                  {canInteract && (
                    <div className="space-y-1.5">
                      {!reviewModes[task.id] ? (
                        <div className="flex gap-1.5">
                          <button
                            disabled={implementingTask[task.id]}
                            onClick={async () => {
                              setImplementingTask((p) => ({ ...p, [task.id]: true }));
                              try {
                                const { task: updated } = await api.sendAgentMessage(task.id, "Looks good. Please go ahead and implement this.");
                                setTasks((prev) => prev.map((t) => t.id === updated.id ? updated : t));
                              } catch (err) {
                                alert(err instanceof Error ? err.message : "Failed");
                              } finally { setImplementingTask((p) => ({ ...p, [task.id]: false })); }
                            }}
                            className="flex-1 flex items-center justify-center gap-1 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 px-2.5 py-1.5 rounded-lg transition-colors"
                          >
                            <Wrench size={11} /> {implementingTask[task.id] ? "Starting…" : "Implement"}
                          </button>
                          <button
                            onClick={() => setReviewModes((p) => ({ ...p, [task.id]: true }))}
                            className="flex-1 flex items-center justify-center gap-1 text-xs font-medium text-indigo-700 bg-indigo-50 hover:bg-indigo-100 px-2.5 py-1.5 rounded-lg transition-colors"
                          >
                            <Send size={11} /> Review Plan
                          </button>
                        </div>
                      ) : (
                        <div className="space-y-1">
                          <textarea
                            className="w-full border border-zinc-200 rounded-lg px-2.5 py-1.5 text-xs resize-none focus:outline-none focus:ring-2 focus:ring-indigo-300 bg-white"
                            rows={2}
                            placeholder="Share feedback or ask for changes…"
                            value={replyTexts[task.id] ?? ""}
                            onChange={(e) => setReplyTexts((prev) => ({ ...prev, [task.id]: e.target.value }))}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && !e.shiftKey) {
                                e.preventDefault();
                                const msg = replyTexts[task.id]?.trim();
                                if (!msg || sendingMsg[task.id]) return;
                                setSendingMsg((p) => ({ ...p, [task.id]: true }));
                                setReplyTexts((p) => ({ ...p, [task.id]: "" }));
                                setReviewModes((p) => ({ ...p, [task.id]: false }));
                                api.sendAgentMessage(task.id, msg)
                                  .then(({ task: updated }) => setTasks((prev) => prev.map((t) => t.id === updated.id ? updated : t)))
                                  .catch((err) => { setReplyTexts((p) => ({ ...p, [task.id]: msg })); alert(err instanceof Error ? err.message : "Failed"); })
                                  .finally(() => setSendingMsg((p) => ({ ...p, [task.id]: false })));
                              }
                            }}
                          />
                          <div className="flex gap-1.5">
                            <button
                              disabled={!replyTexts[task.id]?.trim() || sendingMsg[task.id]}
                              onClick={async () => {
                                const msg = replyTexts[task.id]?.trim();
                                if (!msg || sendingMsg[task.id]) return;
                                setSendingMsg((p) => ({ ...p, [task.id]: true }));
                                setReplyTexts((p) => ({ ...p, [task.id]: "" }));
                                setReviewModes((p) => ({ ...p, [task.id]: false }));
                                try {
                                  const { task: updated } = await api.sendAgentMessage(task.id, msg);
                                  setTasks((prev) => prev.map((t) => t.id === updated.id ? updated : t));
                                } catch (err) {
                                  setReplyTexts((p) => ({ ...p, [task.id]: msg }));
                                  alert(err instanceof Error ? err.message : "Failed");
                                } finally { setSendingMsg((p) => ({ ...p, [task.id]: false })); }
                              }}
                              className="flex-1 flex items-center justify-center gap-1 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 px-2.5 py-1.5 rounded-lg transition-colors"
                            >
                              <Send size={11} /> {sendingMsg[task.id] ? "Sending…" : "Send"}
                            </button>
                            <button
                              onClick={() => { setReviewModes((p) => ({ ...p, [task.id]: false })); setReplyTexts((p) => ({ ...p, [task.id]: "" })); }}
                              className="px-2.5 py-1.5 text-xs text-zinc-400 hover:text-zinc-600 border border-zinc-200 rounded-lg transition-colors"
                            >
                              <X size={11} />
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      onClick={() => navigate("/agent-queue")}
                      className="flex items-center gap-1 text-xs text-indigo-600 hover:text-indigo-800"
                    >
                      <Terminal size={11} /> View full logs <ChevronRight size={11} />
                    </button>
                    {isDone && (
                      <button
                        onClick={() => handleRequestReview(task)}
                        disabled={creatingReview[task.id]}
                        className="flex items-center gap-1 text-xs font-medium text-purple-600 hover:text-purple-800 hover:bg-purple-50 px-2 py-0.5 rounded-lg transition-colors disabled:opacity-40"
                      >
                        <SearchCode size={11} /> {creatingReview[task.id] ? "Requesting…" : "Request Code Review"}
                      </button>
                    )}
                  </div>
                </div>

                {/* PR creation — shown when implement run succeeded */}
                {isDone && hasImplementSuccess && (
                  <TaskPrPanel task={task} />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Ticket detail panel ───────────────────────────────────────────────────────

function DetailPanel({ ticket, onUpdate, onClose }: { ticket: Ticket; onUpdate: (t: Ticket) => void; onClose: () => void }) {
  const [full, setFull] = useState<Ticket>(ticket);
  const [commentText, setCommentText] = useState("");
  const [submittingComment, setSubmittingComment] = useState(false);
  const [users, setUsers] = useState<{ email: string; name: string | null }[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    api.getTicket(ticket.id).then(({ ticket: t }) => { setFull(t); }).catch(() => {});
    api.listUsers().then(({ users: u }) => setUsers(u)).catch(() => {});
  }, [ticket.id]);

  useEffect(() => { setFull(ticket); }, [ticket]);

  const patch = async (data: Parameters<typeof api.updateTicket>[1]) => {
    try {
      const { ticket: updated } = await api.updateTicket(full.id, data);
      setFull(updated);
      onUpdate(updated);
    } catch {
      setError("Failed to update.");
    }
  };

  const currentRepo = (() => {
    const r = full.labels.find((l) => l.startsWith("repo:"));
    if (r) return r.slice(5);
    if (full.labels.includes("all-repos")) return "all";
    return "";
  })();

  const handleAddComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commentText.trim()) return;
    setSubmittingComment(true);
    try {
      const { comment } = await api.addComment(full.id, commentText.trim());
      setFull((f) => ({ ...f, comments: [...(f.comments ?? []), comment] }));
      setCommentText("");
    } catch {
      setError("Failed to add comment.");
    } finally {
      setSubmittingComment(false);
    }
  };

  const sel = "w-full border border-zinc-200 rounded-lg px-2.5 py-1.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-300 text-zinc-800";

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-start gap-3 px-5 py-4 border-b border-zinc-100 bg-white">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1 flex-wrap">
            <span className="text-zinc-400 text-xs font-mono">#{full.number}</span>
            {TYPE_ICON[full.issueType]}
            <StatusBadge status={full.status} />
            <PriorityBadge priority={full.priority} />
          </div>
          <h2 className="font-semibold text-zinc-900 text-base leading-snug">{full.title}</h2>
          <p className="text-xs text-zinc-400 mt-0.5">
            Created {new Date(full.createdAt).toLocaleDateString()} · Updated {timeAgo(full.updatedAt)}
          </p>
        </div>
        <button onClick={onClose} className="shrink-0 text-zinc-400 hover:text-zinc-600 mt-0.5"><X size={16} /></button>
      </div>

      <div className="flex-1 overflow-y-auto">
        {/* Quick edits */}
        <div className="px-5 py-4 grid grid-cols-2 gap-3 border-b border-zinc-100">
          <div>
            <p className="text-xs font-medium text-zinc-400 mb-1">Assignee</p>
            <select value={full.assigneeEmails[0] ?? ""} onChange={(e) => patch({ assigneeEmails: e.target.value ? [e.target.value] : [] })} className={sel}>
              <option value="">Unassigned</option>
              {users.map((u) => <option key={u.email} value={u.email}>{u.name ?? u.email}</option>)}
            </select>
          </div>
          <div>
            <p className="text-xs font-medium text-zinc-400 mb-1">Priority</p>
            <select value={full.priority} onChange={(e) => patch({ priority: e.target.value as TicketPriority })} className={sel}>
              {(["LOW", "MEDIUM", "HIGH", "URGENT"] as TicketPriority[]).map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </div>
          <div className="col-span-2">
            <p className="text-xs font-medium text-zinc-400 mb-1">Repository</p>
            <select value={currentRepo} onChange={(e) => {
              const v = e.target.value;
              const other = full.labels.filter((l) => !l.startsWith("repo:") && l !== "all-repos");
              patch({ labels: v ? [...other, repoToLabel(v)] : other });
            }} className={sel}>
              <option value="">No repo</option>
              <option value="all">All repos</option>
              {TRADESOCIO_REPOS.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </div>
        </div>

        {/* Status transitions */}
        <div className="px-5 py-3 border-b border-zinc-100">
          <p className="text-xs font-medium text-zinc-400 mb-2">Move to</p>
          <div className="flex flex-wrap gap-1.5">
            {STATUSES.filter((s) => s !== full.status).map((s) => (
              <button
                key={s}
                onClick={() => patch({ status: s })}
                className={cn("px-2.5 py-1 rounded-full text-xs border transition-opacity hover:opacity-70", STATUS_STYLES[s])}
              >
                {s.replace("_", " ")}
              </button>
            ))}
          </div>
        </div>

        {/* Body */}
        {full.body && (
          <div className="px-5 py-4 border-b border-zinc-100">
            <p className="text-xs font-medium text-zinc-400 mb-2">Description</p>
            <p className="text-sm text-zinc-700 whitespace-pre-wrap leading-relaxed">{full.body}</p>
          </div>
        )}

        {/* Meta */}
        <div className="px-5 py-3 border-b border-zinc-100 flex flex-wrap gap-x-5 gap-y-1.5 text-xs text-zinc-500">
          {full.labels.length > 0 && (
            <div className="flex items-center gap-1">
              <span className="text-zinc-400">Labels:</span>
              {full.labels.map((l) => <span key={l} className="px-1.5 py-0.5 bg-zinc-100 rounded">{l}</span>)}
            </div>
          )}
          {full.linkedBranch && <span><span className="text-zinc-400">Branch:</span> <code className="bg-zinc-100 px-1 rounded">{full.linkedBranch}</code></span>}
          {full.linkedPrUrl && <a href={full.linkedPrUrl} target="_blank" rel="noreferrer" className="text-indigo-600 hover:underline">View PR →</a>}
          {full.milestone && <span><span className="text-zinc-400">Milestone:</span> {full.milestone}</span>}
          {full.estimatePoints != null && <span><span className="text-zinc-400">Estimate:</span> {full.estimatePoints} pts</span>}
        </div>

        {/* Comments */}
        <div className="px-5 py-4 space-y-3">
          {(full.comments?.length ?? 0) > 0 && (
            <div className="space-y-3 mb-4">
              <p className="text-xs font-medium text-zinc-400">Comments ({full.comments!.length})</p>
              {full.comments!.map((c) => <CommentItem key={c.id} comment={c} />)}
            </div>
          )}

          <form onSubmit={handleAddComment} className="space-y-2">
            <textarea
              className="w-full border border-zinc-200 rounded-lg px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-indigo-300 bg-white"
              rows={3}
              placeholder="Add a comment…"
              value={commentText}
              onChange={(e) => setCommentText(e.target.value)}
            />
            {error && <p className="text-xs text-red-600">{error}</p>}
            <button
              type="submit"
              disabled={submittingComment || !commentText.trim()}
              className="bg-zinc-900 hover:bg-zinc-700 disabled:opacity-40 text-white px-4 py-1.5 rounded-lg text-sm transition-colors"
            >
              {submittingComment ? "Posting…" : "Comment"}
            </button>
          </form>
        </div>

        <AgentSection ticket={full} />
      </div>
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

type Panel = { type: "none" } | { type: "create" } | { type: "detail"; ticket: Ticket };

const STATUS_FILTERS: Array<{ label: string; value: TicketStatus | "" }> = [
  { label: "All", value: "" },
  { label: "Open", value: "OPEN" },
  { label: "In progress", value: "IN_PROGRESS" },
  { label: "Review", value: "IN_REVIEW" },
  { label: "QA", value: "QA" },
  { label: "Deployed", value: "DEPLOYED" },
  { label: "Closed", value: "CLOSED" },
];

export default function TicketsPage() {
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [panel, setPanel] = useState<Panel>({ type: "none" });
  const [statusFilter, setStatusFilter] = useState<TicketStatus | "">("");
  const [typeFilter, setTypeFilter] = useState<TicketIssueType | "">("");

  const loadTickets = useCallback(async () => {
    setLoading(true);
    try {
      const { tickets: t } = await api.listTickets({ status: statusFilter || undefined, issueType: typeFilter || undefined, limit: 200 });
      setTickets(t);
    } catch {
      setError("Failed to load tickets.");
    } finally {
      setLoading(false);
    }
  }, [statusFilter, typeFilter]);

  useEffect(() => { loadTickets(); }, [loadTickets]);

  const handleCreated = (t: Ticket) => {
    setTickets((prev) => [t, ...prev]);
    setPanel({ type: "detail", ticket: t });
  };

  const handleUpdate = (updated: Ticket) => {
    setTickets((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
    setPanel({ type: "detail", ticket: updated });
  };

  const selectedId = panel.type === "detail" ? panel.ticket.id : null;
  const counts = tickets.reduce((acc, t) => { acc[t.status] = (acc[t.status] ?? 0) + 1; return acc; }, {} as Record<string, number>);
  const panelOpen = panel.type !== "none";

  return (
    <div className="flex h-full overflow-hidden">
      {/* Ticket list */}
      <div className={cn("flex flex-col border-r border-zinc-200 bg-white shrink-0 overflow-hidden", panelOpen ? "w-80" : "flex-1")}>
        {/* List header */}
        <div className="px-4 py-3 border-b border-zinc-100 flex items-center justify-between gap-2 shrink-0">
          <div>
            <h1 className="font-semibold text-zinc-900 text-sm">Tickets</h1>
            {!loading && (
              <p className="text-xs text-zinc-400">
                {Object.entries(counts).map(([s, n]) => `${n} ${s.replace("_", " ").toLowerCase()}`).join(" · ")}
              </p>
            )}
          </div>
          <button
            onClick={() => setPanel({ type: "create" })}
            className="flex items-center gap-1 bg-indigo-600 hover:bg-indigo-700 text-white px-3 py-1.5 rounded-lg text-xs font-medium transition-colors shrink-0"
          >
            <Plus size={12} /> New
          </button>
        </div>

        {/* Filters */}
        <div className="px-3 py-2 border-b border-zinc-100 space-y-2 shrink-0">
          <div className="flex flex-wrap gap-1">
            {STATUS_FILTERS.map(({ label, value }) => (
              <button
                key={value}
                onClick={() => setStatusFilter(value)}
                className={cn(
                  "px-2.5 py-1 rounded-full text-xs font-medium transition-colors",
                  statusFilter === value ? "bg-zinc-900 text-white" : "text-zinc-500 hover:bg-zinc-100"
                )}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="relative">
            <select
              className="w-full appearance-none border border-zinc-200 rounded-lg pl-3 pr-7 py-1.5 text-xs text-zinc-600 bg-white focus:outline-none"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as TicketIssueType | "")}
            >
              <option value="">All types</option>
              {(["TASK", "BUG", "FEATURE", "ENHANCEMENT", "CHORE"] as TicketIssueType[]).map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
            <ChevronDown size={12} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 pointer-events-none" />
          </div>
        </div>

        {/* List */}
        <div className="flex-1 overflow-y-auto">
          {loading ? (
            <div className="p-6 text-center text-sm text-zinc-400">Loading…</div>
          ) : error ? (
            <div className="p-6 text-center text-sm text-red-500">{error}</div>
          ) : tickets.length === 0 ? (
            <div className="p-6 text-center text-sm text-zinc-400">No tickets found.</div>
          ) : (
            tickets.map((t) => (
              <TicketRow
                key={t.id}
                ticket={t}
                selected={t.id === selectedId}
                onClick={() => setPanel({ type: "detail", ticket: t })}
              />
            ))
          )}
        </div>

        {/* Todos */}
        {!panelOpen && (
          <div className="border-t border-zinc-100 px-4 py-3 max-h-48 overflow-y-auto">
            <TodoMini />
          </div>
        )}
      </div>

      {/* Right panel */}
      {panelOpen && (
        <div className="flex-1 overflow-hidden bg-white">
          {panel.type === "create" && (
            <CreatePanel onCreated={handleCreated} onClose={() => setPanel({ type: "none" })} />
          )}
          {panel.type === "detail" && (
            <DetailPanel
              key={panel.ticket.id}
              ticket={panel.ticket}
              onUpdate={handleUpdate}
              onClose={() => setPanel({ type: "none" })}
            />
          )}
        </div>
      )}
    </div>
  );
}
