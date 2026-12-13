import { useState, useEffect, useCallback } from "react";
import { api, type AgentTask, type AgentRun, type AgentName } from "../api";

const AGENT_OPTIONS: { value: AgentName; label: string }[] = [
  { value: "claude-code", label: "Claude Code" },
  { value: "gemini-cli", label: "Gemini CLI" },
  { value: "codex", label: "Codex" },
];

const STATUS_COLOR: Record<string, string> = {
  PENDING: "bg-gray-100 text-gray-600",
  RUNNING: "bg-blue-100 text-blue-700",
  DONE: "bg-green-100 text-green-700",
  SUCCEEDED: "bg-green-100 text-green-700",
  FAILED: "bg-red-100 text-red-700",
};

function StatusBadge({ status }: { status: string }) {
  return (
    <span className={`px-2 py-0.5 rounded text-xs font-medium ${STATUS_COLOR[status] ?? "bg-gray-100 text-gray-600"}`}>
      {status}
    </span>
  );
}

function RunCard({ run }: { run: AgentRun }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="border border-gray-200 rounded p-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono font-medium">{run.agent}</span>
        <div className="flex items-center gap-2">
          {run.durationMs != null && (
            <span className="text-gray-400 text-xs">{(run.durationMs / 1000).toFixed(1)}s</span>
          )}
          <StatusBadge status={run.status} />
        </div>
      </div>
      {run.changedFiles.length > 0 && (
        <div className="mt-2 text-xs text-gray-500">
          {run.changedFiles.length} file{run.changedFiles.length !== 1 ? "s" : ""} changed:{" "}
          {run.changedFiles.slice(0, 5).map((f) => f.path).join(", ")}
          {run.changedFiles.length > 5 && ` +${run.changedFiles.length - 5} more`}
        </div>
      )}
      {run.error && <div className="mt-1 text-xs text-red-600">{run.error}</div>}
      {(run.stdout || run.stderr) && (
        <button
          className="mt-2 text-xs text-blue-600 underline"
          onClick={() => setExpanded((x) => !x)}
        >
          {expanded ? "hide output" : "show output"}
        </button>
      )}
      {expanded && (
        <pre className="mt-2 p-2 bg-gray-50 rounded text-xs overflow-auto max-h-60 whitespace-pre-wrap">
          {run.stdout || run.stderr}
        </pre>
      )}
    </div>
  );
}

function TaskCard({ task, onSelect }: { task: AgentTask; onSelect: (t: AgentTask) => void }) {
  return (
    <div
      className="border border-gray-200 rounded-lg p-4 cursor-pointer hover:border-gray-400 transition-colors"
      onClick={() => onSelect(task)}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex-1 min-w-0">
          <p className="font-medium truncate">{task.title}</p>
          <p className="text-xs text-gray-400 mt-0.5 font-mono truncate">{task.repoPath}</p>
        </div>
        <StatusBadge status={task.status} />
      </div>
      <div className="mt-2 flex gap-1 flex-wrap">
        {task.runs.map((r) => (
          <span key={r.id} className="text-xs flex items-center gap-1">
            <span className="font-mono">{r.agent}</span>
            <StatusBadge status={r.status} />
          </span>
        ))}
      </div>
      <p className="text-xs text-gray-400 mt-2">
        {new Date(task.createdAt).toLocaleString()}
      </p>
    </div>
  );
}

function TaskDetail({ task, onClose, onRefresh }: { task: AgentTask; onClose: () => void; onRefresh: () => void }) {
  const isActive = task.status === "PENDING" || task.status === "RUNNING";

  useEffect(() => {
    if (!isActive) return;
    const id = setInterval(onRefresh, 4000);
    return () => clearInterval(id);
  }, [isActive, onRefresh]);

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-2xl max-h-[90vh] flex flex-col">
        <div className="flex items-start justify-between p-5 border-b">
          <div>
            <h2 className="font-semibold text-lg">{task.title}</h2>
            <p className="text-xs text-gray-400 font-mono mt-0.5">{task.repoPath}</p>
          </div>
          <div className="flex items-center gap-3">
            <StatusBadge status={task.status} />
            <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl leading-none">&times;</button>
          </div>
        </div>
        <div className="p-5 overflow-y-auto flex-1">
          <p className="text-sm text-gray-600 whitespace-pre-wrap mb-4">{task.description}</p>
          <h3 className="font-medium text-sm mb-2">Agent runs</h3>
          <div className="flex flex-col gap-2">
            {task.runs.map((run) => (
              <RunCard key={run.id} run={run} />
            ))}
          </div>
        </div>
        {isActive && (
          <div className="px-5 py-3 border-t text-xs text-blue-600 flex items-center gap-1">
            <span className="animate-pulse">●</span> Running — auto-refreshing every 4s
          </div>
        )}
      </div>
    </div>
  );
}

