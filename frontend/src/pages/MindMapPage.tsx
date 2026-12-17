import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import * as d3 from "d3";
import { api, type MindMapData, type MindMapEntry, type MindMapTopic, type EmbeddingMapData, type EmbeddingPoint } from "../api";
import { cn } from "../lib/utils";
import { RefreshCw, X, Search, Tag, Calendar, Zap, ChevronRight, Circle, Network, ChartScatter } from "lucide-react";

// ── Color palette — one colour per topic (cycles) ─────────────────────────────

const TOPIC_COLORS = [
  "#6366f1", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6",
  "#06b6d4", "#84cc16", "#f97316", "#ec4899", "#14b8a6",
  "#a855f7", "#22c55e", "#fb923c", "#e11d48", "#0ea5e9",
];

function topicColor(index: number): string {
  return TOPIC_COLORS[index % TOPIC_COLORS.length] ?? "#6366f1";
}

const SOURCE_COLORS: Record<string, string> = {
  WEB: "#6366f1", MCP: "#10b981", API: "#f59e0b", CLI: "#8b5cf6",
};

// ── D3 node types ─────────────────────────────────────────────────────────────

interface TopicSimNode extends d3.SimulationNodeDatum {
  id: string;
  kind: "topic";
  topic: MindMapTopic;
  colorIndex: number;
  r: number;
}

interface EntrySimNode extends d3.SimulationNodeDatum {
  id: string;
  kind: "entry";
  entry: MindMapEntry;
  topicColorIndex: number;
  r: number;
}

type SimNode = TopicSimNode | EntrySimNode;

interface SimLink extends d3.SimulationLinkDatum<SimNode> {
  strength: number;
}

// ── Side panel (topic view) ───────────────────────────────────────────────────

function EntryPanel({ entry, onClose }: { entry: MindMapEntry; onClose: () => void }) {
  const sourceColor = SOURCE_COLORS[entry.source] ?? "#6366f1";
  return (
    <div className="absolute top-0 right-0 h-full w-80 bg-white border-l border-zinc-200 shadow-xl flex flex-col z-10">
      <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-100">
        <span className="text-xs font-semibold text-zinc-700 truncate flex-1">{entry.title ?? "Untitled entry"}</span>
        <button onClick={onClose} className="text-zinc-400 hover:text-zinc-700 ml-2 shrink-0"><X size={16} /></button>
      </div>
      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
        <div className="flex flex-wrap gap-1.5">
          <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full font-medium text-white" style={{ background: sourceColor }}>
            {entry.source}
          </span>
          {entry.tags.map((t) => (
            <span key={t} className="inline-flex items-center gap-0.5 text-xs px-2 py-0.5 rounded-full bg-zinc-100 text-zinc-600">
              <Tag size={9} /> {t}
            </span>
          ))}
        </div>

        {entry.confidence > 0 && (
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 text-xs text-zinc-500">
              <Zap size={11} className="text-amber-500" />
              <span>Confidence</span>
              <span className="font-medium text-zinc-700">{(entry.confidence * 100).toFixed(0)}%</span>
            </div>
            <div className="h-1.5 w-full bg-zinc-100 rounded-full overflow-hidden">
              <div className="h-full bg-indigo-500 rounded-full" style={{ width: `${entry.confidence * 100}%` }} />
            </div>
          </div>
        )}

        <div className="text-xs text-zinc-400 flex items-center gap-1">
          <Calendar size={10} /> {new Date(entry.createdAt).toLocaleDateString()}
        </div>

        <div className="bg-zinc-50 border border-zinc-100 rounded-lg px-3 py-2.5">
          <p className="text-xs text-zinc-700 leading-relaxed whitespace-pre-wrap">{entry.text}</p>
        </div>

        <a
          href={`/search?q=${encodeURIComponent(entry.title ?? entry.text.slice(0, 80))}`}
          className="flex items-center gap-1.5 text-xs text-indigo-600 hover:text-indigo-800 font-medium"
        >
          <Search size={11} /> Search similar entries <ChevronRight size={11} />
        </a>
      </div>
    </div>
  );
}

// ── Side panel (embedding view) ───────────────────────────────────────────────

