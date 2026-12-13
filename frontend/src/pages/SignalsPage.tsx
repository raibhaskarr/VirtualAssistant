import { useState, useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, clearToken, getStoredUser, type Signal } from "../api";

function ConfidenceBadge({ value }: { value: number }) {
  const pct = Math.round(value * 100);
  const color = pct >= 80 ? "bg-green-100 text-green-700" : pct >= 65 ? "bg-yellow-100 text-yellow-700" : "bg-gray-100 text-gray-500";
  return <span className={`text-xs font-medium px-2 py-0.5 rounded ${color}`}>{pct}% conf</span>;
}

function UrgencyBar({ value }: { value: number }) {
  const pct = Math.round(value * 100);
  const color = pct >= 70 ? "bg-red-400" : pct >= 40 ? "bg-orange-400" : "bg-blue-300";
  return (
    <div className="flex items-center gap-1.5">
      <div className="w-16 h-1.5 bg-gray-200 rounded-full overflow-hidden">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="text-xs text-gray-400">{pct}%</span>
    </div>
  );
}

function SourceTag({ tag }: { tag: string }) {
  const colors: Record<string, string> = {
    github: "bg-gray-800 text-white",
    teams: "bg-purple-100 text-purple-700",
    email: "bg-blue-100 text-blue-700",
  };
  return <span className={`text-xs px-2 py-0.5 rounded font-medium ${colors[tag] ?? "bg-gray-100 text-gray-600"}`}>{tag}</span>;
}

