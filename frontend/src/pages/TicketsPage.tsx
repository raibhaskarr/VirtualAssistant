import { useState, useEffect, useCallback, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { api, type GitHubIssue, type AgentTask, type AgentName } from "../api";
import { cn } from "../lib/utils";
import {
  Bot, RefreshCw, Terminal, ChevronDown, ChevronRight, CheckCircle, GitPullRequest,
  ExternalLink, Layers, SearchCode, Send, Wrench, X, Tag, User,
  MessageSquare, GitBranch, AlertCircle, Search, Filter, Plus, Paperclip,
} from "lucide-react";

// ── Helpers ───────────────────────────────────────────────────────────────────

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function taskLabel(task: AgentTask): string {
  return task.number != null ? `#${task.number}` : `#${task.id.slice(0, 8)}`;
}

function extractAgentResult(stdout: string): string | null {
  for (const line of stdout.split("\n")) {
    try {
      const ev = JSON.parse(line) as { type?: string; result?: string };
      if (ev.type === "result" && ev.result) return ev.result;
    } catch { /* skip */ }
  }
  return null;
}

// ── Inline log parsing ────────────────────────────────────────────────────────

type Step =
  | { kind: "text"; text: string }
  | { kind: "tool_call"; toolName: string; primary: string }
  | { kind: "tool_result"; output: string; toolUseId: string }
  | { kind: "result"; text: string };

function parseSteps(stdout: string): Step[] {
  const steps: Step[] = [];
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    try {
      const ev = JSON.parse(line) as Record<string, unknown>;
      const type = ev.type as string | undefined;
      if (type === "result") {
        const text = typeof ev.result === "string" ? ev.result : typeof ev.subtype === "string" ? ev.subtype : "";
        if (text) steps.push({ kind: "result", text });
      } else if (type === "assistant") {
        const content = ev.message as { content?: unknown[] } | undefined;
        const blocks = content?.content ?? (ev.content as unknown[] | undefined) ?? [];
        for (const block of blocks as Record<string, unknown>[]) {
          if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
            steps.push({ kind: "text", text: block.text });
          } else if (block.type === "tool_use") {
            const toolName = typeof block.name === "string" ? block.name : "tool";
            const input = (block.input ?? {}) as Record<string, unknown>;
            const primary =
              typeof input.command === "string" ? input.command :
              typeof input.path === "string" ? input.path :
              typeof input.file_path === "string" ? input.file_path :
              typeof input.query === "string" ? input.query :
              typeof input.description === "string" ? input.description :
              Object.values(input).find((v) => typeof v === "string") as string ?? "";
            steps.push({ kind: "tool_call", toolName, primary });
          }
        }
      } else if (type === "tool") {
        const toolUseId = typeof ev.tool_use_id === "string" ? ev.tool_use_id : "";
        const output = typeof ev.content === "string" ? ev.content :
          Array.isArray(ev.content) ? (ev.content as Record<string, unknown>[]).map((c) => typeof c.text === "string" ? c.text : "").join("") :
          typeof ev.output === "string" ? ev.output : "";
        if (output || toolUseId) steps.push({ kind: "tool_result", output, toolUseId });
      }
    } catch { /* skip non-JSON lines */ }
  }
  return steps;
}

function StepIcon({ kind }: { kind: Step["kind"] }) {
  if (kind === "tool_call") return <Wrench size={10} className="text-indigo-400 shrink-0 mt-0.5" />;
  if (kind === "tool_result") return <Terminal size={10} className="text-zinc-400 shrink-0 mt-0.5" />;
  if (kind === "result") return <CheckCircle size={10} className="text-emerald-500 shrink-0 mt-0.5" />;
  return <MessageSquare size={10} className="text-zinc-400 shrink-0 mt-0.5" />;
}

