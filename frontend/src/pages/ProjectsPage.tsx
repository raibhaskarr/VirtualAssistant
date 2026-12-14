import { useState, useEffect, useCallback } from "react";
import { api, type Project, type ProjectRepo } from "../api";
import { cn } from "../lib/utils";
import {
  Plus,
  X,
  Pencil,
  Check,
  Trash2,
  FolderGit2,
  GitBranch,
  Link2,
  ExternalLink,
  RefreshCw,
} from "lucide-react";

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

// ── Repo row ──────────────────────────────────────────────────────────────────

function RepoRow({
  repo,
  onRemove,
}: {
  repo: ProjectRepo;
  onRemove: () => void;
}) {
  const [confirming, setConfirming] = useState(false);

  const isGitHub = repo.remoteUrl?.startsWith("https://github.com/");

  return (
    <div className="flex items-center gap-3 px-3 py-2 border border-zinc-100 rounded-lg bg-white hover:border-zinc-200 transition-colors group">
      <GitBranch size={13} className="text-zinc-400 shrink-0" />
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium text-zinc-800 truncate">{repo.name}</p>
        <p className="text-xs text-zinc-400 font-mono truncate">{repo.path}</p>
        {repo.remoteUrl && (
          <a
            href={isGitHub ? repo.remoteUrl : undefined}
            target={isGitHub ? "_blank" : undefined}
            rel="noreferrer"
            className={cn(
              "inline-flex items-center gap-1 text-xs mt-0.5 truncate",
              isGitHub
                ? "text-indigo-500 hover:text-indigo-700"
                : "text-zinc-400 cursor-default"
            )}
          >
            <Link2 size={10} />
            {repo.remoteUrl.replace("https://github.com/", "github.com/")}
            {isGitHub && <ExternalLink size={9} />}
          </a>
        )}
      </div>
      {confirming ? (
        <div className="flex items-center gap-1 shrink-0">
          <span className="text-xs text-zinc-500">Remove?</span>
          <button
            onClick={onRemove}
            className="text-xs text-red-600 hover:text-red-800 font-medium px-1.5 py-0.5 rounded hover:bg-red-50 transition-colors"
          >
            Yes
          </button>
          <button
            onClick={() => setConfirming(false)}
            className="text-xs text-zinc-400 hover:text-zinc-600 px-1.5 py-0.5 rounded hover:bg-zinc-100 transition-colors"
          >
            No
          </button>
        </div>
      ) : (
        <button
          onClick={() => setConfirming(true)}
          className="opacity-0 group-hover:opacity-100 shrink-0 p-1 text-zinc-300 hover:text-red-500 hover:bg-red-50 rounded transition-all"
          title="Remove repo"
        >
          <Trash2 size={13} />
        </button>
      )}
    </div>
  );
}

// ── Add repo form ─────────────────────────────────────────────────────────────

