import { useState, useEffect, useCallback, useRef } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, type AgentTask, type AgentRun, type AgentName } from "../api";
import { cn } from "../lib/utils";
import { X, ChevronDown, ChevronUp, Terminal, FileCode, RefreshCw, Bot, Ticket, GitPullRequest, ExternalLink, Hash, Layers, RotateCcw, Send, StopCircle, CheckCircle } from "lucide-react";

const AGENT_OPTIONS: { value: AgentName; label: string; color: string }[] = [
  { value: "claude-code", label: "Claude Code", color: "bg-orange-100 text-orange-700" },
  { value: "gemini-cli",  label: "Gemini CLI",  color: "bg-blue-100 text-blue-700"   },
  { value: "codex",       label: "Codex",       color: "bg-emerald-100 text-emerald-700" },
];

const STATUS_STYLES: Record<string, string> = {
  QUEUED:           "bg-zinc-100 text-zinc-500",
  PENDING:          "bg-zinc-100 text-zinc-600",
  RUNNING:          "bg-blue-100 text-blue-700",
  PENDING_APPROVAL: "bg-amber-100 text-amber-700",
  DONE:             "bg-emerald-100 text-emerald-700",
  SUCCEEDED:        "bg-emerald-100 text-emerald-700",
  FAILED:           "bg-red-100 text-red-700",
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

// ── NDJSON parsing ────────────────────────────────────────────────────────────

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
            steps.push({ kind: "tool_call", toolName: block.name, primary: toolPrimary(block.name, input), secondary: toolSecondary(block.name, input), toolUseId: block.id });
          }
        }
      } else if (ev.type === "user" && ev.message?.content) {
        for (const block of ev.message.content) {
          if (block.type === "tool_result" && block.tool_use_id) {
            const raw = block.content;
            const output = typeof raw === "string" ? raw : Array.isArray(raw) ? raw.map((c) => c.text ?? "").join("") : "";
            if (output.trim()) steps.push({ kind: "tool_result", output, toolUseId: block.tool_use_id });
          }
        }
      }
    } catch { /* skip */ }
  }

  return { result, steps, raw: stdout };
}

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
    return (
      <div className="font-mono text-xs space-y-0.5">
        <div className="flex items-start gap-2">
          <span className={cn("shrink-0 font-bold w-10 text-right", s.cls)}>{s.label}</span>
          <span className={cn("break-all", step.toolName === "Bash" ? "text-zinc-100" : "text-zinc-300")}>{step.primary}</span>
        </div>
        {step.secondary && <div className="text-zinc-500 pl-12">{step.secondary}</div>}
      </div>
    );
  }
  if (step.kind === "tool_result") {
    const lines = step.output.trimEnd().split("\n");
    const preview = lines.slice(0, 6).join("\n");
    const extra = lines.length - 6;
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
  const display = steps.filter((s) => s.kind !== "result");
  if (display.length === 0 && !isRunning) return null;
  return (
    <div ref={scrollRef} className="bg-zinc-900 rounded-lg p-3 overflow-y-auto max-h-72 space-y-1.5">
      {display.length === 0
        ? <span className="font-mono text-xs text-zinc-500 italic">Starting<span className="animate-pulse">…</span></span>
        : display.map((step, i) => <StepRow key={i} step={step} />)}
      {isRunning && display.length > 0 && <span className="font-mono text-xs text-blue-400 animate-pulse">▊</span>}
    </div>
  );
}

// ── Changed files ─────────────────────────────────────────────────────────────