function InlineLogView({ stdout }: { stdout: string }) {
  const steps = parseSteps(stdout);
  if (steps.length === 0) {
    return (
      <div className="px-3 pb-2">
        <div className="bg-zinc-950 rounded-lg px-3 py-2 text-xs text-zinc-500 font-mono">No parsed steps — raw output may still be processing.</div>
      </div>
    );
  }
  return (
    <div className="px-3 pb-2">
      <div className="bg-zinc-950 rounded-lg overflow-y-auto max-h-64 divide-y divide-zinc-800">
        {steps.map((step, i) => (
          <div key={i} className="flex items-start gap-2 px-3 py-1.5">
            <StepIcon kind={step.kind} />
            {step.kind === "tool_call" && (
              <div className="flex-1 min-w-0">
                <span className="text-indigo-300 font-mono text-xs font-medium">{step.toolName}</span>
                {step.primary && (
                  <span className="text-zinc-400 font-mono text-xs ml-1.5 truncate block">{step.primary.length > 120 ? step.primary.slice(0, 120) + "…" : step.primary}</span>
                )}
              </div>
            )}
            {step.kind === "tool_result" && (
              <span className="text-zinc-500 font-mono text-xs flex-1 truncate">{step.output.slice(0, 160)}{step.output.length > 160 ? "…" : ""}</span>
            )}
            {step.kind === "text" && (
              <span className="text-zinc-300 text-xs flex-1 leading-relaxed whitespace-pre-wrap">{step.text.length > 300 ? step.text.slice(0, 300) + "…" : step.text}</span>
            )}
            {step.kind === "result" && (
              <span className="text-emerald-400 text-xs flex-1 leading-relaxed whitespace-pre-wrap">{step.text.length > 300 ? step.text.slice(0, 300) + "…" : step.text}</span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

const STATUS_RUN_COLOR: Record<string, string> = {
  PENDING:   "bg-zinc-100 text-zinc-500",
  RUNNING:   "bg-blue-50 text-blue-600",
  DONE:      "bg-emerald-50 text-emerald-700",
  FAILED:    "bg-red-50 text-red-600",
  SUCCEEDED: "bg-emerald-50 text-emerald-700",
};

// ── Label chip ────────────────────────────────────────────────────────────────

function LabelChip({ label }: { label: { name: string; color: string } }) {
  const bg = `#${label.color}22`;
  const text = `#${label.color}`;
  return (
    <span style={{ background: bg, color: text, borderColor: `#${label.color}44` }}
      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-xs font-medium border">
      {label.name}
    </span>
  );
}

// ── PR panel ──────────────────────────────────────────────────────────────────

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
        <GitPullRequest size={11} /> Create Pull Request {open ? <X size={11} /> : <ChevronRight size={11} />}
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
          {collaborators.length > 0 && (
            <div>
              <label className="block text-xs text-zinc-500 mb-0.5">Reviewers</label>
              <div className="flex flex-wrap gap-1">
                {collaborators.map((c) => (
                  <button key={c.login} type="button" onClick={() => toggle(c.login)}
                    className={cn("flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border transition-colors",
                      selectedReviewers.includes(c.login) ? "bg-indigo-600 text-white border-indigo-600" : "border-zinc-200 text-zinc-600 hover:border-zinc-400 bg-white")}>
                    <img src={c.avatarUrl as string} alt={c.login} className="w-3.5 h-3.5 rounded-full" />
                    {c.login}
                  </button>
                ))}
              </div>
            </div>
          )}
          {error && <p className="text-xs text-red-600">{error}</p>}
          <button
            disabled={submitting}
            onClick={async () => {
              setSubmitting(true); setError("");
              try {
                const { prUrl: url } = await api.createAgentTaskPr(task.id, { title: task.title, body: body.trim() || undefined, baseBranch, reviewers: selectedReviewers });
                setPrUrl(url);
              } catch (err) {
                setError(err instanceof Error ? err.message : "Failed.");
              } finally { setSubmitting(false); }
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

// ── Agent section (per GitHub issue) ─────────────────────────────────────────

function GitHubAgentSection({ issue }: { issue: GitHubIssue }) {
  const navigate = useNavigate();
  const [tasks, setTasks] = useState<AgentTask[]>([]);
  const [ghRepos, setGhRepos] = useState<{ name: string; remoteUrl: string; localPath: string }[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [selectedRepos, setSelectedRepos] = useState<string[]>([]);
  const [repoSearch, setRepoSearch] = useState("");
  const [agents, setAgents] = useState<AgentName[]>(["claude-code"]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [replyTexts, setReplyTexts] = useState<Record<string, string>>({});
  const [reviewModes, setReviewModes] = useState<Record<string, boolean>>({});
  const [sendingMsg, setSendingMsg] = useState<Record<string, boolean>>({});
  const [implementingTask, setImplementingTask] = useState<Record<string, boolean>>({});
  const [creatingReview, setCreatingReview] = useState<Record<string, boolean>>({});
  const [showLogs, setShowLogs] = useState<Record<string, boolean>>({});
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const prevStatusRef = useRef<Record<string, string>>({});

  const loadTasks = useCallback(async () => {
    try {
      const { tasks: t } = await api.listAgentTasksByGitHubIssue(issue.htmlUrl);
      // Detect status transitions for notifications
      const prev = prevStatusRef.current;
      for (const task of t) {
        const prevStatus = prev[task.id];
        const wasActive = prevStatus === "RUNNING" || prevStatus === "PENDING";
        const isNowDone = task.status === "DONE" || task.status === "FAILED";
        if (prevStatus !== undefined && wasActive && isNowDone) {
          if (Notification.permission === "granted") {
            new Notification("Agent task complete", {
              body: `${task.title} — ${task.status}`,
              icon: "/favicon.ico",
            });
          }
        }
        prev[task.id] = task.status;
      }
      prevStatusRef.current = prev;
      setTasks(t);
    } catch {}
  }, [issue.htmlUrl]);

  useEffect(() => {
    loadTasks();
    api.listGitHubRepos().then(({ repos: r }) => setGhRepos(r)).catch(() => {});
    // Request notification permission once
    if (typeof Notification !== "undefined" && Notification.permission === "default") {
      Notification.requestPermission().catch(() => {});
    }
  }, [loadTasks]);

  // Poll while any task is active
  useEffect(() => {
    const hasActive = tasks.some((t) => t.status === "RUNNING" || t.status === "PENDING");
    if (hasActive && !pollRef.current) {
      pollRef.current = setInterval(loadTasks, 3000);
    } else if (!hasActive && pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
    return () => { if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; } };
  }, [tasks, loadTasks]);

  const toggleRepo = (url: string) =>
    setSelectedRepos((prev) => prev.includes(url) ? prev.filter((r) => r !== url) : [...prev, url]);

  const filteredRepos = ghRepos.filter((r) =>
    !repoSearch || r.name.toLowerCase().includes(repoSearch.toLowerCase())
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedRepos.length === 0) { setError("Select at least one repo."); return; }
    setSubmitting(true); setError("");
    try {
      const taskData = {
        title: `${issue.repoName}#${issue.number}: ${issue.title}`,
        description: issue.body ?? issue.title,
        agents,
        phase: "implement" as const,
        githubIssueNumber: issue.number,
        githubIssueUrl: issue.htmlUrl,
        githubRepo: issue.repo,
      };
      if (selectedRepos.length === 1) {
        await api.createAgentTask({ ...taskData, repoPath: selectedRepos[0] });
      } else {
        await api.createAgentTask({ ...taskData, repoPaths: selectedRepos });
      }
      setShowForm(false);
      setSelectedRepos([]);
      setRepoSearch("");
      await loadTasks();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed.");
    } finally { setSubmitting(false); }
  };

  const handleRequestReview = async (task: AgentTask) => {
    setCreatingReview((p) => ({ ...p, [task.id]: true }));
    try {
      await api.createAgentTask({
        title: `Code review: ${task.title}`,
        description: `Review the changes made by agent task #${task.number}.\n\nOriginal task: ${task.description}`,
        agents: ["claude-code"],
        phase: "review",
        repoPath: task.repoPath,
        githubIssueNumber: issue.number,
        githubIssueUrl: issue.htmlUrl,
        githubRepo: issue.repo,
      });
      await loadTasks();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed.");
    } finally { setCreatingReview((p) => ({ ...p, [task.id]: false })); }
  };

  return (
    <div className="mt-4 border border-zinc-200 rounded-xl overflow-hidden">
      <div className="flex items-center gap-2 px-4 py-2.5 bg-zinc-50 border-b border-zinc-200">
        <Bot size={13} className="text-indigo-500" />
        <span className="text-xs font-semibold text-zinc-700">Agent runs</span>
        <span className="text-xs text-zinc-400 ml-auto">{tasks.length} task{tasks.length !== 1 ? "s" : ""}</span>
        {!showForm && (
          <button onClick={() => setShowForm(true)} className="flex items-center gap-1 text-xs font-medium px-2 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg transition-colors">
            <Bot size={10} /> Run agent
          </button>
        )}
      </div>

      {showForm && (
        <form onSubmit={handleSubmit} className="px-4 py-3 space-y-2 bg-white border-b border-zinc-100">
          {/* Repo multi-select */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs text-zinc-500 font-medium">Repos ({selectedRepos.length} selected)</label>
              {selectedRepos.length > 0 && (
                <button type="button" onClick={() => setSelectedRepos([])} className="text-xs text-zinc-400 hover:text-zinc-600">Clear</button>
              )}
            </div>
            <div className="relative mb-1.5">
              <Search size={11} className="absolute left-2 top-1/2 -translate-y-1/2 text-zinc-400 pointer-events-none" />
              <input
                className="w-full pl-6 pr-2 py-1 text-xs border border-zinc-200 rounded-lg bg-white focus:outline-none focus:ring-1 focus:ring-indigo-300"
                placeholder="Filter repos…"
                value={repoSearch}
                onChange={(e) => setRepoSearch(e.target.value)}
              />
            </div>
            <div className="max-h-36 overflow-y-auto border border-zinc-200 rounded-lg divide-y divide-zinc-100">
              {filteredRepos.length === 0 ? (
                <p className="text-xs text-zinc-400 px-3 py-2">No repos found</p>
              ) : filteredRepos.map((r) => {
                const checked = selectedRepos.includes(r.remoteUrl);
                return (
                  <button
                    key={r.remoteUrl}
                    type="button"
                    onClick={() => toggleRepo(r.remoteUrl)}
                    className={cn("flex items-center gap-2 w-full px-3 py-1.5 text-left transition-colors text-xs",
                      checked ? "bg-indigo-50 text-indigo-700" : "bg-white text-zinc-700 hover:bg-zinc-50")}
                  >
                    <span className={cn("w-3.5 h-3.5 rounded border flex items-center justify-center shrink-0",
                      checked ? "bg-indigo-600 border-indigo-600" : "border-zinc-300")}>
                      {checked && <span className="text-white text-[8px] font-bold">✓</span>}
                    </span>
                    <span className="font-medium truncate">{r.name}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Agent selector */}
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
            <button type="submit" disabled={submitting || selectedRepos.length === 0}
              className="flex items-center gap-1 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white rounded-lg text-xs font-medium transition-colors">
              <Bot size={11} /> {submitting ? "Starting…" : `Start${selectedRepos.length > 1 ? ` (${selectedRepos.length} repos)` : ""}`}
            </button>
            <button type="button" onClick={() => { setShowForm(false); setSelectedRepos([]); setRepoSearch(""); }}
              className="px-3 py-1.5 text-xs text-zinc-500 hover:text-zinc-700 border border-zinc-200 rounded-lg transition-colors">
              Cancel
            </button>
          </div>
        </form>
      )}

      {tasks.length === 0 && !showForm ? (
        <p className="text-xs text-zinc-400 px-4 py-3">No agent runs yet.</p>
      ) : (
        <div className="divide-y divide-zinc-100">
          {tasks.map((task) => {
            const latestRun = task.runs[task.runs.length - 1];
            const isRunning = task.status === "RUNNING" || task.status === "PENDING";
            const isDone = task.status === "DONE";
            const hasImplementSuccess = task.runs.some((r) => r.phase === "implement" && r.status === "SUCCEEDED");
            const hasSubTasks = task.subTasks && task.subTasks.length > 0;
            const hasSession = task.runs.some((r) => r.sessionId);
            const canInteract = !isRunning && hasSession;

            const resultSourceRun = [...task.runs].reverse().find((r) => r.status === "SUCCEEDED" && r.stdout);
            const agentResult = resultSourceRun ? extractAgentResult(resultSourceRun.stdout) : null;

            return (
              <div key={task.id} className={cn("", canInteract ? "bg-indigo-50/30" : "bg-white")}>
                <div className="flex items-center gap-2 px-3 py-2">
                  <Bot size={12} className={cn("shrink-0", isRunning ? "text-blue-500 animate-pulse" : "text-zinc-400")} />
                  <span className="text-xs font-mono text-zinc-400 shrink-0">{taskLabel(task)}</span>
                  <span className="text-xs text-zinc-700 flex-1 truncate font-medium">{task.title}</span>
                  {task.runs.some((r) => r.phase === "plan") && !task.runs.some((r) => r.phase === "implement") && (
                    <span className="text-xs font-medium px-1.5 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200 shrink-0">
                      Proposal
                    </span>
                  )}
                  {hasSubTasks && (
                    <span className="flex items-center gap-0.5 text-xs font-medium px-1.5 py-0.5 rounded-full bg-indigo-50 text-indigo-600 shrink-0">
                      <Layers size={9} /> Project
                    </span>
                  )}
                  <span className={cn("text-xs font-medium px-2 py-0.5 rounded-full shrink-0", STATUS_RUN_COLOR[task.status] ?? STATUS_RUN_COLOR.PENDING)}>
                    {task.status}
                  </span>
                </div>

                {hasSubTasks && (
                  <div className="px-3 pb-1.5 space-y-0.5">
                    {task.subTasks!.map((sub) => (
                      <div key={sub.id} className="flex items-center gap-1.5 text-xs text-zinc-500">
                        <span className={cn("w-1.5 h-1.5 rounded-full shrink-0",
                          sub.status === "DONE" ? "bg-emerald-500" : sub.status === "RUNNING" ? "bg-blue-500" : sub.status === "FAILED" ? "bg-red-500" : "bg-zinc-300")} />
                        <span className="font-mono text-zinc-400">{taskLabel(sub)}</span>
                        <span className="truncate">{sub.repoPath ? sub.repoPath.split("/").pop() : sub.title}</span>
                        <span className={cn("px-1.5 py-0.5 rounded-full text-xs font-medium ml-auto shrink-0", STATUS_RUN_COLOR[sub.status] ?? STATUS_RUN_COLOR.PENDING)}>
                          {sub.status}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {canInteract && agentResult && (
                  <div className="px-3 pb-2">
                    <p className="text-xs text-zinc-600 leading-relaxed bg-white border border-indigo-100 rounded-lg p-2.5 max-h-28 overflow-y-auto whitespace-pre-wrap">
                      {agentResult}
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
                                const hasPlanRun = task.runs.some((r) => r.phase === "plan" && r.status === "SUCCEEDED");
                                const { task: updated } = hasPlanRun
                                  ? await api.approveAgentTask(task.id)
                                  : await api.sendAgentMessage(task.id, "Looks good. Please go ahead and implement this.");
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
                    {latestRun?.stdout ? (
                      <button
                        onClick={() => setShowLogs((p) => ({ ...p, [task.id]: !p[task.id] }))}
                        className="flex items-center gap-1 text-xs text-indigo-600 hover:text-indigo-800"
                      >
                        <Terminal size={11} />
                        {showLogs[task.id] ? "Hide logs" : "Show logs"}
                        {showLogs[task.id] ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                      </button>
                    ) : (
                      <button onClick={() => navigate("/agent-queue")} className="flex items-center gap-1 text-xs text-indigo-600 hover:text-indigo-800">
                        <Terminal size={11} /> View full logs <ChevronRight size={11} />
                      </button>
                    )}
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

                {showLogs[task.id] && latestRun?.stdout && (
                  <InlineLogView stdout={latestRun.stdout} />
                )}

                {isDone && hasImplementSuccess && <TaskPrPanel task={task} />}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Issue card (left panel) ───────────────────────────────────────────────────

function IssueCard({ issue, selected, onClick }: { issue: GitHubIssue; selected: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "w-full text-left px-4 py-3 border-b border-zinc-100 hover:bg-zinc-50 transition-colors",
        selected && "bg-indigo-50 border-l-2 border-l-indigo-500",
      )}
    >
      <div className="flex items-start gap-2">
        <AlertCircle size={13} className="text-emerald-500 shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 mb-0.5 flex-wrap">
            <span className="text-xs font-mono text-zinc-400">#{issue.number}</span>
            <span className="text-xs text-zinc-400">{issue.repoName}</span>
          </div>
          <p className="text-sm font-medium text-zinc-800 leading-snug truncate">{issue.title}</p>
          {issue.labels.length > 0 && (
            <div className="flex flex-wrap gap-1 mt-1">
              {issue.labels.slice(0, 3).map((l) => <LabelChip key={l.name} label={l} />)}
              {issue.labels.length > 3 && <span className="text-xs text-zinc-400">+{issue.labels.length - 3}</span>}
            </div>
          )}
          <div className="flex items-center gap-2 mt-1 text-xs text-zinc-400">
            {issue.assignees[0] && (
              <span className="flex items-center gap-0.5">
                <User size={10} /> {issue.assignees[0].login}
              </span>
            )}
            {issue.commentsCount > 0 && (
              <span className="flex items-center gap-0.5">
                <MessageSquare size={10} /> {issue.commentsCount}
              </span>
            )}
            <span className="ml-auto">{timeAgo(issue.updatedAt)}</span>
          </div>
        </div>
      </div>
    </button>
  );
}

// ── Issue detail panel (right) ────────────────────────────────────────────────

function IssueDetailPanel({ issue, onClose }: { issue: GitHubIssue; onClose: () => void }) {
  return (
    <div className="flex flex-col h-full overflow-y-auto">
      {/* Header */}
      <div className="flex items-start gap-3 px-5 py-4 border-b border-zinc-100 bg-white shrink-0">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1 flex-wrap">
            <span className="text-xs font-mono text-zinc-400 flex items-center gap-0.5">
              <GitBranch size={11} /> {issue.repo}
            </span>
            <span className="text-xs font-mono text-zinc-400">#{issue.number}</span>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-xs font-medium border border-emerald-200">
              <AlertCircle size={10} /> Open
            </span>
          </div>
          <h2 className="font-semibold text-zinc-900 text-base leading-snug">{issue.title}</h2>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <a href={issue.htmlUrl} target="_blank" rel="noreferrer"
            className="flex items-center gap-1 text-xs text-indigo-600 hover:text-indigo-800 font-medium">
            <ExternalLink size={12} /> GitHub
          </a>
          <button onClick={onClose} className="text-zinc-400 hover:text-zinc-600"><X size={16} /></button>
        </div>
      </div>

      <div className="flex-1 px-5 py-4 space-y-4">
        {/* Meta */}
        <div className="flex flex-wrap gap-3 text-xs text-zinc-500">
          <span className="flex items-center gap-1">
            <User size={11} /> {issue.user.login}
          </span>
          {issue.assignees.map((a) => (
            <span key={a.login} className="flex items-center gap-1">
              <img src={a.avatarUrl} alt={a.login} className="w-4 h-4 rounded-full" />
              {a.login}
            </span>
          ))}
          {issue.commentsCount > 0 && (
            <span className="flex items-center gap-1">
              <MessageSquare size={11} /> {issue.commentsCount} comment{issue.commentsCount !== 1 ? "s" : ""}
            </span>
          )}
          <span className="ml-auto">{timeAgo(issue.updatedAt)}</span>
        </div>

        {/* Labels */}
        {issue.labels.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {issue.labels.map((l) => <LabelChip key={l.name} label={l} />)}
          </div>
        )}

        {/* Body */}
        {issue.body && (
          <div className="bg-zinc-50 border border-zinc-200 rounded-xl px-4 py-3 text-sm text-zinc-700 leading-relaxed whitespace-pre-wrap max-h-64 overflow-y-auto">
            {issue.body}
          </div>
        )}

        {/* Agent runs */}
        <GitHubAgentSection issue={issue} />
      </div>
    </div>
  );
}

// ── Create issue panel ────────────────────────────────────────────────────────

function CreateIssuePanel({ repos, onCreated, onClose }: {
  repos: string[];
  onCreated: (issue: GitHubIssue) => void;
  onClose: () => void;
}) {
  const [form, setForm] = useState({ repo: repos[0] ?? "", title: "", body: "" });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);

  const sel = "w-full border border-zinc-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-300";

  const handleImageChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    setImageFile(file);
    if (file) {
      const reader = new FileReader();
      reader.onload = (ev) => setImagePreview(ev.target?.result as string ?? null);
      reader.readAsDataURL(file);
    } else {
      setImagePreview(null);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.repo || !form.title.trim()) return;
    setSubmitting(true); setError("");
    try {
      const bodyWithImage = imageFile
        ? `${form.body.trim()}\n\n[Image attached: ${imageFile.name}]`.trimStart()
        : form.body.trim() || undefined;
      const { issue: created } = await api.createGitHubIssue({
        repo: form.repo,
        title: form.title.trim(),
        body: bodyWithImage,
      });
      // Build a minimal GitHubIssue so we can select it immediately
      onCreated({
        number: created.number,
        title: created.title,
        body: bodyWithImage ?? null,
        state: "open",
        htmlUrl: created.htmlUrl,
        repo: created.repo,
        repoName: created.repo.split("/")[1] ?? created.repo,
        labels: [],
        assignees: [],
        user: { login: "", avatarUrl: "" },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        commentsCount: 0,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create issue.");
    } finally { setSubmitting(false); }
  };

  return (
    <div className="border-b border-zinc-200 bg-white px-4 py-3">
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-sm font-semibold text-zinc-900 flex items-center gap-1.5">
          <Plus size={13} className="text-indigo-500" /> New Issue
        </h2>
        <button onClick={onClose} className="text-zinc-400 hover:text-zinc-600"><X size={14} /></button>
      </div>
      <form onSubmit={handleSubmit} className="space-y-2">
        <select className={sel} value={form.repo} onChange={(e) => setForm((f) => ({ ...f, repo: e.target.value }))} required>
          <option value="">Select repo…</option>
          {repos.map((r) => <option key={r} value={r}>{r.split("/")[1] ?? r}</option>)}
        </select>
        <input
          className={sel}
          placeholder="Title *"
          value={form.title}
          onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
          required
          autoFocus
        />
        <textarea
          className={cn(sel, "resize-y")}
          rows={3}
          placeholder="Description (optional)"
          value={form.body}
          onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))}
        />
        {/* Image attachment */}
        <div className="space-y-1.5">
          <label className="flex items-center gap-1.5 text-xs text-zinc-500 cursor-pointer hover:text-zinc-700 w-fit">
            <Paperclip size={12} />
            <span>Attach image (optional)</span>
            <input
              type="file"
              accept="image/*"
              className="sr-only"
              onChange={handleImageChange}
            />
          </label>
          {imagePreview && imageFile && (
            <div className="flex items-start gap-2">
              <img src={imagePreview} alt={imageFile.name} className="h-16 w-auto rounded border border-zinc-200 object-cover" />
              <div className="flex-1 min-w-0">
                <p className="text-xs text-zinc-600 truncate font-medium">{imageFile.name}</p>
                <p className="text-xs text-zinc-400 mt-0.5">Image will be attached as a reference</p>
                <button
                  type="button"
                  onClick={() => { setImageFile(null); setImagePreview(null); }}
                  className="mt-1 text-xs text-red-500 hover:text-red-700 flex items-center gap-0.5"
                >
                  <X size={10} /> Remove
                </button>
              </div>
            </div>
          )}
        </div>
        {error && <p className="text-xs text-red-600">{error}</p>}
        <div className="flex gap-2">
          <button
            type="submit"
            disabled={submitting || !form.title.trim() || !form.repo}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white rounded-lg text-sm font-medium transition-colors"
          >
            <Plus size={13} /> {submitting ? "Creating…" : "Create issue"}
          </button>
          <button type="button" onClick={onClose} className="px-3 py-1.5 text-sm text-zinc-500 hover:text-zinc-700 border border-zinc-200 rounded-lg transition-colors">
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function TicketsPage() {
  const [issues, setIssues] = useState<GitHubIssue[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<GitHubIssue | null>(null);
  const [search, setSearch] = useState("");
  const [repoFilter, setRepoFilter] = useState("all");
  const [showCreate, setShowCreate] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { issues: i } = await api.listGitHubIssues({ limit: 100 });
      setIssues(i);
    } catch {
      setIssues([]);
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  const repos = [...new Set(issues.map((i) => i.repo))].sort();

  const filtered = issues.filter((i) => {
    if (repoFilter !== "all" && i.repo !== repoFilter) return false;
    if (search) {
      const q = search.toLowerCase();
      return i.title.toLowerCase().includes(q) || String(i.number).includes(q) || i.labels.some((l) => l.name.toLowerCase().includes(q));
    }
    return true;
  });

  return (
    <div className="flex h-full bg-white">
      {/* Left panel */}
      <div className={cn("flex flex-col border-r border-zinc-200", selected ? "w-80 shrink-0" : "flex-1")}>
        {/* Toolbar */}
        <div className="px-4 py-3 border-b border-zinc-100 space-y-2">
          <div className="flex items-center gap-2">
            <h1 className="font-semibold text-zinc-900 text-sm flex items-center gap-1.5">
              <AlertCircle size={14} className="text-emerald-500" /> GitHub Issues
            </h1>
            <span className="text-xs text-zinc-400 ml-auto">{filtered.length}</span>
            <button onClick={load} className="text-zinc-400 hover:text-zinc-600 transition-colors">
              <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
            </button>
            <button
              onClick={() => setShowCreate((v) => !v)}
              className="flex items-center gap-1 px-2 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-medium transition-colors"
            >
              <Plus size={12} /> New
            </button>
          </div>
          <div className="flex gap-2">
            <div className="flex-1 relative">
              <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400" />
              <input
                className="w-full pl-7 pr-3 py-1.5 text-xs border border-zinc-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-indigo-300"
                placeholder="Search issues…"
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

        {/* Create issue form */}
        {showCreate && (
          <CreateIssuePanel
            repos={repos}
            onClose={() => setShowCreate(false)}
            onCreated={(issue) => {
              setIssues((prev) => [issue, ...prev]);
              setSelected(issue);
              setShowCreate(false);
            }}
          />
        )}

        {/* Issue list */}
        <div className="flex-1 overflow-y-auto">
          {loading ? (
            <div className="flex items-center justify-center h-32">
              <RefreshCw size={18} className="text-zinc-300 animate-spin" />
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-32 gap-2">
              <Tag size={20} className="text-zinc-300" />
              <p className="text-sm text-zinc-400">{search || repoFilter !== "all" ? "No matching issues" : "No open issues"}</p>
            </div>
          ) : (
            filtered.map((issue) => (
              <IssueCard
                key={`${issue.repo}#${issue.number}`}
                issue={issue}
                selected={selected?.htmlUrl === issue.htmlUrl}
                onClick={() => setSelected(issue)}
              />
            ))
          )}
        </div>
      </div>

      {/* Right panel */}
      {selected && (
        <div className="flex-1 overflow-hidden">
          <IssueDetailPanel issue={selected} onClose={() => setSelected(null)} />
        </div>
      )}
    </div>
  );
}
