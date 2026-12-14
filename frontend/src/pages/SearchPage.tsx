import { useState, type FormEvent } from "react";
import { api, type SearchHit } from "../api";
import { Search, ChevronDown, ChevronUp } from "lucide-react";

export default function SearchPage() {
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

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="bg-white border-b border-zinc-200 px-6 py-4 shrink-0">
        <h1 className="text-lg font-semibold text-zinc-900">Search</h1>
        <p className="text-xs text-zinc-400">Semantic search across your knowledge base</p>
      </div>

      <div className="flex-1 overflow-y-auto">
        <div className="max-w-2xl mx-auto px-6 py-6 space-y-6">
          <form onSubmit={handleSubmit} className="flex gap-2">
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search your knowledge base…"
              autoFocus
              className="flex-1 border border-zinc-200 rounded-lg px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-300 bg-white"
            />
            <button
              type="submit"
              disabled={loading || !query.trim()}
              className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white font-medium rounded-lg px-4 py-2.5 text-sm transition-colors"
            >
              <Search size={14} /> {loading ? "…" : "Search"}
            </button>
          </form>

          {error && <p className="text-sm text-red-600">{error}</p>}

          {searched && hits.length === 0 && (
            <p className="text-sm text-zinc-500 text-center py-8">No results for "{query}"</p>
          )}

          {hits.length > 0 && (
            <div className="space-y-2">
              {hits.map((hit) => {
                const isOpen = expanded === hit.chunk.id;
                return (
                  <div key={hit.chunk.id} className="bg-white rounded-xl border border-zinc-200 shadow-sm overflow-hidden">
                    <button onClick={() => setExpanded(isOpen ? null : hit.chunk.id)} className="w-full text-left px-4 pt-3 pb-2 hover:bg-zinc-50 transition-colors">
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-sm font-medium text-zinc-900">
                          {hit.entry.title ?? <span className="italic text-zinc-400">Untitled</span>}
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="text-xs text-zinc-400">{(hit.score * 100).toFixed(0)}% match</span>
                          {isOpen ? <ChevronUp size={13} className="text-zinc-400" /> : <ChevronDown size={13} className="text-zinc-400" />}
                        </div>
                      </div>
                      <p className="text-xs text-zinc-500 mt-1 line-clamp-2 text-left">{hit.chunk.text}</p>
                      <div className="flex items-center gap-2 mt-2 flex-wrap">
                        <span className="text-xs bg-zinc-100 text-zinc-600 rounded-full px-2 py-0.5">{hit.entry.source}</span>
                        {hit.entry.tags.map((t) => (
                          <span key={t} className="text-xs bg-indigo-50 text-indigo-700 rounded-full px-2 py-0.5">{t}</span>
                        ))}
                        <span className="text-xs text-zinc-400 ml-auto">{new Date(hit.entry.createdAt).toLocaleDateString()}</span>
                      </div>
                    </button>
                    {isOpen && (
                      <div className="border-t border-zinc-100 px-4 py-3 bg-zinc-50">
                        <p className="text-xs font-medium text-zinc-400 uppercase tracking-wide mb-2">Full entry</p>
                        <p className="text-sm text-zinc-800 whitespace-pre-wrap leading-relaxed">{hit.entry.text}</p>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