export default function TasksPage() {
  const [tasks, setTasks] = useState<AgentTask[]>([]);
  const [selected, setSelected] = useState<AgentTask | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [form, setForm] = useState({
    title: "",
    description: "",
    repoPath: "",
    agents: ["claude-code"] as AgentName[],
  });
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState("");

  const loadTasks = useCallback(async () => {
    try {
      const { tasks } = await api.listAgentTasks();
      setTasks(tasks);
      // Keep selected task in sync
      if (selected) {
        const fresh = tasks.find((t) => t.id === selected.id);
        if (fresh) setSelected(fresh);
      }
    } catch {
      setError("Failed to load tasks.");
    } finally {
      setLoading(false);
    }
  }, [selected]);

  useEffect(() => { loadTasks(); }, []);

  const toggleAgent = (agent: AgentName) => {
    setForm((f) => ({
      ...f,
      agents: f.agents.includes(agent) ? f.agents.filter((a) => a !== agent) : [...f.agents, agent],
    }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (form.agents.length === 0) { setFormError("Select at least one agent."); return; }
    setSubmitting(true);
    setFormError("");
    try {
      const { task } = await api.createAgentTask(form);
      setTasks((prev) => [task, ...prev]);
      setSelected(task);
      setForm({ title: "", description: "", repoPath: "", agents: ["claude-code"] });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to create task.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-gray-50 p-6">
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-semibold">Agent tasks</h1>
          <div className="flex gap-3 text-sm">
            <a href="/" className="text-gray-500 hover:text-gray-800">Capture</a>
            <a href="/search" className="text-gray-500 hover:text-gray-800">Search</a>
            <a href="/tickets" className="text-gray-500 hover:text-gray-800">Tickets</a>
            <a href="/signals" className="text-gray-500 hover:text-gray-800">Signals</a>
          </div>
        </div>

        {/* Create form */}
        <form onSubmit={handleSubmit} className="bg-white border border-gray-200 rounded-xl p-5 space-y-3">
          <h2 className="font-medium text-sm">Dispatch a new task</h2>
          <input
            className="w-full border rounded px-3 py-2 text-sm"
            placeholder="Title"
            value={form.title}
            onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
            required
          />
          <textarea
            className="w-full border rounded px-3 py-2 text-sm font-mono resize-y"
            rows={4}
            placeholder="Describe the feature or task in plain English..."
            value={form.description}
            onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
            required
          />
          <input
            className="w-full border rounded px-3 py-2 text-sm font-mono"
            placeholder="Repo path on server (e.g. /home/tsadmin/tradesocio/virtualAssistant)"
            value={form.repoPath}
            onChange={(e) => setForm((f) => ({ ...f, repoPath: e.target.value }))}
            required
          />
          <div>
            <p className="text-xs text-gray-500 mb-1.5">Agents to dispatch to (runs in parallel)</p>
            <div className="flex gap-2">
              {AGENT_OPTIONS.map(({ value, label }) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => toggleAgent(value)}
                  className={`px-3 py-1 rounded-full text-xs border transition-colors ${
                    form.agents.includes(value)
                      ? "bg-gray-900 text-white border-gray-900"
                      : "bg-white text-gray-600 border-gray-300 hover:border-gray-500"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {formError && <p className="text-xs text-red-600">{formError}</p>}
          <button
            type="submit"
            disabled={submitting}
            className="bg-gray-900 text-white px-4 py-2 rounded text-sm disabled:opacity-50"
          >
            {submitting ? "Dispatching…" : `Dispatch to ${form.agents.length} agent${form.agents.length !== 1 ? "s" : ""}`}
          </button>
        </form>

        {/* Task list */}
        {loading ? (
          <p className="text-sm text-gray-400">Loading…</p>
        ) : error ? (
          <p className="text-sm text-red-600">{error}</p>
        ) : tasks.length === 0 ? (
          <p className="text-sm text-gray-400">No tasks yet.</p>
        ) : (
          <div className="space-y-2">
            {tasks.map((t) => (
              <TaskCard key={t.id} task={t} onSelect={setSelected} />
            ))}
          </div>
        )}
      </div>

      {selected && (
        <TaskDetail
          task={selected}
          onClose={() => setSelected(null)}
          onRefresh={loadTasks}
        />
      )}
    </div>
  );
}
