import { useState, useEffect } from "react";
import { api, type DeploymentRecord } from "../api";
import { cn } from "../lib/utils";
import { RefreshCw, ExternalLink } from "lucide-react";

function StatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    success:  "bg-emerald-100 text-emerald-700",
    failure:  "bg-red-100 text-red-700",
    error:    "bg-red-100 text-red-700",
    pending:  "bg-amber-100 text-amber-700",
    inactive: "bg-zinc-100 text-zinc-500",
    unknown:  "bg-zinc-100 text-zinc-400",
  };
  return (
    <span className={cn("text-xs font-medium px-2 py-0.5 rounded-full", styles[status] ?? styles.unknown)}>
      {status}
    </span>
  );
}

function timeAgo(iso: string) {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function repoShort(full: string) {
  return full.split("/")[1] ?? full;
}

export default function DeploymentsPage() {
  const [deployments, setDeployments] = useState<DeploymentRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [repoFilter, setRepoFilter] = useState("all");

  const load = async (showRefreshing = false) => {
    if (showRefreshing) setRefreshing(true); else setLoading(true);
    try {
      const r = await api.listDeployments();
      setDeployments(r.deployments);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => { load(); }, []);

  const repos = ["all", ...Array.from(new Set(deployments.map((d) => d.repo))).sort()];
  const filtered = repoFilter === "all" ? deployments : deployments.filter((d) => d.repo === repoFilter);
  const grouped = filtered.reduce<Record<string, DeploymentRecord[]>>((acc, d) => {
    (acc[d.repo] ??= []).push(d);
    return acc;
  }, {});

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Header */}
      <div className="bg-white border-b border-zinc-200 px-6 py-4 shrink-0">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h1 className="text-lg font-semibold text-zinc-900">Deployments</h1>
            <p className="text-xs text-zinc-400">Latest deployment per environment across all repos</p>
          </div>
          <button
            onClick={() => load(true)}
            disabled={refreshing}
            className="flex items-center gap-1.5 text-xs px-3 py-1.5 border border-zinc-200 rounded-lg text-zinc-600 hover:bg-zinc-50 transition-colors disabled:opacity-50"
          >
            <RefreshCw size={12} className={cn(refreshing && "animate-spin")} /> Refresh
          </button>
        </div>

        {/* Repo filter pills */}
        <div className="flex flex-wrap gap-1.5">
          {repos.map((r) => (
            <button
              key={r}
              onClick={() => setRepoFilter(r)}
              className={cn(
                "text-xs px-3 py-1 rounded-full border transition-colors",
                repoFilter === r
                  ? "bg-zinc-900 text-white border-zinc-900"
                  : "border-zinc-200 text-zinc-500 hover:border-zinc-400 bg-white"
              )}
            >
              {r === "all" ? "All repos" : repoShort(r)}
            </button>
          ))}
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto px-6 py-4">
        {error && <p className="text-sm text-red-500 mb-4">{error}</p>}

        {loading ? (
          <div className="text-center py-16 text-zinc-400">Loading deployments…</div>
        ) : Object.keys(grouped).length === 0 ? (
          <div className="text-center py-16 text-zinc-400">No deployments found.</div>
        ) : (
          <div className="space-y-4">
            {Object.entries(grouped).map(([repo, deps]) => (
              <div key={repo} className="bg-white rounded-xl border border-zinc-200 shadow-sm overflow-hidden">
                <div className="px-4 py-3 border-b border-zinc-100 bg-zinc-50 flex items-center gap-2">
                  <span className="text-sm font-semibold text-zinc-800">{repoShort(repo)}</span>
                  <span className="text-xs text-zinc-400">{repo}</span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm min-w-[640px]">
                    <thead>
                      <tr className="text-xs text-zinc-400 border-b border-zinc-100">
                        <th className="text-left px-4 py-2 font-medium">Environment</th>
                        <th className="text-left px-4 py-2 font-medium">Branch / Ref</th>
                        <th className="text-left px-4 py-2 font-medium">SHA</th>
                        <th className="text-left px-4 py-2 font-medium">Version</th>
                        <th className="text-left px-4 py-2 font-medium">Status</th>
                        <th className="text-left px-4 py-2 font-medium">Deployed</th>
                        <th className="text-left px-4 py-2 font-medium">By</th>
                        <th className="px-4 py-2" />
                      </tr>
                    </thead>
                    <tbody>
                      {deps.map((d, i) => (
                        <tr key={i} className="border-b border-zinc-50 last:border-0 hover:bg-zinc-50 transition-colors">
                          <td className="px-4 py-2.5">
                            <span className="text-xs font-medium bg-purple-50 text-purple-700 px-2 py-0.5 rounded-full">
                              {d.environment}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 font-mono text-xs text-zinc-600">{d.ref}</td>
                          <td className="px-4 py-2.5">
                            <code className="text-xs bg-zinc-100 px-1.5 py-0.5 rounded text-zinc-500">{d.sha}</code>
                          </td>
                          <td className="px-4 py-2.5">
                            {d.version
                              ? <span className="text-xs font-semibold bg-emerald-50 text-emerald-700 px-2 py-0.5 rounded-full">{d.version}</span>
                              : <span className="text-xs text-zinc-300">—</span>
                            }
                          </td>
                          <td className="px-4 py-2.5"><StatusBadge status={d.status} /></td>
                          <td className="px-4 py-2.5 text-xs text-zinc-500" title={d.deployedAt}>{timeAgo(d.deployedAt)}</td>
                          <td className="px-4 py-2.5 text-xs text-zinc-500">{d.deployedBy}</td>
                          <td className="px-4 py-2.5">
                            {d.environmentUrl && (
                              <a href={d.environmentUrl} target="_blank" rel="noopener noreferrer"
                                 className="text-indigo-500 hover:text-indigo-700">
                                <ExternalLink size={13} />
                              </a>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
