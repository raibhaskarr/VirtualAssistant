import { useState, useEffect, useCallback, useRef } from "react";
import { api, type Project, type ProjectRepo, type GitHubRepo, type RepoPlatform } from "../api";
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
  Search,
  Monitor,
  Terminal,
  Globe,
  ChevronDown,
} from "lucide-react";

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

const PLATFORM_META: Record<RepoPlatform, { label: string; icon: React.ReactNode; color: string }> = {
  linux: {
    label: "Linux",
    icon: <Terminal size={10} />,
    color: "bg-emerald-50 text-emerald-700 border-emerald-200",
  },
  windows: {
    label: "Windows",
    icon: <Monitor size={10} />,
    color: "bg-blue-50 text-blue-700 border-blue-200",
  },
  both: {
    label: "Cross-platform",
    icon: <Globe size={10} />,
    color: "bg-purple-50 text-purple-700 border-purple-200",
  },
};

function PlatformBadge({ platform }: { platform: RepoPlatform }) {
  const meta = PLATFORM_META[platform] ?? PLATFORM_META.linux;
  return (
    <span className={cn("inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded border", meta.color)}>
      {meta.icon}
      {meta.label}
    </span>
  );
}

// ── Repo row ──────────────────────────────────────────────────────────────────

function RepoRow({ repo, onRemove }: { repo: ProjectRepo; onRemove: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const isGitHub = repo.remoteUrl?.startsWith("https://github.com/");

  return (
    <div className="flex items-center gap-3 px-3 py-2 border border-zinc-100 rounded-lg bg-white hover:border-zinc-200 transition-colors group">
      <GitBranch size={13} className="text-zinc-400 shrink-0" />
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <p className="text-sm font-medium text-zinc-800 truncate">{repo.name}</p>
          <PlatformBadge platform={repo.platform ?? "linux"} />
        </div>
        <p className="text-xs text-zinc-400 font-mono truncate mt-0.5">{repo.path}</p>
        {repo.remoteUrl && (
          <a
            href={isGitHub ? repo.remoteUrl : undefined}
            target={isGitHub ? "_blank" : undefined}
            rel="noreferrer"
            className={cn(
              "inline-flex items-center gap-1 text-xs mt-0.5 truncate",
              isGitHub ? "text-indigo-500 hover:text-indigo-700" : "text-zinc-400 cursor-default",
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
  existingRepoNames,
}: {
  onAdd: (data: { name: string; path: string; remoteUrl?: string; platform: string }) => Promise<void>;
  onCancel: () => void;
  existingRepoNames: string[];
}) {
  const [ghRepos, setGhRepos] = useState<GitHubRepo[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<GitHubRepo | null>(null);
  const [platform, setPlatform] = useState<RepoPlatform>("linux");
  const [customPath, setCustomPath] = useState("");
  const [showDropdown, setShowDropdown] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api.listGitHubRepos()
      .then(({ repos }) => setGhRepos(repos))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  // Close dropdown when clicking outside
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setShowDropdown(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const filtered = ghRepos.filter((r) =>
    r.name.toLowerCase().includes(search.toLowerCase()),
  );

  const selectRepo = (repo: GitHubRepo) => {
    setSelected(repo);
    setCustomPath(repo.localPath);
    setSearch(repo.name);
    setShowDropdown(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    setSubmitting(true);
    setError("");
    try {
      await onAdd({
        name: selected.name,
        path: customPath.trim() || selected.localPath,
        remoteUrl: selected.remoteUrl,
        platform,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add repo.");
      setSubmitting(false);
    }
  };

  const inp = "w-full border border-zinc-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-300 text-zinc-800";

  const alreadyAdded = selected ? existingRepoNames.includes(selected.name) : false;

  return (
    <form onSubmit={handleSubmit} className="border border-dashed border-indigo-200 rounded-lg p-3 space-y-3 bg-indigo-50/40">
      {/* Repo picker */}
      <div>
        <label className="block text-xs font-medium text-zinc-500 mb-1">Repository *</label>
        <div ref={dropdownRef} className="relative">
          <div className="relative">
            <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400 pointer-events-none" />
            <input
              className={cn(inp, "pl-8 pr-8")}
              placeholder={loading ? "Loading repos…" : "Search GitHub repos…"}
              value={search}
              onChange={(e) => { setSearch(e.target.value); setShowDropdown(true); if (!e.target.value) setSelected(null); }}
              onFocus={() => setShowDropdown(true)}
              autoFocus
              disabled={loading}
            />
            <ChevronDown size={13} className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 pointer-events-none" />
          </div>

          {showDropdown && !loading && (
            <div className="absolute z-20 left-0 right-0 mt-1 bg-white border border-zinc-200 rounded-lg shadow-lg max-h-56 overflow-y-auto">
              {filtered.length === 0 ? (
                <p className="px-3 py-2 text-xs text-zinc-400">No repos found</p>
              ) : (
                filtered.map((repo) => {
                  const added = existingRepoNames.includes(repo.name);
                  return (
                    <button
                      key={repo.name}
                      type="button"
                      onClick={() => selectRepo(repo)}
                      className={cn(
                        "w-full text-left px-3 py-2 hover:bg-indigo-50 transition-colors",
                        added && "opacity-50",
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-medium text-zinc-800 truncate">{repo.name}</span>
                        {added && <span className="text-[10px] text-zinc-400 shrink-0">already added</span>}
                      </div>
                      <p className="text-xs text-zinc-400 font-mono truncate">{repo.localPath}</p>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>

      {selected && (
        <>
          {/* Local path override */}
          <div>
            <label className="block text-xs font-medium text-zinc-500 mb-1">
              Local path <span className="font-normal text-zinc-400">(auto-filled)</span>
            </label>
            <input
              className={inp}
              value={customPath}
              onChange={(e) => setCustomPath(e.target.value)}
              placeholder="/home/tsadmin/tradesocio/RepoName"
            />
          </div>

          {/* Platform */}
          <div>
            <label className="block text-xs font-medium text-zinc-500 mb-1.5">Platform</label>
            <div className="flex gap-2">
              {(["linux", "windows", "both"] as RepoPlatform[]).map((p) => {
                const meta = PLATFORM_META[p];
                return (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setPlatform(p)}
                    className={cn(
                      "flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium transition-all",
                      platform === p
                        ? cn("border-2", meta.color)
                        : "border-zinc-200 text-zinc-500 hover:border-zinc-300 bg-white",
                    )}
                  >
                    {meta.icon}
                    {meta.label}
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}

      {alreadyAdded && (
        <p className="text-xs text-amber-600 bg-amber-50 border border-amber-200 rounded px-2 py-1">
          This repo is already in this project.
        </p>
      )}
      {error && <p className="text-xs text-red-600">{error}</p>}

      <div className="flex gap-2">
        <button
          type="submit"
          disabled={submitting || !selected || alreadyAdded}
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

  useEffect(() => {
    setNameVal(project.name);
    setDescVal(project.description ?? "");
    setEditingName(false);
    setEditingDesc(false);
    setShowAddRepo(false);
    setDelConfirm(false);
  }, [project.id]);

  const saveName = async () => {
    if (!nameVal.trim() || nameVal.trim() === project.name) { setEditingName(false); setNameVal(project.name); return; }
    setSaving(true);
    try { const { project: updated } = await api.updateProject(project.id, { name: nameVal.trim() }); onUpdated(updated); } catch {}
    setSaving(false);
    setEditingName(false);
  };

  const saveDesc = async () => {
    if (descVal.trim() === (project.description ?? "")) { setEditingDesc(false); return; }
    setSaving(true);
    try { const { project: updated } = await api.updateProject(project.id, { description: descVal.trim() }); onUpdated(updated); } catch {}
    setSaving(false);
    setEditingDesc(false);
  };

  const handleAddRepo = async (data: { name: string; path: string; remoteUrl?: string; platform: string }) => {
    const { repo } = await api.addProjectRepo(project.id, data);
    onUpdated({ ...project, repos: [...project.repos, repo] });
    setShowAddRepo(false);
  };

  const handleRemoveRepo = async (repoId: string) => {
    await api.removeProjectRepo(project.id, repoId);
    onUpdated({ ...project, repos: project.repos.filter((r) => r.id !== repoId) });
  };

  const handleDelete = async () => {
    try { await api.deleteProject(project.id); onDeleted(project.id); }
    catch (err) { alert(err instanceof Error ? err.message : "Failed to delete project."); }
  };

  const platformCounts = project.repos.reduce<Record<string, number>>((acc, r) => {
    const p = r.platform ?? "linux";
    acc[p] = (acc[p] ?? 0) + 1;
    return acc;
  }, {});

  return (
    <div className="flex flex-col h-full overflow-y-auto">
      {/* Header */}
      <div className="px-6 py-5 border-b border-zinc-100 bg-white">
        <div className="flex items-start gap-3">
          <FolderGit2 size={20} className="text-indigo-500 shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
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
                  className={cn("text-sm leading-relaxed cursor-pointer", project.description ? "text-zinc-600" : "text-zinc-400 italic")}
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

            <div className="flex items-center gap-3 mt-2 flex-wrap">
              <span className="text-xs text-zinc-400">
                {project.repos.length} {project.repos.length === 1 ? "repo" : "repos"} · created {timeAgo(project.createdAt)}
              </span>
              {Object.entries(platformCounts).map(([p, count]) => (
                <span key={p} className="flex items-center gap-1">
                  <PlatformBadge platform={p as RepoPlatform} />
                  <span className="text-xs text-zinc-400">×{count}</span>
                </span>
              ))}
            </div>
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
            <div className="text-center py-6 border border-dashed border-zinc-200 rounded-lg">
              <GitBranch size={20} className="text-zinc-300 mx-auto mb-2" />
              <p className="text-xs text-zinc-500 font-medium">No repositories yet</p>
              <p className="text-xs text-zinc-400 mt-0.5">Add repos to enable multi-repo agent runs</p>
              <button
                onClick={() => setShowAddRepo(true)}
                className="mt-3 text-xs px-3 py-1.5 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors"
              >
                Add first repo
              </button>
            </div>
          )}
          {project.repos.map((repo) => (
            <RepoRow key={repo.id} repo={repo} onRemove={() => handleRemoveRepo(repo.id)} />
          ))}
          {showAddRepo && (
            <AddRepoForm
              onAdd={handleAddRepo}
              onCancel={() => setShowAddRepo(false)}
              existingRepoNames={project.repos.map((r) => r.name)}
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

// ── Create project form ───────────────────────────────────────────────────────

function CreateProjectForm({ onCreated, onCancel }: { onCreated: (p: Project) => void; onCancel: () => void }) {
  const [form, setForm] = useState({ name: "", description: "" });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const inp = "w-full border border-zinc-200 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-300 text-zinc-800";

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) return;
    setSubmitting(true);
    setError("");
    try {
      const { project } = await api.createProject({ name: form.name.trim(), description: form.description.trim() || undefined });
      onCreated(project);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create project.");
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="border border-dashed border-indigo-300 rounded-xl p-4 mx-3 mb-2 space-y-3 bg-indigo-50/30">
      <div>
        <label className="block text-xs font-medium text-zinc-500 mb-1">Project name *</label>
        <input
          className={inp}
          placeholder="e.g. Trading Platform"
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
          placeholder="Optional — what does this project cover?"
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
        <button type="button" onClick={onCancel} className="text-xs px-3 py-1.5 text-zinc-500 hover:bg-zinc-100 rounded-lg transition-colors">
          Cancel
        </button>
      </div>
    </form>
  );
}

// ── Project card ──────────────────────────────────────────────────────────────

function ProjectCard({ project, selected, onClick }: { project: Project; selected: boolean; onClick: () => void }) {
  const platforms = [...new Set(project.repos.map((r) => r.platform ?? "linux"))] as RepoPlatform[];

  return (
    <button
      onClick={onClick}
      className={cn(
        "w-full text-left px-4 py-3 border-b border-zinc-100 hover:bg-zinc-50 transition-colors",
        selected && "bg-indigo-50 border-l-2 border-l-indigo-500",
      )}
    >
      <div className="flex items-center gap-2 mb-1">
        <FolderGit2 size={14} className={cn("shrink-0", selected ? "text-indigo-500" : "text-zinc-400")} />
        <p className={cn("text-sm font-medium truncate flex-1", selected ? "text-indigo-900" : "text-zinc-800")}>
          {project.name}
        </p>
        <span className="text-xs text-zinc-400 shrink-0">
          {project.repos.length} {project.repos.length === 1 ? "repo" : "repos"}
        </span>
      </div>
      {project.description && (
        <p className="text-xs text-zinc-400 truncate pl-5">{project.description}</p>
      )}
      {platforms.length > 0 && (
        <div className="flex items-center gap-1 pl-5 mt-1.5 flex-wrap">
          {platforms.map((p) => <PlatformBadge key={p} platform={p} />)}
        </div>
      )}
      <p className="text-xs text-zinc-300 pl-5 mt-1">{timeAgo(project.createdAt)}</p>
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
    try { const { projects: p } = await api.listProjects(); setProjects(p); } catch {}
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleCreated = (p: Project) => { setProjects((prev) => [p, ...prev]); setSelectedId(p.id); setShowCreate(false); };
  const handleUpdated = (p: Project) => { setProjects((prev) => prev.map((x) => x.id === p.id ? p : x)); };
  const handleDeleted = (id: string) => { setProjects((prev) => prev.filter((p) => p.id !== id)); setSelectedId(null); };

  const selectedProject = projects.find((p) => p.id === selectedId) ?? null;
  const panelOpen = selectedProject !== null;

  return (
    <div className="flex h-full overflow-hidden">
      {/* Left: project list */}
      <div className={cn("flex flex-col border-r border-zinc-200 bg-white shrink-0 overflow-hidden", panelOpen ? "w-72" : "flex-1")}>
        <div className="px-4 py-3 border-b border-zinc-100 flex items-center justify-between gap-2 shrink-0">
          <div>
            <h1 className="font-semibold text-zinc-900 text-sm">Projects</h1>
            {!loading && (
              <p className="text-xs text-zinc-400">{projects.length} {projects.length === 1 ? "project" : "projects"}</p>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button onClick={load} className="p-1.5 text-zinc-400 hover:text-zinc-600 hover:bg-zinc-100 rounded-lg transition-colors" title="Refresh">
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

        {showCreate && (
          <div className="border-b border-zinc-100 py-2">
            <CreateProjectForm onCreated={handleCreated} onCancel={() => setShowCreate(false)} />
          </div>
        )}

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
