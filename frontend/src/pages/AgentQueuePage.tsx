import { useState, useEffect, useCallback, useRef } from "react";
import { Link } from "react-router-dom";
import { api, type AgentTask, type AgentRun, type AgentName } from "../api";
import { cn } from "../lib/utils";
import { Plus, X, ChevronDown, ChevronUp, Terminal, FileCode, RefreshCw, Bot, Ticket, CheckCircle, FlaskConical, GitPullRequest, ExternalLink, Hash, Layers, SearchCode, RotateCcw } from "lucide-react";

const AGENT_OPTIONS: { value: AgentName; label: string; color: string }[] = [
  { value: "claude-code", label: "Claude Code", color: "bg-orange-100 text-orange-700" },
  { value: "gemini-cli",  label: "Gemini CLI",  color: "bg-blue-100 text-blue-700"   },
  { value: "codex",       label: "Codex",       color: "bg-emerald-100 text-emerald-700" },
];

const STATUS_STYLES: Record<string, string> = {
  PENDING:   "bg-zinc-100 text-zinc-600",
  RUNNING:   "bg-blue-100 text-blue-700",
  DONE:      "bg-emerald-100 text-emerald-700",
  SUCCEEDED: "bg-emerald-100 text-emerald-700",
  FAILED:    "bg-red-100 text-red-700",
};

