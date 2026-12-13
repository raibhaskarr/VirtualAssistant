import { useState, useEffect } from "react";
import { api, type Signal, type TicketIssueType, type TicketPriority } from "../api";

const TRADESOCIO_REPOS = [
  "AppMonitor", "BrunoAPI", "BrunoAdminAPI", "BrunoEngineShared",
  "CommonLibraryLinux", "CommonLibraryWindows", "E2ETesting",
  "EH-API", "EH-AdminPanel", "ExecutionHub", "FeedHealthMonitor",
  "MT4API", "MT5Feeder", "MT5Gateway", "ORMSV2", "ORMSV2-Admin",
  "OZFeeder", "OZGateway", "RedisFeeder", "VirtualDealer",
  "GlobalRHMService", "ObservabilityTicketBot", "StressRunner",
];

interface Props {
  signal: Signal;
  onCreated: (ticketId: string) => void;
  onClose: () => void;
}

export default function CreateTicketModal({ signal, onCreated, onClose }: Props) {
  const summary = typeof signal.metadata?.summary === "string" ? signal.metadata.summary : "";

  const [title, setTitle] = useState(signal.topic);
  const [issueType, setIssueType] = useState<TicketIssueType>("TASK");
  const [priority, setPriority] = useState<TicketPriority>(
    signal.urgency >= 0.7 ? "HIGH" : signal.urgency >= 0.4 ? "MEDIUM" : "LOW"
  );
  const [assigneeEmail, setAssigneeEmail] = useState("");
  const [estimate, setEstimate] = useState("");
  const [repo, setRepo] = useState("all");
  const [users, setUsers] = useState<{ id: string; email: string; name: string | null }[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api.listUsers().then((r) => setUsers(r.users)).catch(() => {});
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
    try {
      const labels: string[] = repo === "all" ? ["all-repos"] : [`repo:${repo}`];
      const result = await api.createTicket({
        title: title.trim(),
        body: summary || undefined,
        issueType,
        priority,
        labels,
        assigneeEmails: assigneeEmail ? [assigneeEmail] : [],
        estimatePoints: issueType === "TASK" && estimate ? Number(estimate) : undefined,
      });
      await api.attachSignalToTicket(signal.id, result.ticket.id);
      onCreated(result.ticket.id);
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg mx-4 p-6" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-base font-semibold text-gray-900">Create ticket</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-lg leading-none">✕</button>
        </div>

        <form onSubmit={submit} className="space-y-4">
          {/* Title */}
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">Title</label>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm text-gray-900 focus:outline-none focus:ring-1 focus:ring-blue-400"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            {/* Issue type */}
            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1">Type</label>
              <select
                value={issueType}
                onChange={(e) => setIssueType(e.target.value as TicketIssueType)}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm text-gray-900 focus:outline-none focus:ring-1 focus:ring-blue-400 bg-white"
              >
                <option value="BUG">Bug</option>
                <option value="FEATURE">Feature</option>
                <option value="TASK">Task</option>
                <option value="ENHANCEMENT">Enhancement</option>
                <option value="CHORE">Chore</option>
              </select>
            </div>

            {/* Priority */}
            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1">Priority</label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as TicketPriority)}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm text-gray-900 focus:outline-none focus:ring-1 focus:ring-blue-400 bg-white"
              >
                <option value="LOW">Low</option>
                <option value="MEDIUM">Medium</option>
                <option value="HIGH">High</option>
                <option value="URGENT">Urgent</option>
              </select>
            </div>
          </div>

          {/* Estimate — only for Task */}
          {issueType === "TASK" && (
            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1">Estimate (story points)</label>
              <input
                type="number"
                min={1}
                max={100}
                value={estimate}
                onChange={(e) => setEstimate(e.target.value)}
                placeholder="e.g. 3"
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm text-gray-900 focus:outline-none focus:ring-1 focus:ring-blue-400"
              />
            </div>
          )}

          {/* Assign to */}
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">Assign to</label>
            <select
              value={assigneeEmail}
              onChange={(e) => setAssigneeEmail(e.target.value)}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm text-gray-900 focus:outline-none focus:ring-1 focus:ring-blue-400 bg-white"
            >
              <option value="">Unassigned</option>
              {users.map((u) => (
                <option key={u.email} value={u.email}>
                  {u.name ?? u.email}
                </option>
              ))}
            </select>
          </div>

          {/* Repo */}
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-1">Repository</label>
            <select
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm text-gray-900 focus:outline-none focus:ring-1 focus:ring-blue-400 bg-white"
            >
              <option value="all">All repos</option>
              {TRADESOCIO_REPOS.map((r) => (
                <option key={r} value={r}>{r}</option>
              ))}
            </select>
          </div>

          {summary && (
            <div className="bg-gray-50 rounded-lg px-3 py-2">
              <p className="text-xs text-gray-400 font-medium mb-0.5">Context from signal</p>
              <p className="text-xs text-gray-600 line-clamp-3">{summary}</p>
            </div>
          )}

          {error && <p className="text-xs text-red-600">{error}</p>}

          <div className="flex gap-2 pt-1">
            <button
              type="submit"
              disabled={saving}
              className="flex-1 py-2 rounded-lg bg-gray-900 text-white text-sm font-medium hover:bg-gray-700 disabled:opacity-50"
            >
              {saving ? "Creating…" : "Create ticket"}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-gray-200 text-sm text-gray-600 hover:bg-gray-50"
            >
              Cancel
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
