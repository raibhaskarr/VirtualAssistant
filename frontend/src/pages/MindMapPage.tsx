import { useState, useEffect, useCallback } from "react";
import { api, type MindMapData, type MindMapEntry, type MindMapTopic } from "../api";
import { cn } from "../lib/utils";
import {
  RefreshCw, Search, Tag, Calendar, Zap, Circle, ChevronRight,
  ChevronDown, ExternalLink,
} from "lucide-react";

// ── Helpers ───────────────────────────────────────────────────────────────────

const TOPIC_COLORS = [
  "#6366f1", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6",
  "#06b6d4", "#84cc16", "#f97316", "#ec4899", "#14b8a6",
  "#a855f7", "#22c55e", "#fb923c", "#e11d48", "#0ea5e9",
];
function topicColor(i: number) { return TOPIC_COLORS[i % TOPIC_COLORS.length] ?? "#6366f1"; }

const SOURCE_COLORS: Record<string, string> = {
  WEB: "bg-indigo-50 text-indigo-700 border-indigo-200",
  MCP: "bg-emerald-50 text-emerald-700 border-emerald-200",
  API: "bg-amber-50 text-amber-700 border-amber-200",
  CLI: "bg-purple-50 text-purple-700 border-purple-200",
};

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

// ── Entry card ────────────────────────────────────────────────────────────────

