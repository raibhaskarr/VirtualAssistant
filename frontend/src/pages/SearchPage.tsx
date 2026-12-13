import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, clearToken, getStoredUser, type SearchHit } from "../api";

export default function SearchPage() {
  const navigate = useNavigate();
  const user = getStoredUser();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searched, setSearched] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!query.trim()) return;
    setLoading(true);
    setError("");
    setHits([]);
    setSearched(false);
    setExpanded(null);
    try {
      const result = await api.search(query);
      setHits(result.hits);
      setSearched(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  function handleLogout() {
    clearToken();
    navigate("/login", { replace: true });
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <nav className="bg-white border-b border-gray-200 px-4 py-3 flex items-center justify-between">
        <span className="font-semibold text-gray-900">virtualAssistant</span>
        <div className="flex items-center gap-4 text-sm">
          <Link to="/" className="text-gray-500 hover:text-gray-900">Capture</Link>
          <span className="font-medium text-blue-600">Search</span>
          <Link to="/tickets" className="text-gray-500 hover:text-gray-900">Tickets</Link>
          <Link to="/signals" className="text-gray-500 hover:text-gray-900">Signals</Link>
          <Link to="/deployments" className="text-gray-500 hover:text-gray-900">Deployments</Link>
          <span className="text-gray-400">|</span>
          <span className="text-gray-500">{user?.email}</span>
          <button onClick={handleLogout} className="text-gray-400 hover:text-gray-700">Sign out</button>
        </div>
      </nav>

      <div className="max-w-2xl mx-auto px-4 py-8 space-y-6">
        <form onSubmit={handleSubmit} className="flex gap-2">
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search your knowledge base…"
            autoFocus
            className="flex-1 border border-gray-300 rounded-lg px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <button
            type="submit"
            disabled={loading || !query.trim()}
            className="bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white font-medium rounded-lg px-4 py-2.5 text-sm transition-colors"
          >
            {loading ? "…" : "Search"}
          </button>
        </form>

        {error && <p className="text-sm text-red-600">{error}</p>}

        {searched && hits.length === 0 && (
          <p className="text-sm text-gray-500 text-center py-8">No results for "{query}"</p>
        )}

        {hits.length > 0 && (
          <ul className="space-y-3">
            {hits.map((hit) => {
              const isOpen = expanded === hit.chunk.id;
              return (
                <li
                  key={hit.chunk.id}
                  className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden"
                >
                  <button
                    onClick={() => setExpanded(isOpen ? null : hit.chunk.id)}
                    className="w-full text-left px-4 pt-3 pb-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-sm font-medium text-gray-900">
                        {hit.entry.title ?? <span className="italic text-gray-400">Untitled</span>}
                      </span>
                      <span className="text-xs text-gray-400 shrink-0 mt-0.5">
                        {(hit.score * 100).toFixed(1)}% match
                      </span>
                    </div>
                    <p className="text-xs text-gray-500 mt-1 line-clamp-2 text-left">{hit.chunk.text}</p>
                    <div className="flex items-center gap-2 mt-2 flex-wrap">
                      <span className="text-xs bg-gray-100 text-gray-600 rounded px-2 py-0.5">{hit.entry.source}</span>
                      {hit.entry.tags.map((t) => (
                        <span key={t} className="text-xs bg-blue-50 text-blue-700 rounded px-2 py-0.5">{t}</span>
                      ))}
                      <span className="text-xs text-gray-400 ml-auto">
                        {new Date(hit.entry.createdAt).toLocaleDateString()}
                      </span>
                    </div>
                  </button>

                  {isOpen && (
                    <div className="border-t border-gray-100 px-4 py-3 bg-gray-50">
                      <p className="text-xs font-medium text-gray-500 uppercase mb-2">Full entry</p>
                      <p className="text-sm text-gray-800 whitespace-pre-wrap">{hit.entry.text}</p>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