function AddRepoForm({
  onAdd,
  onCancel,
}: {
  onAdd: (data: { name: string; path: string; remoteUrl?: string }) => Promise<void>;
  onCancel: () => void;
}) {
  const [form, setForm] = useState({ name: "", path: "", remoteUrl: "" });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  // Auto-detect remote URL and name from GitHub path
  const handlePathChange = (value: string) => {
    const isGitHubUrl = value.startsWith("https://github.com/") || value.startsWith("http://github.com/");
    setForm((f) => ({
      ...f,
      path: value,
      remoteUrl: isGitHubUrl && !f.remoteUrl ? value : f.remoteUrl,
      name:
        f.name
          ? f.name
          : value.split("/").filter(Boolean).pop()?.replace(".git", "") ?? "",
    }));
  };

  const inp =
    "w-full border border-zinc-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-300 text-zinc-800";

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim() || !form.path.trim()) return;
    setSubmitting(true);
    setError("");
    try {
      await onAdd({
        name: form.name.trim(),
        path: form.path.trim(),
        remoteUrl: form.remoteUrl.trim() || undefined,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add repo.");
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="border border-dashed border-indigo-200 rounded-lg p-3 space-y-2 bg-indigo-50/40">
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="block text-xs font-medium text-zinc-500 mb-1">Name *</label>
          <input
            className={inp}
            placeholder="my-service"
            value={form.name}
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            required
            autoFocus
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-zinc-500 mb-1">Remote URL</label>
          <input
            className={inp}
            placeholder="https://github.com/org/repo"
            value={form.remoteUrl}
            onChange={(e) => setForm((f) => ({ ...f, remoteUrl: e.target.value }))}
          />
        </div>
      </div>
      <div>
        <label className="block text-xs font-medium text-zinc-500 mb-1">Path (local or GitHub URL) *</label>
        <input
          className={inp}
          placeholder="/home/user/code/repo or https://github.com/org/repo"
          value={form.path}
          onChange={(e) => handlePathChange(e.target.value)}
          required
        />
      </div>
      {error && <p className="text-xs text-red-600">{error}</p>}
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={submitting || !form.name.trim() || !form.path.trim()}
          className="flex items-center gap-1 text-xs font-medium px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white rounded-lg transition-colors"
        >
          <Check size={11} /> {submitting ? "Adding…" : "Add repo"}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="text-xs px-3 py-1.5 text-zinc-500 hover:bg-zinc-100 rounded-lg transition-colors"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

// ── Project detail ─────────────────────────────────────────────────────────────

function ProjectDetail({
  project,
  onUpdated,
  onDeleted,
}: {
  project: Project;
  onUpdated: (p: Project) => void;
  onDeleted: (id: string) => void;
}) {
  const [editingName, setEditingName] = useState(false);
  const [editingDesc, setEditingDesc] = useState(false);
  const [nameVal, setNameVal] = useState(project.name);
  const [descVal, setDescVal] = useState(project.description ?? "");
  const [showAddRepo, setShowAddRepo] = useState(false);
  const [delConfirm, setDelConfirm] = useState(false);
  const [saving, setSaving] = useState(false);

  // Sync state when project changes
  useEffect(() => {
    setNameVal(project.name);
    setDescVal(project.description ?? "");
    setEditingName(false);
    setEditingDesc(false);
    setShowAddRepo(false);
    setDelConfirm(false);
  }, [project.id]);

  const saveName = async () => {
    if (!nameVal.trim() || nameVal.trim() === project.name) {
      setEditingName(false);
      setNameVal(project.name);
      return;
    }
    setSaving(true);
    try {
      const { project: updated } = await api.updateProject(project.id, { name: nameVal.trim() });
      onUpdated(updated);
    } catch {}
    setSaving(false);
    setEditingName(false);
  };

  const saveDesc = async () => {
    if (descVal.trim() === (project.description ?? "")) {
      setEditingDesc(false);
      return;
    }
    setSaving(true);
    try {
      const { project: updated } = await api.updateProject(project.id, { description: descVal.trim() });
      onUpdated(updated);
    } catch {}
    setSaving(false);
    setEditingDesc(false);
  };

  const handleAddRepo = async (data: { name: string; path: string; remoteUrl?: string }) => {
    const { repo } = await api.addProjectRepo(project.id, data);
    onUpdated({ ...project, repos: [...project.repos, repo] });
    setShowAddRepo(false);
  };

  const handleRemoveRepo = async (repoId: string) => {
    await api.removeProjectRepo(project.id, repoId);
    onUpdated({ ...project, repos: project.repos.filter((r) => r.id !== repoId) });
  };

  const handleDelete = async () => {
    try {
      await api.deleteProject(project.id);
      onDeleted(project.id);
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed to delete project.");
    }
  };

  return (
    <div className="flex flex-col h-full overflow-y-auto">
      {/* Header */}
      <div className="px-6 py-5 border-b border-zinc-100 bg-white">
        <div className="flex items-start gap-3">
          <FolderGit2 size={20} className="text-indigo-500 shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            {/* Editable name */}
            {editingName ? (
              <div className="flex items-center gap-2 mb-1">
                <input
                  className="text-lg font-semibold text-zinc-900 border-b-2 border-indigo-400 focus:outline-none bg-transparent flex-1 min-w-0"
                  value={nameVal}
                  onChange={(e) => setNameVal(e.target.value)}
                  onBlur={saveName}
                  onKeyDown={(e) => { if (e.key === "Enter") saveName(); if (e.key === "Escape") { setEditingName(false); setNameVal(project.name); } }}
                  autoFocus
                />
                <button onClick={saveName} disabled={saving} className="p-1 text-emerald-600 hover:bg-emerald-50 rounded">
                  <Check size={14} />
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2 mb-1 group">
                <h2 className="text-lg font-semibold text-zinc-900 leading-tight truncate">{project.name}</h2>
                <button
                  onClick={() => setEditingName(true)}
                  className="opacity-0 group-hover:opacity-100 p-1 text-zinc-400 hover:text-zinc-600 hover:bg-zinc-100 rounded transition-all"
                >
                  <Pencil size={12} />
                </button>
              </div>
            )}

            {/* Editable description */}
            {editingDesc ? (
              <div className="flex items-start gap-2">
                <textarea
                  className="text-sm text-zinc-600 border border-zinc-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-indigo-300 bg-white resize-none flex-1"
                  rows={2}
                  value={descVal}
                  onChange={(e) => setDescVal(e.target.value)}
                  onBlur={saveDesc}
                  onKeyDown={(e) => { if (e.key === "Escape") { setEditingDesc(false); setDescVal(project.description ?? ""); } }}
                  autoFocus
                  placeholder="Add a description…"
                />
                <button onClick={saveDesc} disabled={saving} className="p-1 text-emerald-600 hover:bg-emerald-50 rounded mt-1">
                  <Check size={14} />
                </button>
              </div>
            ) : (
              <div className="flex items-start gap-2 group">
                <p
                  className={cn(
                    "text-sm leading-relaxed cursor-pointer",
                    project.description ? "text-zinc-600" : "text-zinc-400 italic"
                  )}
                  onClick={() => setEditingDesc(true)}
                >
                  {project.description || "No description — click to add one"}
                </p>
                <button
                  onClick={() => setEditingDesc(true)}
                  className="opacity-0 group-hover:opacity-100 p-1 text-zinc-400 hover:text-zinc-600 hover:bg-zinc-100 rounded transition-all mt-0.5 shrink-0"
                >
                  <Pencil size={12} />
                </button>
              </div>
            )}

            <p className="text-xs text-zinc-400 mt-1.5">
              {project.repos.length} {project.repos.length === 1 ? "repo" : "repos"} · created {timeAgo(project.createdAt)}
            </p>
          </div>
        </div>
      </div>

      {/* Repos section */}
      <div className="px-6 py-5 border-b border-zinc-100">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-xs font-semibold text-zinc-500 uppercase tracking-wide">Repositories</h3>
          {!showAddRepo && (
            <button
              onClick={() => setShowAddRepo(true)}
              className="flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-800 hover:bg-indigo-50 px-2 py-1 rounded-lg transition-colors"
            >
              <Plus size={12} /> Add repo
            </button>
          )}
        </div>

        <div className="space-y-2">
          {project.repos.length === 0 && !showAddRepo && (
            <p className="text-xs text-zinc-400 py-1">No repositories yet. Add one to get started.</p>
          )}
          {project.repos.map((repo) => (
            <RepoRow
              key={repo.id}
              repo={repo}
              onRemove={() => handleRemoveRepo(repo.id)}
            />
          ))}
          {showAddRepo && (
            <AddRepoForm
              onAdd={handleAddRepo}
              onCancel={() => setShowAddRepo(false)}
            />
          )}
        </div>
      </div>

      {/* Linked tickets note */}
      <div className="px-6 py-5 border-b border-zinc-100">
        <h3 className="text-xs font-semibold text-zinc-500 uppercase tracking-wide mb-2">Tickets</h3>
        <p className="text-xs text-zinc-400 leading-relaxed">
          Link tickets to this project from the Tickets page when starting an agent run in Project mode.
        </p>
      </div>

      {/* Danger zone */}
      <div className="px-6 py-5">
        <h3 className="text-xs font-semibold text-zinc-500 uppercase tracking-wide mb-3">Danger zone</h3>
        {delConfirm ? (
          <div className="flex items-center gap-3 p-3 border border-red-200 rounded-lg bg-red-50">
            <p className="text-xs text-red-700 flex-1">Delete <strong>{project.name}</strong> and all its repo links? This cannot be undone.</p>
            <button
              onClick={handleDelete}
              className="text-xs font-medium px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-lg transition-colors"
            >
              Delete
            </button>
            <button
              onClick={() => setDelConfirm(false)}
              className="text-xs px-3 py-1.5 text-zinc-500 hover:bg-zinc-100 rounded-lg transition-colors"
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            onClick={() => setDelConfirm(true)}
            className="flex items-center gap-1.5 text-xs font-medium text-red-600 hover:text-red-800 hover:bg-red-50 px-3 py-1.5 border border-red-200 rounded-lg transition-colors"
          >
            <Trash2 size={12} /> Delete project
          </button>
        )}
      </div>
    </div>
  );
}

// ── Create project form (inline) ──────────────────────────────────────────────

function CreateProjectForm({
  onCreated,
  onCancel,
}: {
  onCreated: (p: Project) => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState({ name: "", description: "" });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const inp =
    "w-full border border-zinc-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-300 text-zinc-800";

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) return;
    setSubmitting(true);
    setError("");
    try {
      const { project } = await api.createProject({
        name: form.name.trim(),
        description: form.description.trim() || undefined,
      });
      onCreated(project);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create project.");
      setSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="border border-dashed border-indigo-300 rounded-xl p-4 mx-3 mb-2 space-y-3 bg-indigo-50/30"
    >
      <div>
        <label className="block text-xs font-medium text-zinc-500 mb-1">Project name *</label>
        <input
          className={inp}
          placeholder="My project"
          value={form.name}
          onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
          required
          autoFocus
        />
      </div>
      <div>
        <label className="block text-xs font-medium text-zinc-500 mb-1">Description</label>
        <input
          className={inp}
          placeholder="Optional description"
          value={form.description}
          onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
        />
      </div>
      {error && <p className="text-xs text-red-600">{error}</p>}
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={submitting || !form.name.trim()}
          className="flex items-center gap-1 text-xs font-medium px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white rounded-lg transition-colors"
        >
          <Check size={11} /> {submitting ? "Creating…" : "Create project"}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="text-xs px-3 py-1.5 text-zinc-500 hover:bg-zinc-100 rounded-lg transition-colors"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

// ── Project card ──────────────────────────────────────────────────────────────

function ProjectCard({
  project,
  selected,
  onClick,
}: {
  project: Project;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "w-full text-left px-4 py-3 border-b border-zinc-100 hover:bg-zinc-50 transition-colors",
        selected && "bg-indigo-50 border-l-2 border-l-indigo-500"
      )}
    >
      <div className="flex items-center gap-2 mb-1">
        <FolderGit2
          size={14}
          className={cn("shrink-0", selected ? "text-indigo-500" : "text-zinc-400")}
        />
        <p
          className={cn(
            "text-sm font-medium truncate flex-1",
            selected ? "text-indigo-900" : "text-zinc-800"
          )}
        >
          {project.name}
        </p>
        <span className="text-xs text-zinc-400 shrink-0">
          {project.repos.length} {project.repos.length === 1 ? "repo" : "repos"}
        </span>
      </div>
      {project.description && (
        <p className="text-xs text-zinc-400 truncate pl-5">{project.description}</p>
      )}
      <p className="text-xs text-zinc-300 pl-5 mt-0.5">{timeAgo(project.createdAt)}</p>
    </button>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function ProjectsPage() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  const load = useCallback(async () => {
    try {
      const { projects: p } = await api.listProjects();
      setProjects(p);
    } catch {}
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleCreated = (p: Project) => {
    setProjects((prev) => [p, ...prev]);
    setSelectedId(p.id);
    setShowCreate(false);
  };

  const handleUpdated = (p: Project) => {
    setProjects((prev) => prev.map((x) => x.id === p.id ? p : x));
  };

  const handleDeleted = (id: string) => {
    setProjects((prev) => prev.filter((p) => p.id !== id));
    setSelectedId(null);
  };

  const selectedProject = projects.find((p) => p.id === selectedId) ?? null;
  const panelOpen = selectedProject !== null;

  return (
    <div className="flex h-full overflow-hidden">
      {/* Left: project list */}
      <div
        className={cn(
          "flex flex-col border-r border-zinc-200 bg-white shrink-0 overflow-hidden",
          panelOpen ? "w-72" : "flex-1"
        )}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-zinc-100 flex items-center justify-between gap-2 shrink-0">
          <div>
            <h1 className="font-semibold text-zinc-900 text-sm">Projects</h1>
            {!loading && (
              <p className="text-xs text-zinc-400">
                {projects.length} {projects.length === 1 ? "project" : "projects"}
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
              onClick={() => { setShowCreate(true); setSelectedId(null); }}
              className="flex items-center gap-1 bg-indigo-600 hover:bg-indigo-700 text-white px-3 py-1.5 rounded-lg text-xs font-medium transition-colors"
            >
              <Plus size={12} /> New
            </button>
          </div>
        </div>

        {/* Create form (inline) */}
        {showCreate && (
          <div className="border-b border-zinc-100 py-2">
            <CreateProjectForm
              onCreated={handleCreated}
              onCancel={() => setShowCreate(false)}
            />
          </div>
        )}

        {/* List */}
        <div className="flex-1 overflow-y-auto">
          {loading ? (
            <div className="p-6 text-center text-sm text-zinc-400">Loading…</div>
          ) : projects.length === 0 && !showCreate ? (
            <div className="p-8 text-center">
              <FolderGit2 size={32} className="text-zinc-300 mx-auto mb-3" />
              <p className="text-sm text-zinc-500 font-medium">No projects yet</p>
              <p className="text-xs text-zinc-400 mt-1">Group repos into projects for multi-repo agent runs</p>
              <button
                onClick={() => setShowCreate(true)}
                className="mt-4 text-xs px-3 py-1.5 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors"
              >
                Create first project
              </button>
            </div>
          ) : (
            projects.map((p) => (
              <ProjectCard
                key={p.id}
                project={p}
                selected={p.id === selectedId}
                onClick={() => { setSelectedId(p.id); setShowCreate(false); }}
              />
            ))
          )}
        </div>
      </div>

      {/* Right: project detail */}
      {panelOpen && selectedProject && (
        <div className="flex-1 overflow-hidden bg-white relative">
          <button
            onClick={() => setSelectedId(null)}
            className="absolute top-4 right-5 z-10 p-1 text-zinc-400 hover:text-zinc-600 hover:bg-zinc-100 rounded-lg transition-colors"
          >
            <X size={16} />
          </button>
          <ProjectDetail
            key={selectedProject.id}
            project={selectedProject}
            onUpdated={handleUpdated}
            onDeleted={handleDeleted}
          />
        </div>
      )}

      {/* Empty state when no project selected */}
      {!panelOpen && !loading && projects.length > 0 && (
        <div className="flex-1 flex items-center justify-center bg-zinc-50">
          <div className="text-center">
            <FolderGit2 size={40} className="text-zinc-300 mx-auto mb-3" />
            <p className="text-sm text-zinc-500">Select a project to view details</p>
          </div>
        </div>
      )}
    </div>
  );
}