function EntryCard({ entry, search }: { entry: MindMapEntry; search: string }) {
  const [expanded, setExpanded] = useState(false);

  const sourceClass = SOURCE_COLORS[entry.source] ?? "bg-zinc-50 text-zinc-600 border-zinc-200";
  const matchesSearch = !search || [entry.title, entry.text, ...entry.tags]
    .some((s) => s?.toLowerCase().includes(search.toLowerCase()));

  if (!matchesSearch) return null;

  return (
    <div
      className="border border-zinc-200 rounded-xl bg-white hover:border-zinc-300 transition-colors cursor-pointer"
      onClick={() => setExpanded((e) => !e)}
    >
      <div className="px-4 py-3 space-y-2">
        {/* Title row */}
        <div className="flex items-start gap-2">
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-zinc-800 leading-snug">
              {entry.title ?? entry.text.slice(0, 80)}
            </p>
            {!expanded && entry.title && (
              <p className="text-xs text-zinc-500 mt-0.5 line-clamp-2 leading-relaxed">
                {entry.text}
              </p>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <span className={cn("inline-flex items-center text-xs px-1.5 py-0.5 rounded border font-medium", sourceClass)}>
              {entry.source}
            </span>
            {expanded ? <ChevronDown size={12} className="text-zinc-400" /> : <ChevronRight size={12} className="text-zinc-400" />}
          </div>
        </div>

        {/* Expanded text */}
        {expanded && (
          <div className="bg-zinc-50 border border-zinc-100 rounded-lg px-3 py-2.5">
            <p className="text-xs text-zinc-700 leading-relaxed whitespace-pre-wrap">{entry.text}</p>
          </div>
        )}

        {/* Confidence bar */}
        {entry.confidence > 0 && (
          <div className="space-y-0.5">
            <div className="flex items-center gap-1.5 text-xs text-zinc-400">
              <Zap size={9} className="text-amber-400" />
              <span>Signal confidence</span>
              <span className="ml-auto font-medium text-zinc-600">{(entry.confidence * 100).toFixed(0)}%</span>
            </div>
            <div className="h-1 w-full bg-zinc-100 rounded-full overflow-hidden">
              <div
                className="h-full rounded-full"
                style={{ width: `${entry.confidence * 100}%`, background: entry.confidence > 0.7 ? "#10b981" : entry.confidence > 0.4 ? "#f59e0b" : "#ef4444" }}
              />
            </div>
          </div>
        )}

        {/* Footer row */}
        <div className="flex items-center gap-2 flex-wrap">
          {entry.tags.map((t) => (
            <span key={t} className="inline-flex items-center gap-0.5 text-xs text-zinc-500 bg-zinc-100 px-1.5 py-0.5 rounded-full">
              <Tag size={9} /> {t}
            </span>
          ))}
          <span className="ml-auto text-xs text-zinc-400 flex items-center gap-1 shrink-0">
            <Calendar size={9} /> {timeAgo(entry.createdAt)}
          </span>
          {expanded && (
            <a
              href={`/search?q=${encodeURIComponent(entry.title ?? entry.text.slice(0, 60))}`}
              onClick={(e) => e.stopPropagation()}
              className="text-xs text-indigo-600 hover:text-indigo-800 flex items-center gap-0.5 shrink-0"
            >
              <Search size={9} /> Search similar <ExternalLink size={9} />
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Topic sidebar item ────────────────────────────────────────────────────────

function TopicItem({
  topic, colorIndex, selected, onClick,
}: {
  topic: MindMapTopic; colorIndex: number; selected: boolean; onClick: () => void;
}) {
  const color = topicColor(colorIndex);
  const avgConf = topic.entries.length
    ? topic.entries.reduce((s, e) => s + e.confidence, 0) / topic.entries.length
    : 0;

  return (
    <button
      onClick={onClick}
      className={cn(
        "w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-left transition-colors",
        selected ? "bg-indigo-50 text-indigo-900" : "hover:bg-zinc-100 text-zinc-700"
      )}
    >
      <Circle size={10} style={{ color, fill: color }} className="shrink-0" />
      <span className="flex-1 text-sm truncate font-medium">{topic.name}</span>
      <span className="text-xs text-zinc-400 shrink-0">{topic.entryCount}</span>
      {avgConf > 0 && (
        <div className="w-10 h-1 bg-zinc-200 rounded-full overflow-hidden shrink-0">
          <div className="h-full rounded-full" style={{ width: `${avgConf * 100}%`, background: color }} />
        </div>
      )}
    </button>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function MindMapPage() {
  const [data, setData] = useState<MindMapData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedTopic, setSelectedTopic] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const d = await api.getMindMapData();
      setData(d);
      if (!selectedTopic && d.topics.length > 0) setSelectedTopic(d.topics[0].name);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load");
    } finally { setLoading(false); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { load(); }, [load]);

  // Build full topic list (including uncategorized)
  const allTopics: MindMapTopic[] = data
    ? [
        ...data.topics,
        ...(data.uncategorized.entryCount > 0
          ? [{ name: "Uncategorized", entryCount: data.uncategorized.entryCount, entries: data.uncategorized.entries }]
          : []),
      ]
    : [];

  const activeTopic = allTopics.find((t) => t.name === selectedTopic) ?? allTopics[0] ?? null;
  const activeColorIndex = allTopics.findIndex((t) => t.name === activeTopic?.name);

  const filteredEntries = activeTopic?.entries.filter((e) =>
    !search || [e.title, e.text, ...e.tags].some((s) => s?.toLowerCase().includes(search.toLowerCase()))
  ) ?? [];

  if (loading) return (
    <div className="flex items-center justify-center h-full bg-zinc-50">
      <RefreshCw size={20} className="text-zinc-300 animate-spin" />
    </div>
  );

  if (error) return (
    <div className="flex items-center justify-center h-full bg-zinc-50">
      <div className="text-center space-y-2">
        <p className="text-sm text-red-500">{error}</p>
        <button onClick={load} className="text-xs text-zinc-500 underline hover:text-zinc-700">Retry</button>
      </div>
    </div>
  );

  return (
    <div className="flex h-full overflow-hidden bg-zinc-50">

      {/* ── Left sidebar: topic list ──────────────────────────────────── */}
      <aside className="w-60 shrink-0 border-r border-zinc-200 bg-white flex flex-col">
        <div className="px-4 py-4 border-b border-zinc-100">
          <div className="flex items-center justify-between mb-0.5">
            <h2 className="text-sm font-semibold text-zinc-800">Knowledge Base</h2>
            <button onClick={load} className="text-zinc-400 hover:text-zinc-700 transition-colors">
              <RefreshCw size={13} />
            </button>
          </div>
          <p className="text-xs text-zinc-400">{data?.totalEntries ?? 0} entries · {allTopics.length} topics</p>
        </div>

        <nav className="flex-1 overflow-y-auto py-2 px-2 space-y-0.5">
          {allTopics.map((topic, i) => (
            <TopicItem
              key={topic.name}
              topic={topic}
              colorIndex={i}
              selected={selectedTopic === topic.name}
              onClick={() => { setSelectedTopic(topic.name); setSearch(""); }}
            />
          ))}
        </nav>
      </aside>

      {/* ── Right panel: entries for selected topic ───────────────────── */}
      <main className="flex-1 overflow-hidden flex flex-col min-w-0">
        {activeTopic ? (
          <>
            {/* Header */}
            <div className="px-6 py-4 border-b border-zinc-200 bg-white shrink-0 flex items-center gap-4">
              <div className="flex items-center gap-2 flex-1 min-w-0">
                <Circle
                  size={12}
                  style={{ color: topicColor(activeColorIndex), fill: topicColor(activeColorIndex) }}
                  className="shrink-0"
                />
                <h1 className="text-base font-semibold text-zinc-800 truncate">{activeTopic.name}</h1>
                <span className="text-sm text-zinc-400 shrink-0">{filteredEntries.length} of {activeTopic.entryCount}</span>
              </div>

              {/* Search within topic */}
              <div className="relative shrink-0 w-56">
                <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400 pointer-events-none" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter entries…"
                  className="w-full pl-8 pr-3 py-1.5 text-sm border border-zinc-200 rounded-lg bg-zinc-50 focus:outline-none focus:ring-2 focus:ring-indigo-300 focus:border-indigo-400"
                />
                {search && (
                  <button onClick={() => setSearch("")} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700">
                    ×
                  </button>
                )}
              </div>
            </div>

            {/* Entry list */}
            <div className="flex-1 overflow-y-auto px-6 py-4">
              {filteredEntries.length === 0 ? (
                <div className="flex items-center justify-center h-32">
                  <p className="text-sm text-zinc-400">{search ? "No entries match your filter." : "No entries in this topic."}</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
                  {filteredEntries.map((entry) => (
                    <EntryCard key={entry.id} entry={entry} search={search} />
                  ))}
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="flex items-center justify-center h-full">
            <p className="text-sm text-zinc-400">Select a topic to view entries.</p>
          </div>
        )}
      </main>
    </div>
  );
}