function EmbeddingPanel({ point, onClose }: { point: EmbeddingPoint; onClose: () => void }) {
  const sourceColor = point.source ? SOURCE_COLORS[point.source] ?? "#6366f1" : "#6366f1";
  return (
    <div className="absolute top-0 right-0 h-full w-80 bg-white border-l border-zinc-200 shadow-xl flex flex-col z-10">
      <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-100">
        <span className="text-xs font-semibold text-zinc-700 truncate flex-1">{point.title ?? "Untitled entry"}</span>
        <button onClick={onClose} className="text-zinc-400 hover:text-zinc-700 ml-2 shrink-0"><X size={16} /></button>
      </div>
      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
        <div className="flex flex-wrap gap-1.5">
          {point.source && (
            <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full font-medium text-white" style={{ background: sourceColor }}>
              {point.source}
            </span>
          )}
          {point.topic && (
            <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 font-medium">
              {point.topic}
            </span>
          )}
          {point.tags.map((t) => (
            <span key={t} className="inline-flex items-center gap-0.5 text-xs px-2 py-0.5 rounded-full bg-zinc-100 text-zinc-600">
              <Tag size={9} /> {t}
            </span>
          ))}
        </div>

        {point.createdAt && (
          <div className="text-xs text-zinc-400 flex items-center gap-1">
            <Calendar size={10} /> {new Date(point.createdAt).toLocaleDateString()}
          </div>
        )}

        <div className="bg-zinc-50 border border-zinc-100 rounded-lg px-3 py-2.5">
          <p className="text-xs text-zinc-700 leading-relaxed whitespace-pre-wrap">{point.text}</p>
        </div>

        <a
          href={`/search?q=${encodeURIComponent(point.title ?? point.text.slice(0, 80))}`}
          className="flex items-center gap-1.5 text-xs text-indigo-600 hover:text-indigo-800 font-medium"
        >
          <Search size={11} /> Search similar entries <ChevronRight size={11} />
        </a>
      </div>
    </div>
  );
}

// ── Legend (topic view) ───────────────────────────────────────────────────────