function timeAgo(iso: string) {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function StatusBadge({ status }: { status: string }) {
  return (
    <span className={cn("text-xs font-medium px-2 py-0.5 rounded-full", STATUS_STYLES[status] ?? STATUS_STYLES.PENDING)}>
      {status}
    </span>
  );
}

function AgentBadge({ agent }: { agent: AgentName }) {
  const opt = AGENT_OPTIONS.find((o) => o.value === agent);
  return (
    <span className={cn("text-xs font-medium px-2 py-0.5 rounded-full", opt?.color ?? "bg-zinc-100 text-zinc-600")}>
      {opt?.label ?? agent}
    </span>
  );
}

// ── NDJSON step parsing ───────────────────────────────────────────────────────

type Step =
  | { kind: "text"; text: string }
  | { kind: "tool_call"; toolName: string; primary: string; secondary?: string; toolUseId: string }
  | { kind: "tool_result"; output: string; toolUseId: string }
  | { kind: "result"; text: string };

function toolPrimary(name: string, input: Record<string, unknown>): string {
  switch (name) {
    case "Bash":      return String(input["command"] ?? "");
    case "Read":      return String(input["file_path"] ?? input["path"] ?? "");
    case "Write":     return String(input["file_path"] ?? input["path"] ?? "");
    case "Edit":      return String(input["file_path"] ?? input["path"] ?? "");
    case "Glob":      return String(input["pattern"] ?? "");
    case "Grep":      return String(input["pattern"] ?? "");
    case "WebFetch":  return String(input["url"] ?? "").slice(0, 120);
    case "WebSearch": return String(input["query"] ?? "");
    case "Task":      return String(input["description"] ?? input["prompt"] ?? "");
    default:          return Object.entries(input).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(" ").slice(0, 120);
  }
}

function toolSecondary(name: string, input: Record<string, unknown>): string | undefined {
  if (name === "Bash" && input["description"]) return String(input["description"]);
  if (name === "Grep" && input["glob"]) return `in ${input["glob"]}`;
  return undefined;
}

function parseClaudeOutput(stdout: string): { result: string | null; steps: Step[]; raw: string } {
  if (!stdout.trim()) return { result: null, steps: [], raw: stdout };

  type ContentBlock = {
    type: string; text?: string; thinking?: string; name?: string; id?: string;
    input?: Record<string, unknown>; tool_use_id?: string;
    content?: string | Array<{ type: string; text?: string }>;
  };

  const lines = stdout.split("\n").filter((l) => l.trim());
  let result: string | null = null;
  const steps: Step[] = [];

  for (const line of lines) {
    try {
      const ev = JSON.parse(line) as { type: string; result?: string; message?: { content?: ContentBlock[] } };

      if (ev.type === "result" && ev.result) {
        result = ev.result;
      } else if (ev.type === "assistant" && ev.message?.content) {
        for (const block of ev.message.content) {
          if (block.type === "text" && block.text?.trim()) {
            steps.push({ kind: "text", text: block.text.trim() });
          } else if (block.type === "tool_use" && block.name && block.id) {
            const input = block.input ?? {};
            steps.push({
              kind: "tool_call",
              toolName: block.name,
              primary: toolPrimary(block.name, input),
              secondary: toolSecondary(block.name, input),
              toolUseId: block.id,
            });
          }
          // 'thinking' blocks are skipped intentionally
        }
      } else if (ev.type === "user" && ev.message?.content) {
        for (const block of ev.message.content) {
          if (block.type === "tool_result" && block.tool_use_id) {
            const raw = block.content;
            const output = typeof raw === "string" ? raw
              : Array.isArray(raw) ? raw.map((c) => c.text ?? "").join("") : "";
            if (output.trim()) steps.push({ kind: "tool_result", output, toolUseId: block.tool_use_id });
          }
        }
      }
    } catch { /* skip partial / unparseable lines */ }
  }

  return { result, steps, raw: stdout };
}

// ── Step renderer ─────────────────────────────────────────────────────────────

const TOOL_STYLE: Record<string, { label: string; cls: string }> = {
  Bash:       { label: "$",      cls: "text-emerald-400" },
  Read:       { label: "Read",   cls: "text-sky-400" },
  Write:      { label: "Write",  cls: "text-orange-400" },
  Edit:       { label: "Edit",   cls: "text-violet-400" },
  Glob:       { label: "Glob",   cls: "text-zinc-400" },
  Grep:       { label: "Grep",   cls: "text-yellow-400" },
  WebFetch:   { label: "Fetch",  cls: "text-cyan-400" },
  WebSearch:  { label: "Search", cls: "text-cyan-400" },
  Task:       { label: "Task",   cls: "text-indigo-400" },
};

function StepRow({ step }: { step: Step }) {
  if (step.kind === "text") {
    return <p className="text-xs text-zinc-400 leading-relaxed whitespace-pre-wrap">{step.text}</p>;
  }
  if (step.kind === "tool_call") {
    const s = TOOL_STYLE[step.toolName] ?? { label: step.toolName, cls: "text-zinc-400" };
    const isBash = step.toolName === "Bash";
    return (
      <div className="font-mono text-xs space-y-0.5">
        <div className="flex items-start gap-2">
          <span className={cn("shrink-0 font-bold w-10 text-right", s.cls)}>{s.label}</span>
          <span className={cn("break-all", isBash ? "text-zinc-100" : "text-zinc-300")}>{step.primary}</span>
        </div>
        {step.secondary && <div className="text-zinc-500 pl-12">{step.secondary}</div>}
      </div>
    );
  }
  if (step.kind === "tool_result") {
    const lines = step.output.trimEnd().split("\n");
    const preview = lines.slice(0, 8).join("\n");
    const extra = lines.length - 8;
    return (
      <div className="font-mono text-xs text-zinc-400 pl-12 border-l-2 border-zinc-700 whitespace-pre-wrap leading-relaxed">
        {preview}
        {extra > 0 && <span className="text-zinc-600">{"\n"}…{extra} more line{extra > 1 ? "s" : ""}</span>}
      </div>
    );
  }
  return null;
}

function StepsView({ steps, isRunning, scrollRef }: { steps: Step[]; isRunning: boolean; scrollRef?: React.RefObject<HTMLDivElement> }) {
  const displaySteps = steps.filter((s) => s.kind !== "result");
  if (displaySteps.length === 0 && !isRunning) return null;
  return (
    <div ref={scrollRef} className="bg-zinc-900 rounded-lg p-3 overflow-y-auto max-h-80 space-y-1.5">
      {displaySteps.length === 0
        ? <span className="font-mono text-xs text-zinc-500 italic">Starting<span className="animate-pulse">…</span></span>
        : displaySteps.map((step, i) => <StepRow key={i} step={step} />)}
      {isRunning && displaySteps.length > 0 && <span className="font-mono text-xs text-blue-400 animate-pulse">▊</span>}
    </div>
  );
}

// ── Run card ──────────────────────────────────────────────────────────────────

function RunCard({ run, onApprove, onResume }: { run: AgentRun; onApprove?: (comment: string) => void; onResume?: () => void }) {
  const isRunning = run.status === "RUNNING";
  const isPlan = run.phase === "plan";
  const isReview = run.phase === "review";
  const isPlanDone = isPlan && run.status === "SUCCEEDED";
  const [logsOpen, setLogsOpen] = useState(isRunning || isPlanDone);
  const [traceOpen, setTraceOpen] = useState(false);
  const [rawOpen, setRawOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [approvalComment, setApprovalComment] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const durationSec = run.durationMs != null ? (run.durationMs / 1000).toFixed(1) : null;
  const { result: planResult, steps, raw } = parseClaudeOutput(run.stdout);
  const hasOutput = !!(run.stdout || run.stderr);

  useEffect(() => {
    if (isRunning && logsOpen && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [run.stdout, isRunning, logsOpen]);

  useEffect(() => {
    if (isRunning || isPlanDone) setLogsOpen(true);
  }, [isRunning, isPlanDone]);

  return (
    <div className={cn("border rounded-lg bg-white overflow-hidden", isPlan ? "border-indigo-200" : isReview ? "border-purple-200" : "border-zinc-200")}>
      <div className="flex items-center gap-3 px-4 py-2.5">
        <AgentBadge agent={run.agent} />
        {isPlan ? (
          <span className="flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-600">
            <FlaskConical size={10} /> Plan
          </span>
        ) : isReview ? (
          <span className="flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full bg-purple-50 text-purple-600">
            <SearchCode size={10} /> Code Review
          </span>
        ) : (
          <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-zinc-100 text-zinc-600">Implement</span>
        )}
        <StatusBadge status={run.status} />
        {isRunning && <RefreshCw size={11} className="text-blue-400 animate-spin" />}
        {run.exitCode != null && <span className="text-xs text-zinc-400">exit {run.exitCode}</span>}
        {durationSec && <span className="text-xs text-zinc-400">{durationSec}s</span>}
        <span className="text-xs text-zinc-400 ml-auto">{timeAgo(run.createdAt)}</span>
      </div>

      {run.error && (
        <div className="px-4 pb-1 flex items-center gap-3">
          <span className="text-xs text-red-600 flex-1">{run.error}</span>
          {run.status === "FAILED" && !isPlan && run.sessionId && onResume && (
            <button
              onClick={onResume}
              className="flex items-center gap-1 text-xs px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 rounded-lg font-medium transition-colors shrink-0"
            >
              <RotateCcw size={11} /> Resume
            </button>
          )}
        </div>
      )}

      {/* Plan — live step trace while running, final proposal when done */}
      {isPlan && (steps.length > 0 || isRunning) && (
        <div className="border-t border-indigo-100">
          <button
            onClick={() => setLogsOpen((o) => !o)}
            className="flex items-center gap-2 w-full px-4 py-2 text-xs text-indigo-600 hover:bg-indigo-50 transition-colors font-medium"
          >
            <FlaskConical size={12} />
            {isRunning ? "Analysing…" : "Proposal"}
            {logsOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          </button>
          {logsOpen && (
            <div className="px-4 pb-3 space-y-2">
              {/* While running: show live step trace */}
              {isRunning && (
                <StepsView steps={steps} isRunning={isRunning} scrollRef={scrollRef} />
              )}
              {/* When done: show prose proposal */}
              {!isRunning && planResult && (
                <div className="text-sm text-zinc-700 leading-relaxed whitespace-pre-wrap bg-indigo-50 rounded-lg p-3 max-h-96 overflow-y-auto">
                  {planResult}
                </div>
              )}
              {!isRunning && !planResult && (
                <span className="text-xs text-zinc-400 italic">No proposal returned.</span>
              )}
              {/* Approve section */}
              {isPlanDone && onApprove && (
                <div className="space-y-2 pt-1">
                  <textarea
                    className="w-full border border-zinc-200 rounded-lg px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-indigo-300 bg-white"
                    rows={3}
                    placeholder="Answer Claude's question or add feedback before implementing (optional)…"
                    value={approvalComment}
                    onChange={(e) => setApprovalComment(e.target.value)}
                  />
                  <button
                    onClick={() => onApprove(approvalComment)}
                    className="flex items-center gap-1.5 text-xs px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-medium transition-colors"
                  >
                    <CheckCircle size={12} /> Approve & Implement
                  </button>
                </div>
              )}
              {/* Show trace toggle (when done) */}
              {!isRunning && steps.filter(s => s.kind !== "result").length > 0 && (
                <button onClick={() => setTraceOpen((o) => !o)} className="text-xs text-zinc-400 hover:text-zinc-600 flex items-center gap-1">
                  <Terminal size={10} /> {traceOpen ? "Hide" : "Show"} step trace
                </button>
              )}
              {traceOpen && !isRunning && (
                <StepsView steps={steps} isRunning={false} />
              )}
              {/* Raw JSON toggle */}
              {planResult && (
                <button onClick={() => setRawOpen((o) => !o)} className="text-xs text-zinc-400 hover:text-zinc-600">
                  {rawOpen ? "Hide" : "Show"} raw JSON
                </button>
              )}
              {rawOpen && (
                <pre className="text-xs font-mono bg-zinc-900 text-zinc-300 rounded-lg p-3 overflow-auto max-h-48 whitespace-pre-wrap">
                  {raw}
                </pre>
              )}
            </div>
          )}
        </div>
      )}

      {/* Implement / review — step-by-step trace */}
      {!isPlan && (hasOutput || isRunning) && (
        <div className="border-t border-zinc-100">
          <button
            onClick={() => setLogsOpen((o) => !o)}
            className="flex items-center gap-2 w-full px-4 py-2 text-xs text-zinc-500 hover:bg-zinc-50 transition-colors"
          >
            <Terminal size={12} />
            {isRunning ? <span className="text-blue-500 font-medium">Live output</span> : "Steps"}
            {logsOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          </button>
          {logsOpen && (
            <div className="px-4 pb-3 space-y-2">
              <StepsView steps={steps} isRunning={isRunning} scrollRef={isRunning ? scrollRef : undefined} />
              {run.stderr && (
                <pre className="text-xs font-mono bg-red-950 text-red-300 rounded-lg p-2 overflow-auto max-h-32 whitespace-pre-wrap">
                  {run.stderr.slice(0, 2000)}
                </pre>
              )}
            </div>
          )}
        </div>
      )}

      {/* Changed files */}
      {run.changedFiles.length > 0 && (
        <div className="border-t border-zinc-100">
          <button onClick={() => setFilesOpen((o) => !o)} className="flex items-center gap-2 w-full px-4 py-2 text-xs text-zinc-500 hover:bg-zinc-50 transition-colors">
            <FileCode size={12} />
            {run.changedFiles.length} changed {run.changedFiles.length === 1 ? "file" : "files"}
            {filesOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          </button>
          {filesOpen && (
            <div className="px-4 pb-3 space-y-1">
              {run.changedFiles.map((f, i) => (
                <div key={i} className="flex items-center gap-2 text-xs">
                  <span className={cn("px-1.5 py-0.5 rounded font-mono text-xs",
                    f.status === "added" ? "bg-emerald-50 text-emerald-700" :
                    f.status === "deleted" ? "bg-red-50 text-red-700" : "bg-zinc-100 text-zinc-600"
                  )}>{f.status[0].toUpperCase()}</span>
                  <code className="text-zinc-700">{f.path}</code>
                  {f.oldPath && <span className="text-zinc-400">(was {f.oldPath})</span>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── Task number helper ────────────────────────────────────────────────────────

function taskLabel(task: AgentTask): string {
  return task.number != null ? `#${task.number}` : `#${task.id.slice(0, 8)}`;
}

// ── Task card ─────────────────────────────────────────────────────────────────

function TaskCard({ task, selected, onClick }: { task: AgentTask; selected: boolean; onClick: () => void }) {
  const latestRun = task.runs[task.runs.length - 1];
  const isRunning = task.status === "RUNNING";
  const hasSubTasks = task.subTasks && task.subTasks.length > 0;

  return (
    <button
      onClick={onClick}
      className={cn(
        "w-full text-left px-4 py-3 border-b border-zinc-100 hover:bg-zinc-50 transition-colors",
        selected && "bg-indigo-50 border-l-2 border-l-indigo-500"
      )}
    >
      <div className="flex items-start gap-2 mb-1.5">
        <Bot size={14} className={cn("shrink-0 mt-0.5", isRunning ? "text-blue-500 animate-pulse" : "text-zinc-400")} />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 mb-0.5 flex-wrap">
            <span className="text-xs font-mono text-zinc-400">{taskLabel(task)}</span>
            {hasSubTasks && (
              <span className="flex items-center gap-0.5 text-xs font-medium px-1.5 py-0.5 rounded-full bg-indigo-50 text-indigo-600">
                <Layers size={9} /> Project task
              </span>
            )}
          </div>
          <p className={cn("text-sm font-medium truncate", selected ? "text-indigo-900" : "text-zinc-800")}>{task.title}</p>
          {task.repoPath && <p className="text-xs text-zinc-400 truncate mt-0.5">{task.repoPath}</p>}
          {task.ticketId && (
            <Link to="/tickets" onClick={(e) => e.stopPropagation()} className="inline-flex items-center gap-1 text-xs text-indigo-500 hover:text-indigo-700 mt-0.5">
              <Ticket size={10} /> From ticket
            </Link>
          )}
        </div>
        <StatusBadge status={task.status} />
      </div>
      {/* Sub-tasks mini list */}
      {hasSubTasks && (
        <div className="pl-5 mt-1.5 space-y-0.5">
          {task.subTasks!.map((sub) => (
            <div key={sub.id} className="flex items-center gap-1.5 text-xs text-zinc-500">
              <span className={cn("w-1.5 h-1.5 rounded-full shrink-0",
                sub.status === "DONE" ? "bg-emerald-500" :
                sub.status === "RUNNING" ? "bg-blue-500" :
                sub.status === "FAILED" ? "bg-red-500" : "bg-zinc-300"
              )} />
              <span className="font-mono text-zinc-400">{taskLabel(sub)}</span>
              <span className="truncate">{sub.repoPath ? sub.repoPath.split("/").pop() : sub.title}</span>
            </div>
          ))}
        </div>
      )}
      <div className="flex items-center gap-2 pl-5 mt-1">
        {latestRun && <AgentBadge agent={latestRun.agent} />}
        <span className="text-xs text-zinc-400 ml-auto">{timeAgo(task.createdAt)}</span>
      </div>
    </button>
  );
}

// ── Create form ───────────────────────────────────────────────────────────────

function CreatePanel({ onCreated, onClose }: { onCreated: (t: AgentTask) => void; onClose: () => void }) {
  const [form, setForm] = useState({ title: "", description: "", repoPath: "", agents: ["claude-code"] as AgentName[] });
  const [repos, setRepos] = useState<{ name: string; path: string; remoteUrl: string | null }[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api.listAgentRepos().then(({ repos: r }) => {
      setRepos(r);
      if (r.length > 0 && !form.repoPath) setForm((f) => ({ ...f, repoPath: r[0].path }));
    }).catch(() => {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title.trim() || form.agents.length === 0) return;
    setSubmitting(true);
    setError("");
    try {
      const { task } = await api.createAgentTask({
        title: form.title.trim(),
        description: form.description.trim(),
        repoPath: form.repoPath.trim(),
        agents: form.agents,
        phase: "plan",
      });
      onCreated(task);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create task.");
    } finally {
      setSubmitting(false);
    }
  };

  const toggleAgent = (agent: AgentName) => {
    setForm((f) => ({
      ...f,
      agents: f.agents.includes(agent) ? f.agents.filter((a) => a !== agent) : [...f.agents, agent],
    }));
  };

  const inp = "w-full border border-zinc-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-300 text-zinc-800";

  return (
    <form onSubmit={handleSubmit} className="flex flex-col h-full">
      <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-100">
        <h2 className="font-semibold text-zinc-900">New agent task</h2>
        <button type="button" onClick={onClose} className="text-zinc-400 hover:text-zinc-600"><X size={16} /></button>
      </div>
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
        <div>
          <label className="block text-xs font-medium text-zinc-500 mb-1">Task title *</label>
          <input className={inp} placeholder="Fix auth bug in login flow" value={form.title}
            onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} required autoFocus />
        </div>
        <div>
          <label className="block text-xs font-medium text-zinc-500 mb-1">Description / instructions</label>
          <textarea className={cn(inp, "resize-none")} rows={5}
            placeholder="Detailed instructions for the agent…"
            value={form.description}
            onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-zinc-500 mb-1">Repository *</label>
          <input
            list="aq-repo-suggestions"
            className={inp}
            placeholder="https://github.com/org/repo or /local/path"
            value={form.repoPath}
            onChange={(e) => setForm((f) => ({ ...f, repoPath: e.target.value }))}
            required
          />
          {repos.length > 0 && (
            <datalist id="aq-repo-suggestions">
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
              <p className="text-xs text-zinc-400 mt-1">GitHub URL will be cloned automatically.</p>
            );
          })()}
        </div>
        <div>
          <label className="block text-xs font-medium text-zinc-500 mb-2">Agents</label>
          <div className="flex flex-wrap gap-2">
            {AGENT_OPTIONS.map(({ value, label, color }) => (
              <button
                key={value}
                type="button"
                onClick={() => toggleAgent(value)}
                className={cn(
                  "text-xs px-3 py-1.5 rounded-full border transition-colors font-medium",
                  form.agents.includes(value)
                    ? cn("border-transparent", color)
                    : "border-zinc-200 text-zinc-500 hover:border-zinc-400"
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        {error && <p className="text-xs text-red-600">{error}</p>}
      </div>
      <div className="px-5 py-4 border-t border-zinc-100 flex gap-2">
        <button
          type="submit"
          disabled={submitting || !form.title.trim() || form.agents.length === 0}
          className="flex-1 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white px-4 py-2 rounded-lg text-sm font-medium transition-colors"
        >
          {submitting ? "Queuing…" : "Queue task"}
        </button>
        <button type="button" onClick={onClose} className="px-4 py-2 rounded-lg text-sm text-zinc-500 hover:bg-zinc-100 transition-colors">
          Cancel
        </button>
      </div>
    </form>
  );
}

// ── PR creation panel ─────────────────────────────────────────────────────────

function PrPanel({ task }: { task: AgentTask }) {
  const implementRun = task.runs.find((r) => r.phase === "implement" && r.status === "SUCCEEDED");
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ title: task.title, body: "", baseBranch: "main" });
  const [selectedReviewers, setSelectedReviewers] = useState<string[]>([]);
  const [collaborators, setCollaborators] = useState<{ login: string; avatarUrl: string }[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [prUrl, setPrUrl] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (open && implementRun) {
      api.listTaskCollaborators(task.id).then(({ collaborators: c }) => setCollaborators(c)).catch(() => {});
    }
  }, [open, task.id, implementRun]);

  if (!implementRun) return null;

  const inp = "w-full border border-zinc-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-300 text-zinc-800";

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      const { prUrl: url } = await api.createAgentTaskPr(task.id, {
        title: form.title.trim(),
        body: form.body.trim() || undefined,
        baseBranch: form.baseBranch.trim(),
        reviewers: selectedReviewers,
      });
      setPrUrl(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create PR.");
    } finally {
      setSubmitting(false);
    }
  };

  const toggleReviewer = (login: string) =>
    setSelectedReviewers((prev) => prev.includes(login) ? prev.filter((r) => r !== login) : [...prev, login]);

  if (prUrl) {
    return (
      <div className="mx-5 my-3 border border-emerald-200 bg-emerald-50 rounded-xl p-4 flex items-center gap-3">
        <CheckCircle size={16} className="text-emerald-600 shrink-0" />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium text-emerald-800">PR created</p>
          <a href={prUrl} target="_blank" rel="noreferrer" className="text-xs text-emerald-700 hover:underline flex items-center gap-1 truncate">
            {prUrl.replace("https://github.com/", "github.com/")} <ExternalLink size={10} />
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-5 my-3 border border-zinc-200 rounded-xl overflow-hidden">
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-2 w-full px-4 py-3 text-sm font-medium text-zinc-700 hover:bg-zinc-50 transition-colors"
      >
        <GitPullRequest size={14} className="text-indigo-500" />
        Create Pull Request
        {open ? <ChevronUp size={14} className="ml-auto" /> : <ChevronDown size={14} className="ml-auto" />}
      </button>
      {open && (
        <form onSubmit={handleCreate} className="border-t border-zinc-100 px-4 py-4 space-y-3 bg-zinc-50">
          <div>
            <label className="block text-xs font-medium text-zinc-500 mb-1">PR title *</label>
            <input className={inp} value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} required />
          </div>
          <div>
            <label className="block text-xs font-medium text-zinc-500 mb-1">Description</label>
            <textarea className={cn(inp, "resize-none")} rows={3} placeholder="Optional PR description…"
              value={form.body} onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))} />
          </div>
          <div>
            <label className="block text-xs font-medium text-zinc-500 mb-1">Base branch *</label>
            <input className={inp} value={form.baseBranch} onChange={(e) => setForm((f) => ({ ...f, baseBranch: e.target.value }))} placeholder="main" required />
          </div>
          <div>
            <label className="block text-xs font-medium text-zinc-500 mb-1">
              Reviewers {selectedReviewers.length > 0 && <span className="text-indigo-500">({selectedReviewers.length} selected)</span>}
            </label>
            {collaborators.length === 0 ? (
              <p className="text-xs text-zinc-400 italic">Loading collaborators…</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {collaborators.map((c) => (
                  <button
                    key={c.login}
                    type="button"
                    onClick={() => toggleReviewer(c.login)}
                    className={cn(
                      "flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full border transition-colors",
                      selectedReviewers.includes(c.login)
                        ? "bg-indigo-600 text-white border-indigo-600"
                        : "border-zinc-200 text-zinc-600 hover:border-zinc-400 bg-white"
                    )}
                  >
                    <img src={c.avatarUrl} alt={c.login} className="w-4 h-4 rounded-full" />
                    {c.login}
                  </button>
                ))}
              </div>
            )}
          </div>
          {error && <p className="text-xs text-red-600">{error}</p>}
          <button type="submit" disabled={submitting || !form.title.trim() || !form.baseBranch.trim()}
            className="flex items-center gap-1.5 text-xs px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white rounded-lg font-medium transition-colors">
            <GitPullRequest size={12} /> {submitting ? "Creating…" : "Create PR"}
          </button>
        </form>
      )}
    </div>
  );
}

// ── Detail panel ──────────────────────────────────────────────────────────────

function DetailPanel({ task, onClose, onRefresh, onTaskUpdated }: { task: AgentTask; onClose: () => void; onRefresh: () => void; onTaskUpdated: (t: AgentTask) => void }) {
  const [polling, setPolling] = useState(false);
  const [approving, setApproving] = useState(false);
  const [resuming, setResuming] = useState<string | null>(null); // runId being resumed

  useEffect(() => {
    if (task.status !== "RUNNING" && task.status !== "PENDING") return;
    setPolling(true);
    const id = setInterval(() => { onRefresh(); }, 3000);
    return () => { clearInterval(id); setPolling(false); };
  }, [task.status, onRefresh]);

  const handleApprove = async (comment: string) => {
    setApproving(true);
    try {
      const { task: updated } = await api.approveAgentTask(task.id, comment || undefined);
      onTaskUpdated(updated);
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed to approve");
    } finally {
      setApproving(false);
    }
  };

  const handleResume = async (runId: string) => {
    setResuming(runId);
    try {
      const { task: updated } = await api.resumeAgentRun(task.id, runId);
      onTaskUpdated(updated);
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed to resume run");
    } finally {
      setResuming(null);
    }
  };

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-start gap-3 px-5 py-4 border-b border-zinc-100 bg-white">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1 flex-wrap">
            <span className="text-xs font-mono font-semibold text-zinc-500 flex items-center gap-0.5">
              <Hash size={11} />{task.number != null ? task.number : task.id.slice(0, 8)}
            </span>
            <StatusBadge status={task.status} />
            {task.ticketId && (
              <Link to="/tickets" className="inline-flex items-center gap-1 text-xs text-indigo-500 hover:text-indigo-700 font-medium">
                <Ticket size={10} /> Ticket
              </Link>
            )}
            {task.parentTaskId && (
              <span className="text-xs text-zinc-400 italic">sub-task</span>
            )}
            {polling && <RefreshCw size={12} className="text-zinc-400 animate-spin" />}
          </div>
          <h2 className="font-semibold text-zinc-900 text-base leading-snug">{task.title}</h2>
          {task.repoPath && <p className="text-xs text-zinc-400 mt-0.5 font-mono">{task.repoPath}</p>}
          <p className="text-xs text-zinc-400">{timeAgo(task.createdAt)}</p>
        </div>
        <button onClick={onClose} className="shrink-0 text-zinc-400 hover:text-zinc-600 mt-0.5"><X size={16} /></button>
      </div>

      <div className="flex-1 overflow-y-auto">
        {task.description && (
          <div className="px-5 py-4 border-b border-zinc-100">
            <p className="text-xs font-medium text-zinc-400 uppercase tracking-wide mb-2">Instructions</p>
            <p className="text-sm text-zinc-700 whitespace-pre-wrap leading-relaxed">{task.description}</p>
          </div>
        )}

        {task.subTasks && task.subTasks.length > 0 && (
          <div className="px-5 py-4 border-b border-zinc-100">
            <p className="text-xs font-medium text-zinc-400 uppercase tracking-wide mb-2 flex items-center gap-1.5">
              <Layers size={11} /> Sub-tasks ({task.subTasks.length})
            </p>
            <div className="space-y-1.5">
              {task.subTasks.map((sub) => (
                <div key={sub.id} className="flex items-center gap-2 text-sm">
                  <span className={cn("w-2 h-2 rounded-full shrink-0",
                    sub.status === "DONE" ? "bg-emerald-500" :
                    sub.status === "RUNNING" ? "bg-blue-500 animate-pulse" :
                    sub.status === "FAILED" ? "bg-red-500" : "bg-zinc-300"
                  )} />
                  <span className="font-mono text-xs text-zinc-400">{taskLabel(sub)}</span>
                  <span className="text-xs text-zinc-600 truncate flex-1">{sub.repoPath ? sub.repoPath.split("/").pop() : sub.title}</span>
                  <StatusBadge status={sub.status} />
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="px-5 py-4 space-y-3">
          <p className="text-xs font-medium text-zinc-400 uppercase tracking-wide">
            Runs ({task.runs.length})
          </p>
          {task.runs.length === 0 ? (
            <p className="text-sm text-zinc-400">No runs yet — task is queued.</p>
          ) : (
            [...task.runs].reverse().map((run) => (
            <RunCard
              key={run.id}
              run={run}
              onApprove={!approving ? handleApprove : undefined}
              onResume={resuming === null && run.status === "FAILED" && run.sessionId ? () => handleResume(run.id) : undefined}
            />
          ))
          )}
        </div>

        <PrPanel task={task} />
      </div>
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

type Panel = { type: "none" } | { type: "create" } | { type: "detail"; taskId: string };

export default function AgentQueuePage() {
  const [tasks, setTasks] = useState<AgentTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [panel, setPanel] = useState<Panel>({ type: "none" });

  const load = useCallback(async () => {
    try {
      const { tasks: t } = await api.listAgentTasks();
      setTasks(t);
    } catch {} finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const refreshSelected = useCallback(async () => {
    if (panel.type !== "detail") return;
    try {
      const { task } = await api.getAgentTask(panel.taskId);
      setTasks((prev) => prev.map((t) => t.id === task.id ? task : t));
    } catch {}
  }, [panel]);

  const handleCreated = (t: AgentTask) => {
    setTasks((prev) => [t, ...prev]);
    setPanel({ type: "detail", taskId: t.id });
  };

  const handleTaskUpdated = useCallback((t: AgentTask) => {
    setTasks((prev) => prev.map((x) => x.id === t.id ? t : x));
  }, []);

  const selectedId = panel.type === "detail" ? panel.taskId : null;
  const selectedTask = tasks.find((t) => t.id === selectedId);
  const panelOpen = panel.type !== "none";

  // Filter out sub-tasks from top-level list when their parent is also shown
  const parentIds = new Set(tasks.map((t) => t.id));
  const topLevelTasks = tasks.filter((t) => !t.parentTaskId || !parentIds.has(t.parentTaskId));

  const runningCount = tasks.filter((t) => t.status === "RUNNING").length;
  const pendingCount = tasks.filter((t) => t.status === "PENDING").length;

  return (
    <div className="flex h-full overflow-hidden">
      {/* Task list */}
      <div className={cn("flex flex-col border-r border-zinc-200 bg-white shrink-0 overflow-hidden", panelOpen ? "w-80" : "flex-1")}>
        <div className="px-4 py-3 border-b border-zinc-100 flex items-center justify-between gap-2 shrink-0">
          <div>
            <h1 className="font-semibold text-zinc-900 text-sm">Agent Queue</h1>
            {!loading && (
              <p className="text-xs text-zinc-400">
                {runningCount > 0 ? `${runningCount} running · ` : ""}{pendingCount > 0 ? `${pendingCount} pending · ` : ""}{tasks.length} total
              </p>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              onClick={load}
              className="p-1.5 text-zinc-400 hover:text-zinc-600 hover:bg-zinc-100 rounded-lg transition-colors"
              title="Refresh"
            >
              <RefreshCw size={14} />
            </button>
            <button
              onClick={() => setPanel({ type: "create" })}
              className="flex items-center gap-1 bg-indigo-600 hover:bg-indigo-700 text-white px-3 py-1.5 rounded-lg text-xs font-medium transition-colors"
            >
              <Plus size={12} /> New
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          {loading ? (
            <div className="p-6 text-center text-sm text-zinc-400">Loading…</div>
          ) : tasks.length === 0 ? (
            <div className="p-8 text-center">
              <Bot size={32} className="text-zinc-300 mx-auto mb-3" />
              <p className="text-sm text-zinc-500 font-medium">No tasks yet</p>
              <p className="text-xs text-zinc-400 mt-1">Queue a task and an agent will work on it</p>
              <button
                onClick={() => setPanel({ type: "create" })}
                className="mt-4 text-xs px-3 py-1.5 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors"
              >
                Create first task
              </button>
            </div>
          ) : (
            topLevelTasks.map((t) => (
              <TaskCard
                key={t.id}
                task={t}
                selected={t.id === selectedId}
                onClick={() => setPanel({ type: "detail", taskId: t.id })}
              />
            ))
          )}
        </div>
      </div>

      {/* Right panel */}
      {panelOpen && (
        <div className="flex-1 overflow-hidden bg-white">
          {panel.type === "create" && (
            <CreatePanel onCreated={handleCreated} onClose={() => setPanel({ type: "none" })} />
          )}
          {panel.type === "detail" && selectedTask && (
            <DetailPanel
              key={selectedTask.id}
              task={selectedTask}
              onClose={() => setPanel({ type: "none" })}
              onRefresh={refreshSelected}
              onTaskUpdated={handleTaskUpdated}
            />
          )}
        </div>
      )}
    </div>
  );
}
