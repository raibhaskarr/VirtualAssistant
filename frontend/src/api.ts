const BASE = "/api";

export interface User {
  id: string;
  email: string;
  name: string | null;
  role: "ADMIN" | "MEMBER";
}

export interface Entry {
  id: string;
  userId: string;
  title: string | null;
  text: string;
  source: "WEB" | "MCP" | "API" | "CLI";
  tags: string[];
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface SearchHit {
  score: number;
  entry: Entry;
  chunk: { id: string; text: string; chunkIndex: number };
}

export function getToken(): string | null {
  return localStorage.getItem("va_token");
}

export function setToken(token: string): void {
  localStorage.setItem("va_token", token);
}

export function clearToken(): void {
  localStorage.removeItem("va_token");
  localStorage.removeItem("va_user");
}

export function getStoredUser(): User | null {
  const raw = localStorage.getItem("va_user");
  return raw ? (JSON.parse(raw) as User) : null;
}

export function storeUser(user: User): void {
  localStorage.setItem("va_user", JSON.stringify(user));
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const token = getToken();
  const res = await fetch(`${BASE}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options?.headers ?? {}),
    },
  });
  if (res.status === 401) {
    clearToken();
    window.location.href = "/login";
    throw new Error("Unauthorized");
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { error?: string };
    throw new Error(body.error ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export interface Signal {
  id: string;
  userId: string;
  entryId: string;
  topic: string;
  confidence: number;
  urgency: number;
  notes: string | null;
  ticketId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  entry: { tags: string[]; createdAt: string; title: string | null } | null;
}

export type TicketStatus = "OPEN" | "IN_PROGRESS" | "IN_REVIEW" | "QA" | "DEPLOYED" | "CLOSED";
export type TicketPriority = "LOW" | "MEDIUM" | "HIGH" | "URGENT";
export type TicketIssueType = "BUG" | "FEATURE" | "ENHANCEMENT" | "TASK" | "CHORE";

export interface TicketComment {
  id: string;
  ticketId: string;
  author: string;
  text: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface Ticket {
  id: string;
  number: number;
  userId: string;
  issueType: TicketIssueType;
  status: TicketStatus;
  priority: TicketPriority;
  title: string;
  body: string | null;
  labels: string[];
  milestone: string | null;
  assigneeEmails: string[];
  linkedPrUrl: string | null;
  linkedBranch: string | null;
  estimatePoints: number | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
  comments?: TicketComment[];
}

export interface TodoItem {
  id: string;
  userId: string;
  title: string;
  notes: string | null;
  assigneeEmail: string | null;
  dueDate: string | null;
  done: boolean;
  doneAt: string | null;
  source: "MANUAL" | "STANDUP" | "AI";
  standupDate: string | null;
  createdAt: string;
}

export interface DeploymentRecord {
  repo: string;
  environment: string;
  ref: string;
  sha: string;
  version: string | null;
  status: string;
  environmentUrl: string | null;
  deployedAt: string;
  deployedBy: string;
}

export type RepoPlatform = "linux" | "windows" | "both";

export interface ProjectRepo {
  id: string;
  projectId: string;
  name: string;
  path: string;
  remoteUrl: string | null;
  platform: RepoPlatform;
  createdAt: string;
}

export interface GitHubRepo {
  name: string;
  remoteUrl: string;
  localPath: string;
}

export interface Project {
  id: string;
  userId: string;
  name: string;
  description: string;
  repos: ProjectRepo[];
  createdAt: string;
  updatedAt: string;
}

export type AgentName = "claude-code" | "codex" | "gemini-cli";
export type AgentTaskStatus = "QUEUED" | "PENDING" | "RUNNING" | "PENDING_APPROVAL" | "DONE" | "FAILED";
export type AgentRunStatus = "PENDING" | "RUNNING" | "SUCCEEDED" | "FAILED";

export interface AgentRun {
  id: string;
  taskId: string;
  agent: AgentName;
  phase: "plan" | "implement" | "review";
  status: AgentRunStatus;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number | null;
  changedFiles: { path: string; status: string; oldPath?: string }[];
  error: string | null;
  sessionId: string | null;
  branchName: string | null;
  prUrl: string | null;
  userMessage: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface AgentTask {
  id: string;
  userId: string;
  title: string;
  description: string;
  repoPath: string;
  number: number;
  parentTaskId: string | null;
  projectId: string | null;
  sourceEntryId: string | null;
  ticketId: string | null;
  githubIssueNumber: number | null;
  githubIssueUrl: string | null;
  githubRepo: string | null;
  status: AgentTaskStatus;
  createdAt: string;
  updatedAt: string;
  runs: AgentRun[];
  subTasks?: AgentTask[];
}

export interface GitHubIssue {
  number: number;
  title: string;
  body: string | null;
  state: "open" | "closed";
  htmlUrl: string;
  repo: string;
  repoName: string;
  labels: { name: string; color: string }[];
  assignees: { login: string; avatarUrl: string }[];
  user: { login: string; avatarUrl: string };
  createdAt: string;
  updatedAt: string;
  commentsCount: number;
}

export interface GitHubPR {
  number: number;
  title: string;
  body: string | null;
  state: "open" | "closed" | "merged";
  draft: boolean;
  htmlUrl: string;
  repo: string;
  repoName: string;
  head: { ref: string; sha: string };
  base: { ref: string };
  labels: { name: string; color: string }[];
  assignees: { login: string; avatarUrl: string }[];
  requestedReviewers: { login: string; avatarUrl: string }[];
  user: { login: string; avatarUrl: string };
  reviewState: "APPROVED" | "CHANGES_REQUESTED" | "PENDING" | null;
  createdAt: string;
  updatedAt: string;
  commentsCount: number;
}

export interface MindMapEntry {
  id: string;
  title: string | null;
  text: string;
  tags: string[];
  source: string;
  createdAt: string;
  confidence: number;
  urgency: number;
}

export interface MindMapTopic {
  name: string;
  entryCount: number;
  entries: MindMapEntry[];
}

export interface MindMapData {
  topics: MindMapTopic[];
  uncategorized: { entryCount: number; entries: MindMapEntry[] };
  totalEntries: number;
}

export interface EmbeddingPoint {
  id: string;
  x: number;
  y: number;
  title: string | null;
  text: string;
  tags: string[];
  source: string | null;
  createdAt: string | null;
  topic: string | null;
}

export interface EmbeddingMapData {
  points: EmbeddingPoint[];
  totalChunks: number;
}

export const api = {
  login: (email: string, password: string) =>
    request<{ token: string; user: User }>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),

  listUsers: () => request<{ users: Pick<User, "id" | "email" | "name" | "role">[] }>("/users"),

  listDeployments: () => request<{ deployments: DeploymentRecord[] }>("/deployments"),

  captureEntry: (data: { text: string; title?: string; source: Entry["source"]; tags?: string[] }) =>
    request<{ entry: Entry }>("/entries", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  search: (q: string, topK?: number) =>
    request<{ query: string; hits: SearchHit[] }>(
      `/search?q=${encodeURIComponent(q)}${topK ? `&topK=${topK}` : ""}`
    ),

  getEntry: (id: string) => request<{ entry: Entry }>(`/entries/${id}`),

  listRecent: (limit = 20) => request<{ entries: Entry[] }>(`/entries?limit=${limit}`),

  createAgentTask: (data: { title: string; description: string; repoPath?: string; repoPaths?: string[]; agents: AgentName[]; phase?: "plan" | "implement" | "review"; sourceEntryId?: string; ticketId?: string; projectId?: string; githubIssueNumber?: number; githubIssueUrl?: string; githubRepo?: string; permissionMode?: "acceptEdits" | "bypassPermissions" }) =>
    request<{ task: AgentTask }>("/agent/tasks", { method: "POST", body: JSON.stringify(data) }),

  approveAgentTask: (taskId: string, comment?: string, permissionMode?: "acceptEdits" | "bypassPermissions") =>
    request<{ task: AgentTask }>(`/agent/tasks/${taskId}/approve`, {
      method: "POST",
      body: JSON.stringify({ comment: comment ?? "", permissionMode }),
    }),

  listAgentTasks: () => request<{ tasks: AgentTask[] }>("/agent/tasks"),

  clearAgentQueue: () => request<{ deleted: number }>("/agent/tasks", { method: "DELETE" }),

  resumeAgentRun: (taskId: string, runId: string) =>
    request<{ task: AgentTask }>(`/agent/tasks/${taskId}/runs/${runId}/resume`, { method: "POST" }),

  sendAgentMessage: (taskId: string, message: string) =>
    request<{ task: AgentTask }>(`/agent/tasks/${taskId}/message`, {
      method: "POST",
      body: JSON.stringify({ message }),
    }),

  getAgentTask: (id: string) => request<{ task: AgentTask }>(`/agent/tasks/${id}`),

  listTicketAgentTasks: (ticketId: string) => request<{ tasks: AgentTask[] }>(`/agent/tasks/by-ticket/${ticketId}`),

  listTaskCollaborators: (taskId: string) =>
    request<{ collaborators: { login: string; avatarUrl: string }[] }>(`/agent/tasks/${taskId}/collaborators`),

  createAgentTaskPr: (taskId: string, data: { title: string; body?: string; baseBranch: string; reviewers?: string[] }) =>
    request<{ prUrl: string; prNumber: number; branchName: string }>(`/agent/tasks/${taskId}/pr`, {
      method: "POST",
      body: JSON.stringify(data),
    }),

  stopAgentTask: (taskId: string) => request<{ stopped: boolean }>(`/agent/tasks/${taskId}/stop`, { method: "POST" }),

  commitAndPushTask: (taskId: string) => request<{ pushed: boolean; branchName: string }>(`/agent/tasks/${taskId}/commit`, { method: "POST" }),

  markTaskComplete: (taskId: string) => request<AgentTask>(`/agent/tasks/${taskId}/complete`, { method: "POST" }),

  listAgentRepos: () => request<{ repos: { name: string; path: string; remoteUrl: string | null }[] }>("/agent/repos"),

  listTickets: (filters?: { status?: TicketStatus; issueType?: TicketIssueType; limit?: number }) => {
    const params = new URLSearchParams();
    if (filters?.status) params.set("status", filters.status);
    if (filters?.issueType) params.set("issueType", filters.issueType);
    if (filters?.limit) params.set("limit", String(filters.limit));
    const qs = params.toString();
    return request<{ tickets: Ticket[] }>(`/tickets${qs ? `?${qs}` : ""}`);
  },

  getTicket: (id: string) => request<{ ticket: Ticket }>(`/tickets/${id}`),

  createTicket: (data: {
    title: string;
    body?: string;
    issueType?: TicketIssueType;
    priority?: TicketPriority;
    labels?: string[];
    assigneeEmails?: string[];
    estimatePoints?: number;
    repoPath?: string;
  }) => request<{ ticket: Ticket }>("/tickets", { method: "POST", body: JSON.stringify(data) }),

  updateTicket: (id: string, data: {
    status?: TicketStatus;
    priority?: TicketPriority;
    body?: string | null;
    labels?: string[];
    assigneeEmails?: string[];
    linkedPrUrl?: string | null;
    linkedBranch?: string | null;
  }) => request<{ ticket: Ticket }>(`/tickets/${id}`, { method: "PATCH", body: JSON.stringify(data) }),

  addComment: (ticketId: string, text: string) =>
    request<{ comment: TicketComment }>(`/tickets/${ticketId}/comments`, {
      method: "POST",
      body: JSON.stringify({ text }),
    }),

  listTodos: (done?: boolean) => {
    const qs = done !== undefined ? `?done=${done}` : "";
    return request<{ todos: TodoItem[] }>(`/todos${qs}`);
  },

  createTodo: (data: { title: string; notes?: string; assigneeEmail?: string; dueDate?: string }) =>
    request<{ todo: TodoItem }>("/todos", { method: "POST", body: JSON.stringify(data) }),

  markTodoDone: (id: string) => request<{ todo: TodoItem }>(`/todos/${id}/done`, { method: "PATCH" }),

  listSignals: (params?: { ticketed?: boolean; source?: string; from?: string; to?: string; limit?: number }) => {
    const p = new URLSearchParams();
    if (params?.ticketed !== undefined) p.set("ticketed", String(params.ticketed));
    if (params?.source && params.source !== "all") p.set("source", params.source);
    if (params?.from) p.set("from", params.from);
    if (params?.to)   p.set("to", params.to);
    if (params?.limit) p.set("limit", String(params.limit));
    const qs = p.toString();
    return request<{ signals: Signal[] }>(`/signals${qs ? `?${qs}` : ""}`);
  },

  updateSignalNotes: (id: string, notes: string | null) =>
    request<{ signal: Signal }>(`/signals/${id}/notes`, {
      method: "PATCH",
      body: JSON.stringify({ notes }),
    }),

  attachSignalToTicket: (id: string, ticketId: string) =>
    request<{ signal: Signal }>(`/signals/${id}/ticket`, {
      method: "PATCH",
      body: JSON.stringify({ ticketId }),
    }),

  // GitHub issues
  createGitHubIssue: (data: { repo: string; title: string; body?: string; labels?: string[]; assignees?: string[] }) =>
    request<{ issue: { number: number; title: string; htmlUrl: string; repo: string } }>("/github/issues", {
      method: "POST", body: JSON.stringify(data),
    }),
  listGitHubIssues: (params?: { repo?: string; limit?: number }) => {
    const p = new URLSearchParams();
    if (params?.repo) p.set("repo", params.repo);
    if (params?.limit) p.set("limit", String(params.limit));
    const qs = p.toString();
    return request<{ issues: GitHubIssue[] }>(`/github/issues${qs ? `?${qs}` : ""}`);
  },
  listAgentTasksByGitHubIssue: (issueUrl: string) =>
    request<{ tasks: AgentTask[] }>(`/agent/tasks/by-github-issue?issueUrl=${encodeURIComponent(issueUrl)}`),

  listGitHubPrs: (params?: { repo?: string; limit?: number }) => {
    const p = new URLSearchParams();
    if (params?.repo) p.set("repo", params.repo);
    if (params?.limit) p.set("limit", String(params.limit));
    const qs = p.toString();
    return request<{ prs: GitHubPR[] }>(`/github/prs${qs ? `?${qs}` : ""}`);
  },

  checkGitHubOAuth: () => request<{ available: boolean }>("/auth/github/status"),

  getMindMapData: () => request<MindMapData>("/mindmap-data"),

  getEmbeddingMapData: () => request<EmbeddingMapData>("/mindmap-data/embeddings"),

  uploadImage: async (file: File): Promise<string> => {
    const token = getToken();
    const form = new FormData();
    form.append("file", file);
    const res = await fetch(`${BASE}/uploads`, {
      method: "POST",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: form,
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({})) as { error?: string };
      throw new Error(body.error ?? `HTTP ${res.status}`);
    }
    return ((await res.json()) as { url: string }).url;
  },

  // Projects
  listProjects: () => request<{ projects: Project[] }>("/projects"),
  createProject: (data: { name: string; description?: string }) =>
    request<{ project: Project }>("/projects", { method: "POST", body: JSON.stringify(data) }),
  getProject: (id: string) => request<{ project: Project }>(`/projects/${id}`),
  updateProject: (id: string, data: { name?: string; description?: string }) =>
    request<{ project: Project }>(`/projects/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
  deleteProject: (id: string) => request<void>(`/projects/${id}`, { method: "DELETE" }),
  listGitHubRepos: () => request<{ repos: GitHubRepo[] }>("/github/repos"),
  addProjectRepo: (projectId: string, data: { name: string; path: string; remoteUrl?: string; platform?: string }) =>
    request<{ repo: ProjectRepo }>(`/projects/${projectId}/repos`, { method: "POST", body: JSON.stringify(data) }),
  removeProjectRepo: (projectId: string, repoId: string) =>
    request<void>(`/projects/${projectId}/repos/${repoId}`, { method: "DELETE" }),

  // Signal grouping
  suggestSignalGrouping: (signalIds: string[]) =>
    request<{ groups: { title: string; description: string; signalIds: string[] }[] }>("/signals/suggest-grouping", {
      method: "POST", body: JSON.stringify({ signalIds }),
    }),
};