export default function SignalsPage() {
  const navigate = useNavigate();
  const user = getStoredUser();
  const [signals, setSignals] = useState<Signal[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<"all" | "unprocessed" | "processed">("all");
  const [expanded, setExpanded] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    const processed = filter === "all" ? undefined : filter === "processed";
    api.listSignals({ processed, limit: 500 })
      .then((r) => { setSignals(r.signals); setError(""); })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  }, [filter]);

  function handleLogout() {
    clearToken();
    navigate("/login", { replace: true });
  }

  const sourceTag = (s: Signal) => s.entry?.tags.find((t) => ["github", "teams", "email"].includes(t)) ?? "unknown";

  return (
    <div className="min-h-screen bg-gray-50">
      <nav className="bg-white border-b border-gray-200 px-4 py-3 flex items-center justify-between">
        <span className="font-semibold text-gray-900">virtualAssistant</span>
        <div className="flex items-center gap-4 text-sm">
          <Link to="/" className="text-gray-500 hover:text-gray-900">Capture</Link>
          <Link to="/search" className="text-gray-500 hover:text-gray-900">Search</Link>
          <Link to="/tickets" className="text-gray-500 hover:text-gray-900">Tickets</Link>
          <span className="font-medium text-blue-600">Signals</span>
          <span className="text-gray-400">|</span>
          <span className="text-gray-500">{user?.email}</span>
          <button onClick={handleLogout} className="text-gray-400 hover:text-gray-700">Sign out</button>
        </div>
      </nav>

      <div className="max-w-4xl mx-auto px-4 py-8">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-xl font-semibold text-gray-900">Signals</h1>
            <p className="text-sm text-gray-500 mt-0.5">{signals.length} signals detected from your knowledge base</p>
          </div>
          <div className="flex gap-1 bg-gray-100 rounded-lg p-1 text-sm">
            {(["all", "unprocessed", "processed"] as const).map((f) => (
              <button
                key={f}
                onClick={() => setFilter(f)}
                className={`px-3 py-1.5 rounded-md font-medium transition-colors ${filter === f ? "bg-white shadow-sm text-gray-900" : "text-gray-500 hover:text-gray-700"}`}
              >
                {f === "all" ? "All" : f === "unprocessed" ? "Active" : "Processed"}
              </button>
            ))}
          </div>
        </div>

        {error && <p className="text-sm text-red-600 mb-4">{error}</p>}

        {loading ? (
          <div className="text-center py-16 text-gray-400">Loading signals…</div>
        ) : signals.length === 0 ? (
          <div className="text-center py-16 text-gray-400">No signals found.</div>
        ) : (
          <div className="space-y-2">
            {signals.map((sig) => {
              const summary = typeof sig.metadata?.summary === "string" ? sig.metadata.summary : null;
              const isOpen = expanded === sig.id;
              const src = sourceTag(sig);
              return (
                <div key={sig.id} className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
                  <button
                    onClick={() => setExpanded(isOpen ? null : sig.id)}
                    className="w-full text-left px-4 py-3"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-medium text-gray-900">{sig.topic}</span>
                          {!sig.processed && (
                            <span className="text-xs bg-orange-100 text-orange-700 px-2 py-0.5 rounded font-medium">active</span>
                          )}
                        </div>
                        {summary && (
                          <p className="text-xs text-gray-500 mt-1 line-clamp-2 text-left">{summary}</p>
                        )}
                      </div>
                      <div className="flex items-center gap-2 shrink-0 mt-0.5">
                        <ConfidenceBadge value={sig.confidence} />
                        <span className="text-xs text-gray-400">{new Date(String(sig.metadata.messageDate ?? sig.metadata.mergedAt ?? sig.metadata.authorDate ?? sig.createdAt)).toLocaleDateString()}</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-3 mt-2">
                      <SourceTag tag={src} />
                      <div className="flex items-center gap-1">
                        <span className="text-xs text-gray-400">urgency</span>
                        <UrgencyBar value={sig.urgency} />
                      </div>
                    </div>
                  </button>

                  {isOpen && (
                    <div className="border-t border-gray-100 px-4 py-3 bg-gray-50 space-y-2">
                      {summary && (
                        <>
                          <p className="text-xs font-medium text-gray-500 uppercase">Summary</p>
                          <p className="text-sm text-gray-800">{summary}</p>
                        </>
                      )}
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500">
                        {!!sig.metadata.repo && <span><span className="font-medium">Repo:</span> {String(sig.metadata.repo)}</span>}
                        {!!sig.metadata.author && <span><span className="font-medium">Author:</span> {String(sig.metadata.author)}</span>}
                        {!!(sig.metadata.mergedAt ?? sig.metadata.authorDate ?? sig.metadata.messageDate) && (
                          <span><span className="font-medium">Date:</span> {new Date(String(sig.metadata.mergedAt ?? sig.metadata.authorDate ?? sig.metadata.messageDate)).toLocaleDateString()}</span>
                        )}
                        {!!sig.metadata.chatLabel && <span><span className="font-medium">Chat:</span> {String(sig.metadata.chatLabel)}</span>}
                        {!!sig.metadata.from && <span><span className="font-medium">From:</span> {String(sig.metadata.from)}</span>}
                        {!!sig.metadata.subject && <span><span className="font-medium">Subject:</span> {String(sig.metadata.subject)}</span>}
                        {!!sig.entry?.title && <span><span className="font-medium">Entry:</span> {sig.entry.title}</span>}
                      </div>
                      {!!(sig.metadata.prUrl ?? sig.metadata.url) && (
                        <div className="text-xs">
                          <a
                            href={String(sig.metadata.prUrl ?? sig.metadata.url)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-blue-500 hover:text-blue-700 hover:underline"
                          >
                            {sig.metadata.prUrl ? `View PR #${String(sig.metadata.prNumber ?? "")}` : `View commit ${String(sig.metadata.sha ?? "").slice(0, 7)}`} →
                          </a>
                        </div>
                      )}
                      {sig.entry?.tags.length ? (
                        <div className="flex gap-1 flex-wrap">
                          {sig.entry.tags.map((t) => (
                            <span key={t} className="text-xs bg-blue-50 text-blue-600 px-2 py-0.5 rounded">{t}</span>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