function ChangedFiles({ files }: { files: AgentRun["changedFiles"] }) {
  const [open, setOpen] = useState(false);
  if (files.length === 0) return null;
  return (
    <div className="border border-zinc-200 rounded-lg overflow-hidden text-xs">
      <button onClick={() => setOpen((o) => !o)} className="flex items-center gap-2 w-full px-3 py-2 text-zinc-500 hover:bg-zinc-50 transition-colors">
        <FileCode size={12} />
        {files.length} changed {files.length === 1 ? "file" : "files"}
        {open ? <ChevronUp size={11} className="ml-auto" /> : <ChevronDown size={11} className="ml-auto" />}
      </button>
      {open && (
        <div className="border-t border-zinc-100 px-3 py-2 space-y-1">
          {files.map((f, i) => (
            <div key={i} className="flex items-center gap-2">
              <span className={cn("px-1.5 py-0.5 rounded font-mono",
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
  );
}

// ── PR pill ───────────────────────────────────────────────────────────────────

function PrPill({ url }: { url: string }) {
  return (
    <a href={url} target="_blank" rel="noreferrer"
      className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-full transition-colors font-medium">
      <GitPullRequest size={12} /> {url.replace("https://github.com/", "github.com/")} <ExternalLink size={10} />
    </a>
  );
}

// ── PR creation panel ─────────────────────────────────────────────────────────

function PrPanel({ task }: { task: AgentTask }) {
  const implementRun = [...task.runs].reverse().find((r) => r.phase === "implement" && (r.status === "SUCCEEDED" || r.branchName));
  const existingPrUrl = implementRun?.prUrl;
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(() => {
    const { result } = parseClaudeOutput(implementRun?.stdout ?? "");
    const closes = task.githubIssueNumber ? `\n\nCloses #${task.githubIssueNumber}` : "";
    return { title: task.title, body: (result ?? "") + closes, baseBranch: "develop" };
  });
  const [selectedReviewers, setSelectedReviewers] = useState<string[]>([]);
  const [collaborators, setCollaborators] = useState<{ login: string; avatarUrl: string }[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [prUrl, setPrUrl] = useState<string | null>(existingPrUrl ?? null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (open && implementRun) {
      api.listTaskCollaborators(task.id).then(({ collaborators: c }) => setCollaborators(c)).catch(() => {});
    }
  }, [open, task.id, implementRun]);

  if (!implementRun) return null;
  if (prUrl) return <PrPill url={prUrl} />;

  const inp = "w-full border border-zinc-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-300";

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true); setError("");
    try {
      const { prUrl: url } = await api.createAgentTaskPr(task.id, { title: form.title.trim(), body: form.body.trim() || undefined, baseBranch: form.baseBranch.trim(), reviewers: selectedReviewers });
      setPrUrl(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create PR.");
    } finally { setSubmitting(false); }
  };

  return (
    <div className="border border-zinc-200 rounded-lg overflow-hidden text-xs">
      <button onClick={() => setOpen((o) => !o)} className="flex items-center gap-2 w-full px-3 py-2 text-zinc-600 hover:bg-zinc-50 transition-colors font-medium">
        <GitPullRequest size={12} className="text-indigo-500" /> Create Pull Request
        {open ? <ChevronUp size={11} className="ml-auto" /> : <ChevronDown size={11} className="ml-auto" />}
      </button>
      {open && (
        <form onSubmit={handleCreate} className="border-t border-zinc-100 px-3 py-3 space-y-2 bg-zinc-50">
          <input className={inp} value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} placeholder="PR title" required />
          <textarea className={cn(inp, "resize-y")} rows={5} placeholder="Description (optional)…" value={form.body} onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))} />
          <input className={inp} value={form.baseBranch} onChange={(e) => setForm((f) => ({ ...f, baseBranch: e.target.value }))} placeholder="Base branch" required />
          {collaborators.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {collaborators.map((c) => (
                <button key={c.login} type="button" onClick={() => setSelectedReviewers((p) => p.includes(c.login) ? p.filter((r) => r !== c.login) : [...p, c.login])}
                  className={cn("flex items-center gap-1 px-2 py-0.5 rounded-full border transition-colors", selectedReviewers.includes(c.login) ? "bg-indigo-600 text-white border-indigo-600" : "border-zinc-200 text-zinc-600 hover:border-zinc-400 bg-white")}>
                  <img src={c.avatarUrl} alt={c.login} className="w-3.5 h-3.5 rounded-full" />{c.login}
                </button>
              ))}
            </div>
          )}
          {error && <p className="text-red-600">{error}</p>}
          <button type="submit" disabled={submitting || !form.title.trim()} className="flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white rounded-lg font-medium transition-colors">
            <GitPullRequest size={11} /> {submitting ? "Creating…" : "Create PR"}
          </button>
        </form>
      )}
    </div>
  );
}

// ── Conversation turn (agent response) ────────────────────────────────────────

function AgentTurn({ run, onResume }: { run: AgentRun; task: AgentTask; onResume?: () => void }) {
  const isRunning = run.status === "RUNNING" || run.status === "PENDING";
  const isPlan = run.phase === "plan";
  const isReview = run.phase === "review";
  const phaseLabel = isPlan ? "Analysis" : isReview ? "Code Review" : "Implement";
  const phaseCls = isPlan ? "bg-amber-50 text-amber-700" : isReview ? "bg-purple-50 text-purple-600" : "bg-emerald-50 text-emerald-700";
  const avatarCls = isPlan ? "bg-amber-100" : isReview ? "bg-purple-100" : "bg-indigo-100";
  const iconCls = isPlan ? "text-amber-600" : isReview ? "text-purple-600" : "text-indigo-600";
  const { result, steps } = parseClaudeOutput(run.stdout);
  const [traceOpen, setTraceOpen] = useState(isRunning);
  const scrollRef = useRef<HTMLDivElement>(null);
  const durationSec = run.durationMs != null ? (run.durationMs / 1000).toFixed(1) : null;

  useEffect(() => {
    if (isRunning) setTraceOpen(true);
  }, [isRunning]);

  useEffect(() => {
    if (isRunning && traceOpen && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [run.stdout, isRunning, traceOpen]);

  return (
    <div className="flex gap-3">
      <div className={cn("w-7 h-7 rounded-full flex items-center justify-center shrink-0 mt-0.5", avatarCls)}>
        <Bot size={14} className={iconCls} />
      </div>
      <div className="flex-1 min-w-0 space-y-2">
        <div className="flex items-center gap-2 flex-wrap">
          <AgentBadge agent={run.agent as AgentName} />
          <span className={cn("text-xs px-2 py-0.5 rounded-full font-medium", phaseCls)}>{phaseLabel}</span>
          <StatusBadge status={run.status} />
          {isRunning && <RefreshCw size={11} className="text-blue-400 animate-spin" />}
          {durationSec && <span className="text-xs text-zinc-400">{durationSec}s</span>}
          <span className="text-xs text-zinc-400 ml-auto">{timeAgo(run.createdAt)}</span>
        </div>
        {run.error && (
          <div className="flex items-center gap-2">
            <span className="text-xs text-red-600 flex-1">{run.error}</span>
            {run.status === "FAILED" && run.sessionId && onResume && (
              <button onClick={onResume} className="flex items-center gap-1 text-xs px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 rounded-lg font-medium transition-colors shrink-0">
                <RotateCcw size={11} /> Resume
              </button>
            )}
          </div>
        )}
        {result && (
          <div className="bg-white border border-zinc-200 rounded-xl px-4 py-3 text-sm text-zinc-800 leading-relaxed whitespace-pre-wrap">
            {result}
          </div>
        )}
        {(steps.filter(s => s.kind !== "result").length > 0 || isRunning) && (
          <div>
            {!isRunning && (
              <button onClick={() => setTraceOpen((o) => !o)} className="flex items-center gap-1.5 text-xs text-zinc-400 hover:text-zinc-600 mb-1.5">
                <Terminal size={11} /> {traceOpen ? "Hide" : "Show"} steps
                {traceOpen ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
              </button>
            )}
            {(traceOpen || isRunning) && (
              <StepsView steps={steps} isRunning={isRunning} scrollRef={isRunning ? scrollRef : undefined} />
            )}
          </div>
        )}
        {run.changedFiles.length > 0 && <ChangedFiles files={run.changedFiles} />}
        {run.prUrl && <PrPill url={run.prUrl} />}
      </div>
    </div>
  );
}

// ── User message bubble ───────────────────────────────────────────────────────

function UserTurn({ text, isFirst }: { text: string; isFirst?: boolean }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] bg-indigo-600 text-white rounded-2xl rounded-tr-sm px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap">
        {text}
        {isFirst && <span className="block text-xs text-indigo-200 mt-1 opacity-75">Initial prompt</span>}
      </div>
    </div>
  );
}

// ── Task number helper ────────────────────────────────────────────────────────

function taskLabel(task: AgentTask): string {
  return task.number != null ? `#${task.number}` : `#${task.id.slice(0, 8)}`;
}

// ── Task card ─────────────────────────────────────────────────────────────────

function TaskCard({ task, selected, onClick, onSubTaskClick }: { task: AgentTask; selected: boolean; onClick: () => void; onSubTaskClick: (sub: AgentTask) => void }) {
  const latestRun = task.runs[task.runs.length - 1];
  const isRunning = task.status === "RUNNING";
  const hasSubTasks = task.subTasks && task.subTasks.length > 0;

  return (
    <button onClick={onClick} className={cn("w-full text-left px-4 py-3 border-b border-zinc-100 hover:bg-zinc-50 transition-colors", selected && "bg-indigo-50 border-l-2 border-l-indigo-500")}>
      <div className="flex items-start gap-2 mb-1.5">
        <Bot size={14} className={cn("shrink-0 mt-0.5", isRunning ? "text-blue-500 animate-pulse" : task.status === "QUEUED" ? "text-zinc-400 animate-pulse" : task.status === "PENDING_APPROVAL" ? "text-amber-500" : "text-zinc-400")} />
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
      {hasSubTasks && (
        <div className="pl-5 mt-1.5 space-y-0.5">
          {task.subTasks!.map((sub) => (
            <button key={sub.id} onClick={(e) => { e.stopPropagation(); onSubTaskClick(sub); }}
              className="flex items-center gap-1.5 text-xs text-zinc-500 w-full text-left hover:text-indigo-600 transition-colors">
              <span className={cn("w-1.5 h-1.5 rounded-full shrink-0", sub.status === "DONE" ? "bg-emerald-500" : sub.status === "RUNNING" ? "bg-blue-500 animate-pulse" : sub.status === "FAILED" ? "bg-red-500" : "bg-zinc-300")} />
              <span className="font-mono text-zinc-400">{taskLabel(sub)}</span>
              <span className="truncate">{sub.repoPath ? sub.repoPath.split("/").pop() : sub.title}</span>
            </button>
          ))}
        </div>
      )}
      <div className="flex items-center gap-2 pl-5 mt-1">
        {latestRun && <AgentBadge agent={latestRun.agent as AgentName} />}
        <span className="text-xs text-zinc-400 ml-auto">{timeAgo(task.createdAt)}</span>
      </div>
    </button>
  );
}

// ── Inline composer (replaces the old Create panel) ──────────────────────────

function Composer({
  onCreated,
  defaultRepoPath,
  defaultTicketId,
}: {
  onCreated: (t: AgentTask) => void;
  defaultRepoPath?: string;
  defaultTicketId?: string;
}) {
  const [repos, setRepos] = useState<{ name: string; path: string; remoteUrl: string | null }[]>([]);
  const [repoPath, setRepoPath] = useState(defaultRepoPath ?? "");
  const [agents, setAgents] = useState<AgentName[]>(["claude-code"]);
  const [prompt, setPrompt] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    api.listAgentRepos().then(({ repos: r }) => {
      setRepos(r);
      // Only auto-select if no default was provided
      if (!defaultRepoPath && r.length > 0) setRepoPath(r[0].path);
    }).catch(() => {});
  }, [defaultRepoPath]);

  const toggleAgent = (agent: AgentName) =>
    setAgents((prev) => prev.includes(agent) ? prev.filter((a) => a !== agent) : [...prev, agent]);

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = prompt.trim();
    if (!text || agents.length === 0 || submitting) return;
    // First line becomes the title (capped at 120 chars)
    const title = text.split("\n")[0].slice(0, 120);
    setSubmitting(true);
    setError("");
    try {
      const { task } = await api.createAgentTask({
        title,
        description: text,
        repoPath: repoPath.trim() || undefined,
        agents,
        phase: "implement",
        ...(defaultTicketId ? { ticketId: defaultTicketId } : {}),
      });
      setPrompt("");
      onCreated(task);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start task.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  return (
    <form onSubmit={handleSubmit} className="border-t border-zinc-200 bg-white px-3 py-3 space-y-2 shrink-0">
      {/* Repo + agent selectors on one row */}
      <div className="flex items-center gap-2">
        <select
          value={repoPath}
          onChange={(e) => setRepoPath(e.target.value)}
          className="flex-1 min-w-0 text-xs border border-zinc-200 rounded-lg px-2 py-1.5 bg-white text-zinc-700 focus:outline-none focus:ring-2 focus:ring-indigo-300 truncate"
        >
          {repos.length === 0 && <option value="">No repos found</option>}
          {repos.map((r) => (
            <option key={r.path} value={r.path}>{r.name}</option>
          ))}
          {/* Allow typing a custom path that isn't in the list */}
          {repoPath && !repos.find((r) => r.path === repoPath) && (
            <option value={repoPath}>{repoPath}</option>
          )}
        </select>
        <div className="flex gap-1 shrink-0">
          {AGENT_OPTIONS.map(({ value, label, color }) => (
            <button
              key={value}
              type="button"
              title={label}
              onClick={() => toggleAgent(value)}
              className={cn(
                "text-xs px-2 py-1 rounded-lg border font-medium transition-colors",
                agents.includes(value) ? cn("border-transparent", color) : "border-zinc-200 text-zinc-400 hover:border-zinc-300"
              )}
            >
              {label.split(" ")[0]}
            </button>
          ))}
        </div>
      </div>

      {/* Prompt textarea */}
      <div className="flex gap-2 items-end">
        <textarea
          ref={textareaRef}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={handleKeyDown}
          rows={2}
          placeholder="Describe what the agent should do… (Enter to run)"
          className="flex-1 border border-zinc-200 rounded-xl px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-indigo-300 bg-white min-h-[52px] max-h-40"
        />
        <button
          type="submit"
          disabled={!prompt.trim() || agents.length === 0 || submitting}
          className="flex items-center gap-1 px-3 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white rounded-xl text-sm font-medium transition-colors shrink-0"
        >
          {submitting ? <RefreshCw size={14} className="animate-spin" /> : <Send size={14} />}
        </button>
      </div>

      {error && <p className="text-xs text-red-600">{error}</p>}
    </form>
  );
}

// ── Detail panel (conversation view) ─────────────────────────────────────────

function DetailPanel({ task, onClose, onRefresh, onTaskUpdated, onSelectTask }: { task: AgentTask; onClose: () => void; onRefresh: () => void; onTaskUpdated: (t: AgentTask) => void; onSelectTask: (sub: AgentTask) => void }) {
  const [polling, setPolling] = useState(false);
  const [replyText, setReplyText] = useState("");
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [approving, setApproving] = useState(false);
  const [resuming, setResuming] = useState<string | null>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const isActive = task.status === "RUNNING" || task.status === "PENDING";
  const isQueued = task.status === "QUEUED";
  const isPendingApproval = task.status === "PENDING_APPROVAL";
  const isDone = !isActive && !isQueued && !isPendingApproval;
  const hasSession = task.runs.some((r) => r.sessionId);
  const hasBranch = task.runs.some((r) => r.branchName) ||
    (task.subTasks ?? []).some((sub) => sub.runs.some((r) => r.branchName));
  const implementSucceeded = task.runs.some((r) => r.phase === "implement" && (r.status === "SUCCEEDED" || r.branchName));

  useEffect(() => {
    if (!isActive && !isQueued) return;
    setPolling(true);
    const id = setInterval(() => { onRefresh(); }, isQueued ? 10000 : 3000);
    return () => { clearInterval(id); setPolling(false); };
  }, [isActive, isQueued, onRefresh]);

  useEffect(() => {
    if (threadRef.current) {
      threadRef.current.scrollTop = threadRef.current.scrollHeight;
    }
  }, [task.runs.length, isActive]);

  const handleResume = async (runId: string) => {
    setResuming(runId);
    try {
      const { task: updated } = await api.resumeAgentRun(task.id, runId);
      onTaskUpdated(updated);
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed to resume run");
    } finally { setResuming(null); }
  };

  const handleSend = async () => {
    const msg = replyText.trim();
    if (!msg || sending) return;
    setSending(true);
    setReplyText("");
    try {
      const { task: updated } = await api.sendAgentMessage(task.id, msg);
      onTaskUpdated(updated);
    } catch (err) {
      setReplyText(msg);
      alert(err instanceof Error ? err.message : "Failed to send message");
    } finally { setSending(false); }
  };

  const handleStop = async () => {
    if (stopping) return;
    setStopping(true);
    try {
      await api.stopAgentTask(task.id);
      onRefresh();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed to stop agent");
    } finally { setStopping(false); }
  };

  const handleApprove = async () => {
    if (approving) return;
    setApproving(true);
    try {
      const { task: updated } = await api.approveAgentTask(task.id);
      onTaskUpdated(updated);
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed to approve task");
    } finally { setApproving(false); }
  };

  const handleComplete = async () => {
    if (completing) return;
    setCompleting(true);
    try {
      const updated = await api.markTaskComplete(task.id);
      onTaskUpdated(updated);
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed to mark complete");
    } finally { setCompleting(false); }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const turns: Array<{ type: "user"; text: string; isFirst?: boolean } | { type: "agent"; run: AgentRun }> = [];
  if (task.description) turns.push({ type: "user", text: task.description, isFirst: true });
  for (const run of task.runs) {
    if (run.userMessage) turns.push({ type: "user", text: run.userMessage });
    turns.push({ type: "agent", run });
  }

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-start gap-3 px-5 py-4 border-b border-zinc-100 bg-white shrink-0">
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
            {polling && <RefreshCw size={12} className="text-zinc-400 animate-spin" />}
          </div>
          <h2 className="font-semibold text-zinc-900 text-base leading-snug">{task.title}</h2>
          {task.repoPath && <p className="text-xs text-zinc-400 mt-0.5 font-mono">{task.repoPath}</p>}
        </div>
        <button onClick={onClose} className="shrink-0 text-zinc-400 hover:text-zinc-600 mt-0.5"><X size={16} /></button>
      </div>

      {/* Sub-tasks */}
      {task.subTasks && task.subTasks.length > 0 && (
        <div className="px-5 py-3 border-b border-zinc-100 shrink-0">
          <p className="text-xs font-medium text-zinc-400 uppercase tracking-wide mb-2 flex items-center gap-1.5">
            <Layers size={11} /> Sub-tasks ({task.subTasks.length})
          </p>
          <div className="space-y-1">
            {task.subTasks.map((sub) => (
              <button key={sub.id} onClick={() => onSelectTask(sub)}
                className="flex items-center gap-2 text-xs w-full text-left hover:bg-indigo-50 rounded-lg px-1 py-0.5 transition-colors group">
                <span className={cn("w-2 h-2 rounded-full shrink-0", sub.status === "DONE" ? "bg-emerald-500" : sub.status === "RUNNING" ? "bg-blue-500 animate-pulse" : sub.status === "FAILED" ? "bg-red-500" : "bg-zinc-300")} />
                <span className="font-mono text-zinc-400">{taskLabel(sub)}</span>
                <span className="text-zinc-600 group-hover:text-indigo-700 truncate flex-1">{sub.repoPath ? sub.repoPath.split("/").pop() : sub.title}</span>
                <StatusBadge status={sub.status} />
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Conversation thread */}
      <div ref={threadRef} className="flex-1 overflow-y-auto px-5 py-4 space-y-5 bg-zinc-50">
        {turns.length === 0 ? (
          <div className="flex items-center justify-center h-full">
            <div className="text-center">
              <Bot size={28} className="text-zinc-300 mx-auto mb-2" />
              <p className="text-sm text-zinc-400">Starting up…</p>
            </div>
          </div>
        ) : (
          turns.map((turn, i) =>
            turn.type === "user" ? (
              <UserTurn key={i} text={turn.text} isFirst={turn.isFirst} />
            ) : (
              <AgentTurn
                key={turn.run.id}
                run={turn.run}
                task={task}
                onResume={resuming === null && turn.run.status === "FAILED" && turn.run.sessionId ? () => handleResume(turn.run.id) : undefined}
              />
            )
          )
        )}
      </div>

      {/* Action area */}
      <div className="shrink-0 border-t border-zinc-200 bg-white px-4 py-3 space-y-2">
        {/* Queued indicator */}
        {isQueued && (
          <div className="w-full flex items-center justify-center gap-2 px-3 py-2 bg-zinc-50 border border-zinc-200 text-zinc-500 rounded-xl text-sm">
            <RefreshCw size={14} className="text-zinc-400" /> Waiting in queue…
          </div>
        )}

        {/* Pending approval — agent proposed a plan, user must approve to implement */}
        {isPendingApproval && (
          <div className="space-y-2">
            <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
              The agent has analysed this ticket and produced a proposal. Review the plan above, then approve to start implementation.
            </p>
            <button onClick={handleApprove} disabled={approving}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white rounded-xl text-sm font-medium transition-colors">
              {approving ? <RefreshCw size={14} className="animate-spin" /> : <CheckCircle size={14} />}
              {approving ? "Starting implementation…" : "Approve — Start Implementation"}
            </button>
          </div>
        )}

        {/* Stop — only while running */}
        {isActive && (
          <button onClick={handleStop} disabled={stopping}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 bg-red-600 hover:bg-red-700 disabled:opacity-40 text-white rounded-xl text-sm font-medium transition-colors">
            {stopping ? <RefreshCw size={14} className="animate-spin" /> : <StopCircle size={14} />}
            {stopping ? "Stopping…" : "Stop Agent"}
          </button>
        )}

        {/* PR + Complete row — when done and branch exists */}
        {isDone && (
          <div className="flex gap-2">
            {(implementSucceeded || hasBranch) && (
              <div className="flex-1">
                <PrPanel task={task} />
                {(task.subTasks ?? [])
                  .filter((sub) => sub.runs.some((r) => r.phase === "implement" && (r.status === "SUCCEEDED" || r.branchName)))
                  .map((sub) => (
                    <div key={sub.id} className="mt-1 space-y-1">
                      <p className="text-xs text-zinc-400 truncate">{sub.repoPath?.split("/").pop() ?? sub.title}</p>
                      <PrPanel task={sub} />
                    </div>
                  ))}
              </div>
            )}
            <button onClick={handleComplete} disabled={completing}
              className="flex items-center gap-1.5 px-3 py-2 border border-zinc-200 hover:border-zinc-300 hover:bg-zinc-50 disabled:opacity-40 text-zinc-700 rounded-xl text-xs font-medium transition-colors shrink-0">
              {completing ? <RefreshCw size={13} className="animate-spin" /> : <CheckCircle size={13} />}
              Complete
            </button>
          </div>
        )}

        {/* Follow-up message input — always visible */}
        <div className="flex gap-2 items-end">
          <textarea
            ref={textareaRef}
            className="flex-1 border border-zinc-200 rounded-xl px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-indigo-300 bg-white min-h-[36px] max-h-28 disabled:bg-zinc-50 disabled:text-zinc-400"
            placeholder={
              isActive ? "Send a message — will interrupt the agent and resume with your input…"
              : hasSession ? "Follow-up instructions… (Enter to send)"
              : "No session yet — task is still starting"
            }
            disabled={!hasSession && !isActive}
            value={replyText}
            onChange={(e) => setReplyText(e.target.value)}
            onKeyDown={handleKeyDown}
            rows={1}
          />
          <button
            onClick={handleSend}
            disabled={!replyText.trim() || sending || (!hasSession && !isActive)}
            className="flex items-center gap-1 px-3 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white rounded-xl text-sm font-medium transition-colors shrink-0"
          >
            {sending ? <RefreshCw size={14} className="animate-spin" /> : <Send size={14} />}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function AgentQueuePage() {
  const [searchParams] = useSearchParams();
  const defaultRepoPath = searchParams.get("repoPath") ?? undefined;
  const defaultTicketId = searchParams.get("ticketId") ?? undefined;

  const [tasks, setTasks] = useState<AgentTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const { tasks: t } = await api.listAgentTasks();
      setTasks(t);
    } catch {} finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  const refreshSelected = useCallback(async () => {
    if (!selectedId) return;
    try {
      const { task } = await api.getAgentTask(selectedId);
      setTasks((prev) => prev.map((t) => t.id === task.id ? task : t));
    } catch {}
  }, [selectedId]);

  const handleCreated = (t: AgentTask) => {
    setTasks((prev) => [t, ...prev]);
    setSelectedId(t.id);
  };

  const handleTaskUpdated = useCallback((t: AgentTask) => {
    setTasks((prev) => prev.map((x) => x.id === t.id ? t : x));
  }, []);

  const selectedTask = tasks.find((t) => t.id === selectedId)
    ?? tasks.flatMap((t) => t.subTasks ?? []).find((sub) => sub.id === selectedId);

  const parentIds = new Set(tasks.map((t) => t.id));
  const topLevelTasks = tasks.filter((t) => !t.parentTaskId || !parentIds.has(t.parentTaskId));

  const runningCount = tasks.filter((t) => t.status === "RUNNING").length;
  const pendingCount = tasks.filter((t) => t.status === "PENDING").length;

  return (
    <div className="flex h-full overflow-hidden">
      {/* Left: task list + inline composer */}
      <div className={cn("flex flex-col border-r border-zinc-200 bg-white shrink-0 overflow-hidden", selectedTask ? "w-80" : "flex-1")}>
        {/* Header */}
        <div className="px-4 py-3 border-b border-zinc-100 flex items-center justify-between gap-2 shrink-0">
          <div>
            <h1 className="font-semibold text-zinc-900 text-sm">Agent Queue</h1>
            {!loading && (
              <p className="text-xs text-zinc-400">
                {runningCount > 0 ? `${runningCount} running · ` : ""}
                {pendingCount > 0 ? `${pendingCount} pending · ` : ""}
                {tasks.length} total
              </p>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button onClick={load} className="p-1.5 text-zinc-400 hover:text-zinc-600 hover:bg-zinc-100 rounded-lg transition-colors" title="Refresh">
              <RefreshCw size={14} />
            </button>
            {tasks.length > 0 && (
              <button
                onClick={async () => {
                  if (!confirm(`Delete all ${tasks.length} tasks? This cannot be undone.`)) return;
                  await api.clearAgentQueue();
                  setTasks([]);
                  setSelectedId(null);
                }}
                className="p-1.5 text-zinc-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                title="Clear all tasks"
              >
                <X size={14} />
              </button>
            )}
          </div>
        </div>

        {/* Task list */}
        <div className="flex-1 overflow-y-auto">
          {loading ? (
            <div className="p-6 text-center text-sm text-zinc-400">Loading…</div>
          ) : tasks.length === 0 ? (
            <div className="p-8 text-center">
              <Bot size={32} className="text-zinc-300 mx-auto mb-3" />
              <p className="text-sm text-zinc-500 font-medium">No tasks yet</p>
              <p className="text-xs text-zinc-400 mt-1">Write a prompt below to get started</p>
            </div>
          ) : (
            topLevelTasks.map((t) => (
              <TaskCard key={t.id} task={t} selected={t.id === selectedId} onClick={() => setSelectedId(t.id)} onSubTaskClick={(sub) => setSelectedId(sub.id)} />
            ))
          )}
        </div>

        {/* Inline composer — always at the bottom */}
        <Composer
          onCreated={handleCreated}
          defaultRepoPath={defaultRepoPath}
          defaultTicketId={defaultTicketId}
        />
      </div>

      {/* Right: detail panel */}
      {selectedTask && (
        <div className="flex-1 overflow-hidden bg-white">
          <DetailPanel
            key={selectedTask.id}
            task={selectedTask}
            onClose={() => setSelectedId(null)}
            onRefresh={refreshSelected}
            onTaskUpdated={handleTaskUpdated}
            onSelectTask={(sub) => setSelectedId(sub.id)}
          />
        </div>
      )}
    </div>
  );
}
