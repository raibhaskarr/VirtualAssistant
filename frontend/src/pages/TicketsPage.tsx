import { useState, useEffect, useCallback } from "react";
import { api, getStoredUser, clearToken, type Ticket, type TicketComment, type TicketStatus, type TicketPriority, type TicketIssueType, type TodoItem } from "../api";
import { useNavigate } from "react-router-dom";
import { TRADESOCIO_REPOS, repoFromLabels, repoToLabel } from "../lib/repos";

// ── Helpers ───────────────────────────────────────────────────────────────────

const STATUS_STYLES: Record<TicketStatus, string> = {
  OPEN:        "bg-blue-50 text-blue-700 border border-blue-200",
  IN_PROGRESS: "bg-yellow-50 text-yellow-700 border border-yellow-200",
  IN_REVIEW:   "bg-purple-50 text-purple-700 border border-purple-200",
  QA:          "bg-orange-50 text-orange-700 border border-orange-200",
  DEPLOYED:    "bg-green-50 text-green-700 border border-green-200",
  CLOSED:      "bg-gray-100 text-gray-500 border border-gray-200",
};

const PRIORITY_STYLES: Record<TicketPriority, string> = {
  LOW:    "text-gray-400",
  MEDIUM: "text-blue-500",
  HIGH:   "text-orange-500",
  URGENT: "text-red-600 font-semibold",
};

const PRIORITY_DOT: Record<TicketPriority, string> = {
  LOW:    "bg-gray-300",
  MEDIUM: "bg-blue-400",
  HIGH:   "bg-orange-400",
  URGENT: "bg-red-500",
};

const TYPE_EMOJI: Record<TicketIssueType, string> = {
  BUG:         "🐛",
  FEATURE:     "✨",
  ENHANCEMENT: "⚡",
  TASK:        "📋",
  CHORE:       "🔧",
};

