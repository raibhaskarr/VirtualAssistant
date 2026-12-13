import { useState, useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, clearToken, getStoredUser, type DeploymentRecord } from "../api";

function StatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    success:  "bg-green-100 text-green-700",
    failure:  "bg-red-100 text-red-700",
    error:    "bg-red-100 text-red-700",
    pending:  "bg-yellow-100 text-yellow-700",
    inactive: "bg-gray-100 text-gray-500",
    unknown:  "bg-gray-100 text-gray-400",
  };
  return (
    <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${styles[status] ?? styles.unknown}`}>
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
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function repoShort(full: string) {
  return full.split("/")[1] ?? full;
}

export default function DeploymentsPage() {
  const navigate = useNavigate();
  const user = getStoredUser();
  const [deployments, setDeployments] = useState<DeploymentRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [repoFilter, setRepoFilter] = useState("all");

  useEffect(() => {
    api.listDeployments()
      .then((r) => { setDeployments(r.deployments); setError(""); })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  }, []);

  const repos = ["all", ...Array.from(new Set(deployments.map((d) => d.repo))).sort()];
  const filtered = repoFilter === "all" ? deployments : deployments.filter((d) => d.repo === repoFilter);

  // Group by repo
  const grouped = filtered.reduce<Record<string, DeploymentRecord[]>>((acc, d) => {
    (acc[d.repo] ??= []).push(d);
    return acc;
  }, {});

  return (
    <div className="min-h-screen bg-gray-50">
      <nav className="bg-white border-b border-gray-200 px-4 py-3 flex items-center justify-between">
        <span className="font-semibold text-gray-900">virtualAssistant</span>
        <div className="flex items-center gap-4 text-sm">
          <Link to="/" className="text-gray-500 hover:text-gray-900">Capture</Link>
          <Link to="/search" className="text-gray-500 hover:text-gray-900">Search</Link>
          <Link to="/tickets" className="text-gray-500 hover:text-gray-900">Tickets</Link>
          <Link to="/signals" className="text-gray-500 hover:text-gray-900">Signals</Link>
          <span className="font-medium text-blue-600">Deployments</span>
          <span className="text-gray-400">|</span>
          <span className="text-gray-500">{user?.email}</span>
          <button onClick={() => { clearToken(); navigate("/login", { replace: true }); }} className="text-gray-400 hover:text-gray-700">Sign out</button>
        </div>
      </nav>

      <div className="max-w-5xl mx-auto px-4 py-8">
        <div className="mb-6">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h1 className="text-xl font-semibold text-gray-900">Deployments</h1>
              <p className="text-sm text-gray-500 mt-0.5">Latest deployment per environment across all repos</p>
            </div>
            <button
              onClick={() => { setLoading(true); api.listDeployments().then((r) => { setDeployments(r.deployments); setLoading(false); }); }}
              className="text-xs px-3 py-1.5 border border-gray-200 rounded-lg text-gray-600 hover:bg-gray-50"
            >
              Refresh
            </button>
          </div>

          {/* Repo filter */}
          <div className="flex gap-2 flex-wrap">
            {repos.map((r) => (
              <button
                key={r}
                onClick={() => setRepoFilter(r)}
                className={`text-xs px-3 py-1.5 rounded-lg border transition-colors ${
                  repoFilter === r
                    ? "bg-gray-900 text-white border-gray-900"
                    : "border-gray-200 text-gray-600 hover:border-gray-400 bg-white"
                }`}
              >
                {r === "all" ? "All repos" : repoShort(r)}
              </button>
            ))}
          </div>
        </div>

        {error && <p className="text-sm text-red-600 mb-4">{error}</p>}

        {loading ? (
          <div className="text-center py-16 text-gray-400">Loading deployments…</div>
        ) : Object.keys(grouped).length === 0 ? (
          <div className="text-center py-16 text-gray-400">No deployments found.</div>
        ) : (
          <div className="space-y-4">
            {Object.entries(grouped).map(([repo, deps]) => (
              <div key={repo} className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
                <div className="px-4 py-3 border-b border-gray-100 bg-gray-50 flex items-center gap-2">
                  <span className="text-sm font-semibold text-gray-800">{repoShort(repo)}</span>
                  <span className="text-xs text-gray-400">{repo}</span>
                </div>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-xs text-gray-400 border-b border-gray-100">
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
                      <tr key={i} className="border-b border-gray-50 last:border-0 hover:bg-gray-50">
                        <td className="px-4 py-2.5">
                          <span className="text-xs font-medium bg-purple-50 text-purple-700 px-2 py-0.5 rounded">
                            {d.environment}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-gray-700 font-mono text-xs">{d.ref}</td>
                        <td className="px-4 py-2.5">
                          <code className="text-xs bg-gray-100 px-1.5 py-0.5 rounded text-gray-600">{d.sha}</code>
                        </td>
                        <td className="px-4 py-2.5">
                          {d.version
                            ? <span className="text-xs font-medium bg-emerald-50 text-emerald-700 px-2 py-0.5 rounded">{d.version}</span>
                            : <span className="text-xs text-gray-300">—</span>
                          }
                        </td>
                        <td className="px-4 py-2.5"><StatusBadge status={d.status} /></td>
                        <td className="px-4 py-2.5 text-xs text-gray-500" title={d.deployedAt}>
                          {timeAgo(d.deployedAt)}
                        </td>
                        <td className="px-4 py-2.5 text-xs text-gray-500">{d.deployedBy}</td>
                        <td className="px-4 py-2.5">
                          {d.environmentUrl && (
                            <a href={d.environmentUrl} target="_blank" rel="noopener noreferrer"
                               className="text-xs text-blue-500 hover:underline">↗</a>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
