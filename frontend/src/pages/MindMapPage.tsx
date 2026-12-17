import { useState, useEffect, useRef, useCallback } from "react";
import * as d3 from "d3";
import { api, type MindMapData, type MindMapEntry, type MindMapTopic } from "../api";
import { cn } from "../lib/utils";
import { RefreshCw, X, Search, Tag, Calendar, Zap, ChevronRight, Circle } from "lucide-react";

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

// ── Side panel ────────────────────────────────────────────────────────────────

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

// ── Legend ────────────────────────────────────────────────────────────────────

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

// ── Main page ─────────────────────────────────────────────────────────────────

export default function MindMapPage() {
  const svgRef = useRef<SVGSVGElement>(null);
  const simRef = useRef<d3.Simulation<SimNode, SimLink> | null>(null);
  const transformRef = useRef<d3.ZoomTransform>(d3.zoomIdentity);

  const [data, setData] = useState<MindMapData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [expandedTopic, setExpandedTopic] = useState<string | null>(null);
  const [selectedEntry, setSelectedEntry] = useState<MindMapEntry | null>(null);
  const [nodes, setNodes] = useState<SimNode[]>([]);
  const [links, setLinks] = useState<SimLink[]>([]);
  const [, setTick] = useState(0); // forces re-render on simulation tick

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const d = await api.getMindMapData();
      setData(d);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load");
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  // ── Build graph nodes/links whenever data or expandedTopic changes ────────
  useEffect(() => {
    if (!data) return;

    const newNodes: SimNode[] = [];
    const newLinks: SimLink[] = [];

    // All topics have topic nodes
    data.topics.forEach((topic, i) => {
      const radius = Math.max(20, Math.min(50, 10 + topic.entryCount * 1.5));
      const existing = nodes.find((n) => n.kind === "topic" && n.id === `topic:${topic.name}`) as TopicSimNode | undefined;
      newNodes.push({
        id: `topic:${topic.name}`,
        kind: "topic",
        topic,
        colorIndex: i,
        r: radius,
        // preserve position if already placed
        x: existing?.x,
        y: existing?.y,
      });
    });

    // If uncategorized entries exist, add an "uncategorized" topic node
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

    // If a topic is expanded, add entry nodes for it
    if (expandedTopic) {
      const topicNode = newNodes.find((n) => n.id === `topic:${expandedTopic}`) as TopicSimNode | undefined;
      if (topicNode) {
        const entriesForTopic = topicNode.topic.entries;
        entriesForTopic.forEach((entry) => {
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

  // ── D3 force simulation ───────────────────────────────────────────────────
  useEffect(() => {
    if (nodes.length === 0) return;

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
            const dist = 40 + (1 - (tgt as EntrySimNode).entry.confidence) * 80;
            return dist;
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
  }, [nodes.length, links.length, expandedTopic]);

  // ── Zoom / pan setup ──────────────────────────────────────────────────────
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;

    const zoom = d3.zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.2, 4])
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

  // drag for topic nodes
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

  // Apply drag to topic nodes via ref callback
  useEffect(() => {
    if (!svgRef.current) return;
    d3.select(svgRef.current)
      .selectAll<Element, SimNode>("circle.node-circle")
      .data(nodes, (d) => d.id)
      .call(makeDrag() as unknown as (selection: d3.Selection<Element, SimNode, SVGSVGElement, unknown>) => void);
  });

  if (loading) return (
    <div className="flex items-center justify-center h-full">
      <RefreshCw size={22} className="text-zinc-300 animate-spin" />
    </div>
  );

  if (error) return (
    <div className="flex items-center justify-center h-full">
      <p className="text-sm text-red-500">{error}</p>
    </div>
  );

  const topicsToRender = data ? (data.uncategorized.entryCount > 0
    ? [...data.topics, { name: "Uncategorized", entryCount: data.uncategorized.entryCount, entries: data.uncategorized.entries }]
    : data.topics) : [];

  return (
    <div className="relative flex h-full bg-zinc-950 overflow-hidden">
      {/* SVG canvas */}
      <svg ref={svgRef} className="flex-1 h-full w-full" style={{ cursor: "grab" }}>
        <g className="zoom-layer">
          {/* Links */}
          {links.map((link) => {
            const src = typeof link.source === "object" ? link.source as SimNode : null;
            const tgt = typeof link.target === "object" ? link.target as SimNode : null;
            if (!src?.x || !src?.y || !tgt?.x || !tgt?.y) return null;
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

          {/* Nodes */}
          {nodes.map((node) => {
            if (!node.x || !node.y) return null;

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

            // Entry node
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
        </g>
      </svg>

      {/* Legend */}
      <Legend
        topics={topicsToRender}
        expanded={expandedTopic}
        onTopicClick={handleTopicClick}
      />

      {/* Stats bar */}
      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 bg-white/10 backdrop-blur-sm border border-white/10 rounded-full px-4 py-1.5 flex items-center gap-4 text-xs text-zinc-300">
        <span>{data?.totalEntries ?? 0} entries</span>
        <span>·</span>
        <span>{data?.topics.length ?? 0} topics</span>
        {expandedTopic && <>
          <span>·</span>
          <span className="text-indigo-300">Showing: {expandedTopic}</span>
          <button onClick={() => setExpandedTopic(null)} className="text-zinc-400 hover:text-white ml-1"><X size={11} /></button>
        </>}
        <button onClick={load} className="text-zinc-400 hover:text-white ml-1">
          <RefreshCw size={11} />
        </button>
      </div>

      {/* Entry detail panel */}
      {selectedEntry && (
        <EntryPanel entry={selectedEntry} onClose={() => setSelectedEntry(null)} />
      )}
    </div>
  );
}