function StatusBadge({ status }: { status: TicketStatus }) {
  return (
    <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_STYLES[status]}`}>
      {status.replace("_", " ")}
    </span>
  );
}

function PriorityDot({ priority }: { priority: TicketPriority }) {
  return (
    <span className="flex items-center gap-1">
      <span className={`w-2 h-2 rounded-full inline-block ${PRIORITY_DOT[priority]}`} />
      <span className={`text-xs ${PRIORITY_STYLES[priority]}`}>{priority}</span>
    </span>
  );
}

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

// ── Nav ───────────────────────────────────────────────────────────────────────

function Nav() {
  const user = getStoredUser();
  const navigate = useNavigate();
  return (
    <nav className="bg-white border-b border-gray-200 px-6 py-3 flex items-center justify-between">
      <div className="flex items-center gap-6">
        <span className="font-semibold text-gray-900">VA</span>
        <div className="flex gap-4 text-sm">
          {[["Capture", "/"], ["Search", "/search"], ["Tickets", "/tickets"], ["Signals", "/signals"], ["Tasks", "/tasks"], ["Deployments", "/deployments"]].map(([label, href]) => (
            <a
              key={href}
              href={href}
              className={`hover:text-gray-900 transition-colors ${href === "/tickets" ? "text-gray-900 font-medium" : "text-gray-500"}`}
            >
              {label}
            </a>
          ))}
        </div>
      </div>
      <div className="flex items-center gap-4 text-sm">
        <span className="text-gray-400">{user?.email}</span>
        <button
          onClick={() => { clearToken(); navigate("/login"); }}
          className="text-gray-400 hover:text-gray-700"
        >
          Log out
        </button>
      </div>
    </nav>
  );
}

// ── Ticket detail modal ───────────────────────────────────────────────────────

function CommentItem({ comment }: { comment: TicketComment }) {
  return (
    <div className="border-t border-gray-100 pt-3">
      <div className="flex items-center gap-2 mb-1">
        <span className="text-xs font-medium text-gray-700">{comment.author}</span>
        <span className="text-xs text-gray-400">{timeAgo(comment.createdAt)}</span>
      </div>
      <p className="text-sm text-gray-700 whitespace-pre-wrap">{comment.text}</p>
    </div>
  );
}

function TicketDetail({
  ticket,
  onClose,
  onUpdate,
}: {
  ticket: Ticket;
  onClose: () => void;
  onUpdate: (t: Ticket) => void;
}) {
  const [full, setFull] = useState<Ticket>(ticket);
  const [commentText, setCommentText] = useState("");
  const [submittingComment, setSubmittingComment] = useState(false);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [users, setUsers] = useState<{ email: string; name: string | null }[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    api.getTicket(ticket.id).then(({ ticket: t }) => setFull(t)).catch(() => {});
    api.listUsers().then(({ users: u }) => setUsers(u)).catch(() => {});
  }, [ticket.id]);

  const patch = async (data: Parameters<typeof api.updateTicket>[1]) => {
    try {
      const { ticket: updated } = await api.updateTicket(full.id, data);
      setFull(updated);
      onUpdate(updated);
    } catch {
      setError("Failed to update ticket.");
    }
  };

  const handleStatusChange = async (status: TicketStatus) => {
    setUpdatingStatus(true);
    try { await patch({ status }); } finally { setUpdatingStatus(false); }
  };

  const handleAssigneeChange = async (email: string) => {
    await patch({ assigneeEmails: email ? [email] : [] });
  };

  const handlePriorityChange = async (priority: TicketPriority) => {
    await patch({ priority });
  };

  const handleRepoChange = async (repo: string) => {
    const otherLabels = full.labels.filter((l) => !l.startsWith("repo:") && l !== "all-repos");
    const newLabels = repo ? [...otherLabels, repoToLabel(repo)] : otherLabels;
    await patch({ labels: newLabels });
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

  const STATUSES: TicketStatus[] = ["OPEN", "IN_PROGRESS", "IN_REVIEW", "CLOSED"];

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div
        className="bg-white rounded-xl shadow-xl w-full max-w-2xl max-h-[90vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between p-5 border-b">
          <div className="flex-1 min-w-0 pr-4">
            <div className="flex items-center gap-2 mb-1">
              <span className="text-gray-400 text-xs font-mono">#{full.number}</span>
              <span>{TYPE_EMOJI[full.issueType]}</span>
              <StatusBadge status={full.status} />
            </div>
            <h2 className="font-semibold text-gray-900 text-lg leading-snug">{full.title}</h2>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl leading-none shrink-0">×</button>
        </div>

        <div className="overflow-y-auto flex-1 p-5 space-y-5">
          {/* Editable fields */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <p className="text-xs font-medium text-gray-500 mb-1">Assignee</p>
              <select
                value={full.assigneeEmails[0] ?? ""}
                onChange={(e) => handleAssigneeChange(e.target.value)}
                className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm text-gray-800 bg-white focus:outline-none focus:ring-1 focus:ring-blue-400"
              >
                <option value="">Unassigned</option>
                {users.map((u) => (
                  <option key={u.email} value={u.email}>{u.name ?? u.email}</option>
                ))}
              </select>
            </div>
            <div>
              <p className="text-xs font-medium text-gray-500 mb-1">Priority</p>
              <select
                value={full.priority}
                onChange={(e) => handlePriorityChange(e.target.value as TicketPriority)}
                className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm text-gray-800 bg-white focus:outline-none focus:ring-1 focus:ring-blue-400"
              >
                {(["LOW", "MEDIUM", "HIGH", "URGENT"] as TicketPriority[]).map((p) => (
                  <option key={p} value={p}>{p}</option>
                ))}
              </select>
            </div>
            <div className="col-span-2">
              <p className="text-xs font-medium text-gray-500 mb-1">Repository</p>
              <select
                value={currentRepo}
                onChange={(e) => handleRepoChange(e.target.value)}
                className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm text-gray-800 bg-white focus:outline-none focus:ring-1 focus:ring-blue-400"
              >
                <option value="">No repo</option>
                <option value="all">All repos</option>
                {TRADESOCIO_REPOS.map((r) => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>
            </div>
          </div>

          {/* Status actions */}
          <div>
            <p className="text-xs font-medium text-gray-500 mb-2">Move to</p>
            <div className="flex gap-2 flex-wrap">
              {STATUSES.filter((s) => s !== full.status).map((s) => (
                <button
                  key={s}
                  disabled={updatingStatus}
                  onClick={() => handleStatusChange(s)}
                  className={`px-3 py-1 rounded-full text-xs border transition-colors hover:opacity-80 disabled:opacity-40 ${STATUS_STYLES[s]}`}
                >
                  {s.replace("_", " ")}
                </button>
              ))}
            </div>
          </div>

          {/* Body */}
          {full.body && (
            <div>
              <p className="text-xs font-medium text-gray-500 mb-1">Description</p>
              <p className="text-sm text-gray-700 whitespace-pre-wrap leading-relaxed">{full.body}</p>
            </div>
          )}

          {/* Meta */}
          <div className="flex flex-wrap gap-x-6 gap-y-2 text-xs text-gray-500">
            {full.labels.length > 0 && (
              <div>
                <span className="font-medium text-gray-500">Labels: </span>
                {full.labels.map((l) => (
                  <span key={l} className="ml-1 px-1.5 py-0.5 bg-gray-100 rounded text-gray-600">{l}</span>
                ))}
              </div>
            )}
            {full.linkedBranch && <span><span className="font-medium">Branch:</span> <code className="bg-gray-100 px-1 rounded">{full.linkedBranch}</code></span>}
            {full.linkedPrUrl && <span><a href={full.linkedPrUrl} target="_blank" rel="noreferrer" className="text-blue-600 underline">View PR</a></span>}
            {full.milestone && <span><span className="font-medium">Milestone:</span> {full.milestone}</span>}
            {full.estimatePoints != null && <span><span className="font-medium">Estimate:</span> {full.estimatePoints} pts</span>}
          </div>

          {/* Comments */}
          {(full.comments?.length ?? 0) > 0 && (
            <div>
              <p className="text-xs font-medium text-gray-500 mb-2">Comments ({full.comments!.length})</p>
              <div className="space-y-3">
                {full.comments!.map((c) => <CommentItem key={c.id} comment={c} />)}
              </div>
            </div>
          )}

          {/* Add comment */}
          <form onSubmit={handleAddComment} className="space-y-2">
            <textarea
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm resize-none focus:outline-none focus:border-gray-400"
              rows={3}
              placeholder="Add a comment…"
              value={commentText}
              onChange={(e) => setCommentText(e.target.value)}
            />
            {error && <p className="text-xs text-red-600">{error}</p>}
            <button
              type="submit"
              disabled={submittingComment || !commentText.trim()}
              className="bg-gray-900 text-white px-4 py-1.5 rounded text-sm disabled:opacity-40"
            >
              {submittingComment ? "Posting…" : "Comment"}
            </button>
          </form>
        </div>

        <div className="px-5 py-3 border-t text-xs text-gray-400">
          Created {new Date(full.createdAt).toLocaleString()} · Updated {timeAgo(full.updatedAt)}
        </div>
      </div>
    </div>
  );
}

// ── Ticket card ───────────────────────────────────────────────────────────────

function RepoTag({ labels }: { labels: string[] }) {
  const repo = repoFromLabels(labels);
  if (!repo) return null;
  return (
    <span className="px-1.5 py-0.5 bg-indigo-50 text-indigo-600 rounded text-xs font-medium">{repo}</span>
  );
}

function TicketCard({ ticket, onClick }: { ticket: Ticket; onClick: () => void }) {
  return (
    <div
      className="bg-white border border-gray-200 rounded-lg p-4 cursor-pointer hover:border-gray-400 hover:shadow-sm transition-all"
      onClick={onClick}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1 flex-wrap">
            <span className="text-gray-400 text-xs font-mono">#{ticket.number}</span>
            <span className="text-sm">{TYPE_EMOJI[ticket.issueType]}</span>
            <RepoTag labels={ticket.labels} />
          </div>
          <p className="font-medium text-gray-900 truncate">{ticket.title}</p>
          {ticket.body && (
            <p className="text-xs text-gray-500 mt-1 line-clamp-2">{ticket.body}</p>
          )}
        </div>
        <div className="flex flex-col items-end gap-1.5 shrink-0">
          <StatusBadge status={ticket.status} />
          <PriorityDot priority={ticket.priority} />
        </div>
      </div>
      <div className="flex items-center gap-3 mt-3 text-xs text-gray-400">
        {ticket.assigneeEmails.length > 0 && (
          <span>{ticket.assigneeEmails[0]}{ticket.assigneeEmails.length > 1 ? ` +${ticket.assigneeEmails.length - 1}` : ""}</span>
        )}
        {ticket.milestone && <span>· {ticket.milestone}</span>}
        <span className="ml-auto">{timeAgo(ticket.createdAt)}</span>
      </div>
    </div>
  );
}

// ── Create form ───────────────────────────────────────────────────────────────

function CreateForm({ onCreated }: { onCreated: (t: Ticket) => void }) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ title: "", body: "", issueType: "TASK" as TicketIssueType, priority: "MEDIUM" as TicketPriority, repo: "", assigneeEmail: "" });
  const [users, setUsers] = useState<{ email: string; name: string | null }[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (open) api.listUsers().then(({ users: u }) => setUsers(u)).catch(() => {});
  }, [open]);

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
      setForm({ title: "", body: "", issueType: "TASK", priority: "MEDIUM", repo: "", assigneeEmail: "" });
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create ticket.");
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="bg-gray-900 text-white px-4 py-2 rounded-lg text-sm hover:bg-gray-700 transition-colors"
      >
        + New ticket
      </button>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="bg-white border border-gray-200 rounded-xl p-5 space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="font-medium text-sm">New ticket</h2>
        <button type="button" onClick={() => setOpen(false)} className="text-gray-400 hover:text-gray-600 text-lg leading-none">×</button>
      </div>
      <input
        className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-gray-400"
        placeholder="Title"
        value={form.title}
        onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
        required
      />
      <textarea
        className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm resize-y focus:outline-none focus:border-gray-400"
        rows={3}
        placeholder="Description (optional)"
        value={form.body}
        onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))}
      />
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-xs text-gray-500 mb-1">Type</label>
          <select
            className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-gray-400 bg-white"
            value={form.issueType}
            onChange={(e) => setForm((f) => ({ ...f, issueType: e.target.value as TicketIssueType }))}
          >
            {(["TASK", "BUG", "FEATURE", "ENHANCEMENT", "CHORE"] as TicketIssueType[]).map((t) => (
              <option key={t} value={t}>{TYPE_EMOJI[t]} {t}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs text-gray-500 mb-1">Priority</label>
          <select
            className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-gray-400 bg-white"
            value={form.priority}
            onChange={(e) => setForm((f) => ({ ...f, priority: e.target.value as TicketPriority }))}
          >
            {(["LOW", "MEDIUM", "HIGH", "URGENT"] as TicketPriority[]).map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-xs text-gray-500 mb-1">Assign to</label>
          <select
            className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-gray-400 bg-white"
            value={form.assigneeEmail}
            onChange={(e) => setForm((f) => ({ ...f, assigneeEmail: e.target.value }))}
          >
            <option value="">Unassigned</option>
            {users.map((u) => (
              <option key={u.email} value={u.email}>{u.name ?? u.email}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs text-gray-500 mb-1">Repository</label>
          <select
            className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-gray-400 bg-white"
            value={form.repo}
            onChange={(e) => setForm((f) => ({ ...f, repo: e.target.value }))}
          >
            <option value="">No repo</option>
            <option value="all">All repos</option>
            {TRADESOCIO_REPOS.map((r) => (
              <option key={r} value={r}>{r}</option>
            ))}
          </select>
        </div>
      </div>
      {error && <p className="text-xs text-red-600">{error}</p>}
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={submitting}
          className="bg-gray-900 text-white px-4 py-2 rounded-lg text-sm disabled:opacity-40"
        >
          {submitting ? "Creating…" : "Create ticket"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="text-sm text-gray-500 hover:text-gray-800 px-3">
          Cancel
        </button>
      </div>
    </form>
  );
}

// ── Todos panel ───────────────────────────────────────────────────────────────

function TodosPanel() {
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.listTodos(false).then(({ todos: t }) => setTodos(t)).catch(() => {}).finally(() => setLoading(false));
  }, []);

  const handleDone = async (id: string) => {
    try {
      await api.markTodoDone(id);
      setTodos((prev) => prev.filter((t) => t.id !== id));
    } catch {}
  };

  if (loading) return <p className="text-xs text-gray-400 p-4">Loading todos…</p>;
  if (todos.length === 0) return <p className="text-xs text-gray-400 p-4">No open todos.</p>;

  return (
    <ul className="divide-y divide-gray-100">
      {todos.map((todo) => (
        <li key={todo.id} className="flex items-start gap-3 px-4 py-3">
          <button
            onClick={() => handleDone(todo.id)}
            className="mt-0.5 w-4 h-4 rounded border border-gray-300 hover:border-gray-500 hover:bg-gray-50 shrink-0"
            title="Mark done"
          />
          <div className="flex-1 min-w-0">
            <p className="text-sm text-gray-800">{todo.title}</p>
            {todo.notes && <p className="text-xs text-gray-400 truncate">{todo.notes}</p>}
            {todo.assigneeEmail && <p className="text-xs text-gray-400">{todo.assigneeEmail}</p>}
          </div>
          <span className="text-xs text-gray-300 shrink-0">{todo.source}</span>
        </li>
      ))}
    </ul>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

const STATUS_FILTERS: Array<{ label: string; value: TicketStatus | "" }> = [
  { label: "All", value: "" },
  { label: "Open", value: "OPEN" },
  { label: "In progress", value: "IN_PROGRESS" },
  { label: "In review", value: "IN_REVIEW" },
  { label: "QA", value: "QA" },
  { label: "Deployed", value: "DEPLOYED" },
  { label: "Closed", value: "CLOSED" },
];

export default function TicketsPage() {
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<Ticket | null>(null);
  const [statusFilter, setStatusFilter] = useState<TicketStatus | "">("");
  const [typeFilter, setTypeFilter] = useState<TicketIssueType | "">("");

  const loadTickets = useCallback(async () => {
    try {
      const { tickets: t } = await api.listTickets({
        status: statusFilter || undefined,
        issueType: typeFilter || undefined,
        limit: 100,
      });
      setTickets(t);
    } catch {
      setError("Failed to load tickets.");
    } finally {
      setLoading(false);
    }
  }, [statusFilter, typeFilter]);

  useEffect(() => { loadTickets(); }, [loadTickets]);

  const handleCreated = (t: Ticket) => setTickets((prev) => [t, ...prev]);

  const handleUpdate = (updated: Ticket) => {
    setTickets((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
    setSelected(updated);
  };

  // Group by status for the board-like summary
  const counts = tickets.reduce((acc, t) => {
    acc[t.status] = (acc[t.status] ?? 0) + 1;
    return acc;
  }, {} as Record<string, number>);

  return (
    <div className="min-h-screen bg-gray-50">
      <Nav />

      <div className="max-w-5xl mx-auto px-6 py-6 space-y-5">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl font-semibold text-gray-900">Tickets</h1>
            {!loading && (
              <p className="text-xs text-gray-400 mt-0.5">
                {Object.entries(counts).map(([s, n]) => `${n} ${s.replace("_", " ").toLowerCase()}`).join(" · ")}
              </p>
            )}
          </div>
          <CreateForm onCreated={handleCreated} />
        </div>

        <div className="flex gap-6">
          {/* Main list */}
          <div className="flex-1 min-w-0 space-y-4">
            {/* Filters */}
            <div className="flex items-center gap-3">
              <div className="flex gap-1 bg-white border border-gray-200 rounded-lg p-1">
                {STATUS_FILTERS.map(({ label, value }) => (
                  <button
                    key={value}
                    onClick={() => setStatusFilter(value)}
                    className={`px-3 py-1 rounded-md text-xs transition-colors ${
                      statusFilter === value
                        ? "bg-gray-900 text-white"
                        : "text-gray-500 hover:text-gray-800"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <select
                className="border border-gray-200 rounded-lg px-3 py-1.5 text-xs text-gray-600 bg-white focus:outline-none"
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value as TicketIssueType | "")}
              >
                <option value="">All types</option>
                {(["TASK", "BUG", "FEATURE", "ENHANCEMENT", "CHORE"] as TicketIssueType[]).map((t) => (
                  <option key={t} value={t}>{TYPE_EMOJI[t]} {t}</option>
                ))}
              </select>
            </div>

            {/* List */}
            {loading ? (
              <p className="text-sm text-gray-400">Loading…</p>
            ) : error ? (
              <p className="text-sm text-red-600">{error}</p>
            ) : tickets.length === 0 ? (
              <p className="text-sm text-gray-400">No tickets found.</p>
            ) : (
              <div className="space-y-2">
                {tickets.map((t) => (
                  <TicketCard key={t.id} ticket={t} onClick={() => setSelected(t)} />
                ))}
              </div>
            )}
          </div>

          {/* Todos sidebar */}
          <div className="w-64 shrink-0">
            <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-gray-100">
                <h2 className="text-sm font-medium text-gray-700">Todos</h2>
                <p className="text-xs text-gray-400">From standups & AI</p>
              </div>
              <TodosPanel />
            </div>
          </div>
        </div>
      </div>

      {selected && (
        <TicketDetail
          ticket={selected}
          onClose={() => setSelected(null)}
          onUpdate={handleUpdate}
        />
      )}
    </div>
  );
}