function Legend({ topics, expanded, onTopicClick }: {
  topics: MindMapTopic[];
  expanded: string | null;
  onTopicClick: (name: string) => void;
}) {
  return (
    <div className="absolute top-4 left-4 bg-white/90 backdrop-blur-sm border border-zinc-200 rounded-xl p-3 max-h-72 overflow-y-auto w-52 shadow-sm z-10">
      <p className="text-xs font-semibold text-zinc-700 mb-2">Topics</p>
      <div className="space-y-1">
        {topics.map((t, i) => (
          <button
            key={t.name}
            onClick={() => onTopicClick(t.name)}
            className={cn(
              "flex items-center gap-2 w-full text-left px-2 py-1 rounded-lg text-xs transition-colors",
              expanded === t.name ? "bg-indigo-50 text-indigo-700 font-medium" : "text-zinc-600 hover:bg-zinc-50"
            )}
          >
            <Circle size={10} style={{ color: topicColor(i), fill: topicColor(i) }} className="shrink-0" />
            <span className="truncate flex-1">{t.name}</span>
            <span className="text-zinc-400 shrink-0">{t.entryCount}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

// ── Embedding legend ──────────────────────────────────────────────────────────

function EmbeddingLegend({ topics }: { topics: { name: string; count: number; colorIndex: number }[] }) {
  return (
    <div className="absolute top-4 left-4 bg-white/90 backdrop-blur-sm border border-zinc-200 rounded-xl p-3 max-h-72 overflow-y-auto w-52 shadow-sm z-10">
      <p className="text-xs font-semibold text-zinc-700 mb-2">Topics</p>
      <div className="space-y-1">
        {topics.map((t) => (
          <div key={t.name} className="flex items-center gap-2 px-2 py-1 text-xs text-zinc-600">
            <Circle size={10} style={{ color: topicColor(t.colorIndex), fill: topicColor(t.colorIndex) }} className="shrink-0" />
            <span className="truncate flex-1">{t.name}</span>
            <span className="text-zinc-400 shrink-0">{t.count}</span>
          </div>
        ))}
        <div className="flex items-center gap-2 px-2 py-1 text-xs text-zinc-400">
          <Circle size={10} style={{ color: "#71717a", fill: "#71717a" }} className="shrink-0" />
          <span className="truncate flex-1">No topic</span>
        </div>
      </div>
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

type ViewMode = "topics" | "embeddings";

export default function MindMapPage() {
  const svgRef = useRef<SVGSVGElement>(null);
  const simRef = useRef<d3.Simulation<SimNode, SimLink> | null>(null);
  const transformRef = useRef<d3.ZoomTransform>(d3.zoomIdentity);

  // Topic view state
  const [data, setData] = useState<MindMapData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [expandedTopic, setExpandedTopic] = useState<string | null>(null);
  const [selectedEntry, setSelectedEntry] = useState<MindMapEntry | null>(null);
  const [nodes, setNodes] = useState<SimNode[]>([]);
  const [links, setLinks] = useState<SimLink[]>([]);
  const [, setTick] = useState(0);

  // Embedding view state
  const [viewMode, setViewMode] = useState<ViewMode>("topics");
  const [embData, setEmbData] = useState<EmbeddingMapData | null>(null);
  const [embLoading, setEmbLoading] = useState(false);
  const [embError, setEmbError] = useState("");
  const [selectedEmbPoint, setSelectedEmbPoint] = useState<EmbeddingPoint | null>(null);

  const loadTopics = useCallback(async () => {
    setLoading(true); setError("");
    try {
      setData(await api.getMindMapData());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load");
    } finally { setLoading(false); }
  }, []);

  const loadEmbeddings = useCallback(async () => {
    setEmbLoading(true); setEmbError("");
    try {
      setEmbData(await api.getEmbeddingMapData());
    } catch (err) {
      setEmbError(err instanceof Error ? err.message : "Failed to load embeddings");
    } finally { setEmbLoading(false); }
  }, []);

  useEffect(() => { loadTopics(); }, [loadTopics]);

  useEffect(() => {
    if (viewMode === "embeddings" && !embData && !embLoading) loadEmbeddings();
  }, [viewMode, embData, embLoading, loadEmbeddings]);

  // ── Build graph nodes/links whenever data or expandedTopic changes ────────
  useEffect(() => {
    if (!data) return;

    const newNodes: SimNode[] = [];
    const newLinks: SimLink[] = [];

    data.topics.forEach((topic, i) => {
      const radius = Math.max(20, Math.min(50, 10 + topic.entryCount * 1.5));
      const existing = nodes.find((n) => n.kind === "topic" && n.id === `topic:${topic.name}`) as TopicSimNode | undefined;
      newNodes.push({
        id: `topic:${topic.name}`,
        kind: "topic",
        topic,
        colorIndex: i,
        r: radius,
        x: existing?.x,
        y: existing?.y,
      });
    });

    if (data.uncategorized.entryCount > 0) {
      const idx = data.topics.length;
      const existing = nodes.find((n) => n.kind === "topic" && n.id === "topic:__uncategorized") as TopicSimNode | undefined;
      const radius = Math.max(16, Math.min(40, 8 + data.uncategorized.entryCount));
      newNodes.push({
        id: "topic:__uncategorized",
        kind: "topic",
        topic: { name: "Uncategorized", entryCount: data.uncategorized.entryCount, entries: data.uncategorized.entries },
        colorIndex: idx,
        r: radius,
        x: existing?.x,
        y: existing?.y,
      });
    }

    if (expandedTopic) {
      const topicNode = newNodes.find((n) => n.id === `topic:${expandedTopic}`) as TopicSimNode | undefined;
      if (topicNode) {
        topicNode.topic.entries.forEach((entry) => {
          const entryNodeId = `entry:${entry.id}`;
          const existing = nodes.find((n) => n.id === entryNodeId) as EntrySimNode | undefined;
          newNodes.push({
            id: entryNodeId,
            kind: "entry",
            entry,
            topicColorIndex: topicNode.colorIndex,
            r: 7,
            x: existing?.x ?? (topicNode.x ?? 0) + (Math.random() - 0.5) * 60,
            y: existing?.y ?? (topicNode.y ?? 0) + (Math.random() - 0.5) * 60,
          });
          newLinks.push({
            source: `topic:${expandedTopic}`,
            target: entryNodeId,
            strength: 0.3 + entry.confidence * 0.5,
          });
        });
      }
    }

    setNodes(newNodes);
    setLinks(newLinks);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, expandedTopic]);

  // ── D3 force simulation (topic view only) ─────────────────────────────────
  useEffect(() => {
    if (viewMode !== "topics" || nodes.length === 0) return;

    const svg = svgRef.current;
    if (!svg) return;
    const { width, height } = svg.getBoundingClientRect();
    const cx = width / 2 || 600;
    const cy = height / 2 || 400;

    if (simRef.current) simRef.current.stop();

    const sim = d3.forceSimulation<SimNode>(nodes)
      .force("link", d3.forceLink<SimNode, SimLink>(links)
        .id((n) => n.id)
        .distance((l) => {
          const src = l.source as SimNode;
          const tgt = l.target as SimNode;
          if (src.kind === "topic" && tgt.kind === "entry") {
            return 40 + (1 - (tgt as EntrySimNode).entry.confidence) * 80;
          }
          return 150;
        })
        .strength((l) => (l as SimLink).strength ?? 0.3)
      )
      .force("charge", d3.forceManyBody<SimNode>().strength((n) => {
        if (n.kind === "topic") return -300 - (n as TopicSimNode).r * 20;
        return -60;
      }))
      .force("center", d3.forceCenter(cx, cy).strength(0.05))
      .force("collide", d3.forceCollide<SimNode>((n) => (n.kind === "topic" ? (n as TopicSimNode).r + 10 : 12)))
      .alphaDecay(0.03)
      .on("tick", () => setTick((t) => t + 1));

    simRef.current = sim;
    return () => { sim.stop(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes.length, links.length, expandedTopic, viewMode]);

  // ── Zoom / pan ────────────────────────────────────────────────────────────
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;

    const zoom = d3.zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.1, 8])
      .on("zoom", (event: d3.D3ZoomEvent<SVGSVGElement, unknown>) => {
        transformRef.current = event.transform;
        d3.select(svg).select<SVGGElement>("g.zoom-layer").attr("transform", event.transform.toString());
      });

    d3.select(svg).call(zoom);
    return () => { d3.select(svg).on(".zoom", null); };
  }, []);

  const handleTopicClick = useCallback((name: string) => {
    setSelectedEntry(null);
    setExpandedTopic((prev) => (prev === name ? null : name));
  }, []);

  const handleEntryClick = useCallback((entry: MindMapEntry) => {
    setSelectedEntry(entry);
  }, []);

  const makeDrag = useCallback(() => {
    return d3.drag<Element, SimNode>()
      .on("start", (event, d) => {
        if (!event.active && simRef.current) simRef.current.alphaTarget(0.3).restart();
        d.fx = d.x; d.fy = d.y;
      })
      .on("drag", (event, d) => { d.fx = event.x; d.fy = event.y; })
      .on("end", (event, d) => {
        if (!event.active && simRef.current) simRef.current.alphaTarget(0);
        d.fx = null; d.fy = null;
      });
  }, []);

  useEffect(() => {
    if (!svgRef.current || viewMode !== "topics") return;
    // Only attach drag — no data join needed; React sets __data__ separately
    d3.select(svgRef.current)
      .selectAll<Element, SimNode>("circle.node-circle")
      .call(makeDrag() as unknown as (selection: d3.Selection<Element, SimNode, SVGSVGElement, unknown>) => void);
  });

  // ── Embedding scatter plot: scale UMAP → screen ───────────────────────────
  const { scaledEmbPoints, embTopics } = useMemo(() => {
    if (!embData || embData.points.length === 0) return { scaledEmbPoints: [], embTopics: [] };

    const svg = svgRef.current;
    const { width, height } = svg ? svg.getBoundingClientRect() : { width: 1200, height: 800 };
    const pad = 60;

    const xs = embData.points.map((p) => p.x);
    const ys = embData.points.map((p) => p.y);
    const xScale = d3.scaleLinear().domain([Math.min(...xs), Math.max(...xs)]).range([pad, width - pad]);
    const yScale = d3.scaleLinear().domain([Math.min(...ys), Math.max(...ys)]).range([pad, height - pad]);

    // Collect unique topics and assign color indices
    const topicIndexMap = new Map<string, number>();
    const topicCounts = new Map<string, number>();
    for (const p of embData.points) {
      if (p.topic) {
        if (!topicIndexMap.has(p.topic)) topicIndexMap.set(p.topic, topicIndexMap.size);
        topicCounts.set(p.topic, (topicCounts.get(p.topic) ?? 0) + 1);
      }
    }

    const embTopics = [...topicIndexMap.entries()]
      .map(([name, colorIndex]) => ({ name, colorIndex, count: topicCounts.get(name) ?? 0 }))
      .sort((a, b) => b.count - a.count);

    const scaledEmbPoints = embData.points.map((p) => ({
      ...p,
      sx: xScale(p.x),
      sy: yScale(p.y),
      colorIndex: p.topic ? (topicIndexMap.get(p.topic) ?? -1) : -1,
    }));

    return { scaledEmbPoints, embTopics };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embData]);

  const topicsToRender = data ? (data.uncategorized.entryCount > 0
    ? [...data.topics, { name: "Uncategorized", entryCount: data.uncategorized.entryCount, entries: data.uncategorized.entries }]
    : data.topics) : [];

  return (
    <div className="relative flex h-full bg-zinc-950 overflow-hidden">
      {/* View mode toggle */}
      <div className="absolute top-4 right-4 z-20 flex items-center gap-1 bg-white/10 backdrop-blur-sm border border-white/10 rounded-full p-1">
        <button
          onClick={() => { setSelectedEntry(null); setSelectedEmbPoint(null); setViewMode("topics"); }}
          className={cn(
            "flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium transition-colors",
            viewMode === "topics" ? "bg-white text-zinc-900" : "text-zinc-300 hover:text-white"
          )}
        >
          <Network size={12} /> Topics
        </button>
        <button
          onClick={() => { setSelectedEntry(null); setSelectedEmbPoint(null); setViewMode("embeddings"); }}
          className={cn(
            "flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium transition-colors",
            viewMode === "embeddings" ? "bg-white text-zinc-900" : "text-zinc-300 hover:text-white"
          )}
        >
          <ChartScatter size={12} /> Embeddings
        </button>
      </div>

      {/* SVG — always mounted so zoom attaches once on initial render */}
      <svg ref={svgRef} className="flex-1 h-full w-full" style={{ cursor: "grab" }}>
        <g className="zoom-layer">

          {/* ── Topic view ─────────────────────────────────────────────── */}
          {viewMode === "topics" && !loading && !error && (
            <>
              {links.map((link) => {
                const src = typeof link.source === "object" ? link.source as SimNode : null;
                const tgt = typeof link.target === "object" ? link.target as SimNode : null;
                if (src?.x == null || src?.y == null || tgt?.x == null || tgt?.y == null) return null;
                const colorIdx = tgt.kind === "entry" ? (tgt as EntrySimNode).topicColorIndex : 0;
                return (
                  <line
                    key={`${src.id}--${tgt.id}`}
                    x1={src.x} y1={src.y} x2={tgt.x} y2={tgt.y}
                    stroke={topicColor(colorIdx)}
                    strokeOpacity={0.25}
                    strokeWidth={1}
                  />
                );
              })}

              {nodes.map((node) => {
                if (node.x == null || node.y == null) return null;

                if (node.kind === "topic") {
                  const tn = node as TopicSimNode;
                  const color = topicColor(tn.colorIndex);
                  const isExpanded = expandedTopic === tn.topic.name;
                  return (
                    <g key={node.id} transform={`translate(${node.x},${node.y})`}
                      style={{ cursor: "pointer" }}
                      onClick={() => handleTopicClick(tn.topic.name)}>
                      <circle
                        className="node-circle"
                        r={tn.r}
                        fill={color}
                        fillOpacity={isExpanded ? 0.9 : 0.75}
                        stroke={color}
                        strokeWidth={isExpanded ? 2.5 : 1.5}
                        strokeOpacity={isExpanded ? 1 : 0.6}
                      />
                      <text
                        textAnchor="middle"
                        dy="0.35em"
                        fontSize={Math.max(8, Math.min(12, tn.r * 0.5))}
                        fill="white"
                        fontWeight="600"
                        style={{ pointerEvents: "none", userSelect: "none" }}
                      >
                        {tn.topic.name.length > 14 ? tn.topic.name.slice(0, 12) + "…" : tn.topic.name}
                      </text>
                      <text
                        textAnchor="middle"
                        dy={tn.r + 14}
                        fontSize={9}
                        fill={color}
                        fillOpacity={0.8}
                        style={{ pointerEvents: "none", userSelect: "none" }}
                      >
                        {tn.topic.entryCount} {isExpanded ? "▾" : "▸"}
                      </text>
                    </g>
                  );
                }

                const en = node as EntrySimNode;
                const color = topicColor(en.topicColorIndex);
                const isSelected = selectedEntry?.id === en.entry.id;
                return (
                  <g key={node.id} transform={`translate(${node.x},${node.y})`}
                    style={{ cursor: "pointer" }}
                    onClick={() => handleEntryClick(en.entry)}>
                    <circle
                      className="node-circle"
                      r={isSelected ? en.r + 3 : en.r}
                      fill={isSelected ? color : "white"}
                      fillOpacity={isSelected ? 1 : 0.85}
                      stroke={color}
                      strokeWidth={isSelected ? 2 : 1}
                    />
                    {isSelected && (
                      <text textAnchor="middle" dy={en.r + 12} fontSize={8} fill="white" fillOpacity={0.7}
                        style={{ pointerEvents: "none", userSelect: "none" }}>
                        {(en.entry.title ?? en.entry.text).slice(0, 20)}
                      </text>
                    )}
                  </g>
                );
              })}
            </>
          )}

          {/* ── Embedding scatter plot ──────────────────────────────────── */}
          {viewMode === "embeddings" && scaledEmbPoints.map((p) => {
            const color = p.colorIndex >= 0 ? topicColor(p.colorIndex) : "#71717a";
            const isSelected = selectedEmbPoint?.id === p.id;
            return (
              <g key={p.id}
                transform={`translate(${p.sx},${p.sy})`}
                style={{ cursor: "pointer" }}
                onClick={() => setSelectedEmbPoint(isSelected ? null : p)}>
                <circle
                  r={isSelected ? 7 : 5}
                  fill={color}
                  fillOpacity={isSelected ? 1 : 0.7}
                  stroke={isSelected ? "white" : color}
                  strokeWidth={isSelected ? 1.5 : 0}
                />
                {isSelected && (
                  <text textAnchor="middle" dy={-10} fontSize={9} fill="white" fillOpacity={0.9}
                    style={{ pointerEvents: "none", userSelect: "none" }}>
                    {(p.title ?? p.text).slice(0, 24)}
                  </text>
                )}
              </g>
            );
          })}
        </g>
      </svg>

      {/* Topic loading / error overlays */}
      {viewMode === "topics" && loading && (
        <div className="absolute inset-0 flex items-center justify-center">
          <RefreshCw size={22} className="text-zinc-300 animate-spin" />
        </div>
      )}
      {viewMode === "topics" && error && (
        <div className="absolute inset-0 flex items-center justify-center">
          <p className="text-sm text-red-400">{error}</p>
        </div>
      )}

      {/* Embedding loading overlay */}
      {viewMode === "embeddings" && embLoading && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-zinc-950/80">
          <RefreshCw size={22} className="text-indigo-400 animate-spin" />
          <p className="text-xs text-zinc-400">Running UMAP on embeddings…</p>
        </div>
      )}

      {viewMode === "embeddings" && embError && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3">
          <p className="text-sm text-red-400">{embError}</p>
          <button onClick={loadEmbeddings} className="text-xs text-zinc-400 hover:text-white underline">Retry</button>
        </div>
      )}

      {/* Legend */}
      {viewMode === "topics" && data && (
        <Legend
          topics={topicsToRender}
          expanded={expandedTopic}
          onTopicClick={handleTopicClick}
        />
      )}
      {viewMode === "embeddings" && embTopics.length > 0 && (
        <EmbeddingLegend topics={embTopics} />
      )}

      {/* Stats bar */}
      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 bg-white/10 backdrop-blur-sm border border-white/10 rounded-full px-4 py-1.5 flex items-center gap-4 text-xs text-zinc-300">
        {viewMode === "topics" ? (
          <>
            <span>{data?.totalEntries ?? 0} entries</span>
            <span>·</span>
            <span>{data?.topics.length ?? 0} topics</span>
            {expandedTopic && <>
              <span>·</span>
              <span className="text-indigo-300">Showing: {expandedTopic}</span>
              <button onClick={() => setExpandedTopic(null)} className="text-zinc-400 hover:text-white ml-1"><X size={11} /></button>
            </>}
            <button onClick={loadTopics} className="text-zinc-400 hover:text-white ml-1">
              <RefreshCw size={11} />
            </button>
          </>
        ) : (
          <>
            <span>{embData?.points.length ?? 0} entries</span>
            <span>·</span>
            <span>{embTopics.length} topics</span>
            <span>·</span>
            <span className="text-indigo-300">UMAP projection</span>
            <button onClick={loadEmbeddings} className="text-zinc-400 hover:text-white ml-1">
              <RefreshCw size={11} />
            </button>
          </>
        )}
      </div>

      {/* Detail panels */}
      {viewMode === "topics" && selectedEntry && (
        <EntryPanel entry={selectedEntry} onClose={() => setSelectedEntry(null)} />
      )}
      {viewMode === "embeddings" && selectedEmbPoint && (
        <EmbeddingPanel point={selectedEmbPoint} onClose={() => setSelectedEmbPoint(null)} />
      )}
    </div>
  );
}
