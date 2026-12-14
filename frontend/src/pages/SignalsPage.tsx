import { useState, useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { api, type Signal } from "../api";
import CreateTicketModal from "../components/CreateTicketModal";
import { cn } from "../lib/utils";
import { ChevronDown, ChevronUp, ExternalLink, StickyNote, Ticket } from "lucide-react";

function ConfidenceBadge({ value }: { value: number }) {
  const pct = Math.round(value * 100);
  const cls = pct >= 80 ? "bg-emerald-100 text-emerald-700" : pct >= 65 ? "bg-amber-100 text-amber-700" : "bg-zinc-100 text-zinc-500";
  return <span className={cn("text-xs font-medium px-2 py-0.5 rounded-full", cls)}>{pct}%</span>;
}

function UrgencyBar({ value }: { value: number }) {
  const pct = Math.round(value * 100);
  const color = pct >= 70 ? "bg-red-400" : pct >= 40 ? "bg-orange-400" : "bg-blue-300";
  return (
    <div className="flex items-center gap-1.5">
      <div className="w-14 h-1 bg-zinc-200 rounded-full overflow-hidden">
        <div className={cn("h-full rounded-full", color)} style={{ width: `${pct}%` }} />
      </div>
      <span className="text-xs text-zinc-400">{pct}%</span>
    </div>
  );
}

function SourceTag({ tag }: { tag: string }) {
  const styles: Record<string, string> = {
    github: "bg-zinc-800 text-white",
    teams:  "bg-purple-100 text-purple-700",
    email:  "bg-blue-100 text-blue-700",
  };
  return (
    <span className={cn("text-xs px-2 py-0.5 rounded-full font-medium", styles[tag] ?? "bg-zinc-100 text-zinc-600")}>
      {tag}
    </span>
  );
}

function NotesEditor({ signal, onSaved }: { signal: Signal; onSaved: (notes: string | null) => void }) {
  const [text, setText] = useState(signal.notes ?? "");
  const [saving, setSaving] = useState(false);
  const dirty = text !== (signal.notes ?? "");
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);

  const save = async () => {
    setSaving(true);
    try {
      await api.updateSignalNotes(signal.id, text.trim() || null);
      onSaved(text.trim() || null);
    } finally { setSaving(false); }
  };

  return (
    <div className="space-y-1.5">
      <p className="text-xs font-medium text-zinc-400 uppercase tracking-wide">Notes</p>
      <textarea
        ref={ref}
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        placeholder="Add context, observations, or next steps…"
        className="w-full text-sm text-zinc-800 border border-zinc-200 rounded-lg px-3 py-2 resize-none focus:outline-none focus:ring-2 focus:ring-indigo-300"
      />
      {dirty && (
        <div className="flex gap-2">
          <button onClick={save} disabled={saving} className="text-xs px-3 py-1.5 rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">
            {saving ? "Saving…" : "Save"}
          </button>
          <button onClick={() => setText(signal.notes ?? "")} className="text-xs px-3 py-1.5 rounded-lg border border-zinc-200 text-zinc-500 hover:bg-zinc-50">
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}

export default function SignalsPage() {
  const [signals, setSignals] = useState<Signal[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [ticketed, setTicketed] = useState<boolean | undefined>(undefined);
  const [source, setSource] = useState<"all" | "github" | "teams" | "email">("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [ticketModal, setTicketModal] = useState<Signal | null>(null);

  useEffect(() => {
    setLoading(true);
    api.listSignals({ ticketed, source: source === "all" ? undefined : source, from: dateFrom || undefined, to: dateTo || undefined, limit: 500 })
      .then((r) => { setSignals(r.signals); setError(""); })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  }, [ticketed, source, dateFrom, dateTo]);

  const sourceTag = (s: Signal) => {
    const ms = typeof s.metadata?.source === "string" ? s.metadata.source : null;
    return ms ?? s.entry?.tags.find((t) => ["github", "teams", "email"].includes(t)) ?? "unknown";
  };

  const handleTicketCreated = (sig: Signal, ticketId: string) => {
    setSignals((ss) => ss.map((s) => s.id === sig.id ? { ...s, ticketId } : s));
    setTicketModal(null);
  };

  const toggleBtn = "px-3 py-1 rounded-full text-xs font-medium transition-colors";
  const activeToggle = "bg-zinc-900 text-white";
  const inactiveToggle = "text-zinc-500 hover:bg-zinc-100";

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Page header */}
      <div className="bg-white border-b border-zinc-200 px-6 py-4 shrink-0">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h1 className="text-lg font-semibold text-zinc-900">Signals</h1>
            <p className="text-xs text-zinc-400">{signals.length} signals detected</p>
          </div>
        </div>

        {/* Filters row */}
        <div className="flex flex-wrap items-center gap-3">
          {/* Ticketed */}
          <div className="flex gap-1 bg-zinc-100 rounded-full p-0.5">
            {([{ label: "All", value: undefined }, { label: "Ticketed", value: true }, { label: "Unticketed", value: false }] as const).map((opt) => (
              <button key={String(opt.value)} onClick={() => setTicketed(opt.value)}
                className={cn(toggleBtn, ticketed === opt.value ? activeToggle : inactiveToggle)}>
                {opt.label}
              </button>
            ))}
          </div>

          <div className="w-px h-5 bg-zinc-200" />

          {/* Source */}
          <div className="flex gap-1 bg-zinc-100 rounded-full p-0.5">
            {(["all", "teams", "email", "github"] as const).map((s) => (
              <button key={s} onClick={() => setSource(s)}
                className={cn(toggleBtn, source === s ? activeToggle : inactiveToggle)}>
                {s === "all" ? "All" : s}
              </button>
            ))}
          </div>

          <div className="w-px h-5 bg-zinc-200" />

          {/* Date */}
          <div className="flex items-center gap-2 text-sm">
            <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)}
              className="border border-zinc-200 rounded-lg px-2 py-1 text-xs text-zinc-700 focus:outline-none focus:ring-2 focus:ring-indigo-300" />
            <span className="text-zinc-300">–</span>
            <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)}
              className="border border-zinc-200 rounded-lg px-2 py-1 text-xs text-zinc-700 focus:outline-none focus:ring-2 focus:ring-indigo-300" />
            {(dateFrom || dateTo) && (
              <button onClick={() => { setDateFrom(""); setDateTo(""); }} className="text-xs text-zinc-400 hover:text-zinc-600">✕</button>
            )}
          </div>
        </div>
      </div>

      {/* Signal list */}
      <div className="flex-1 overflow-y-auto px-6 py-4">
        {error && <p className="text-sm text-red-500 mb-4">{error}</p>}

        {loading ? (
          <div className="text-center py-16 text-zinc-400">Loading signals…</div>
        ) : signals.length === 0 ? (
          <div className="text-center py-16 text-zinc-400">No signals found.</div>
        ) : (
          <div className="space-y-2">
            {signals.map((sig) => {
              const summary = typeof sig.metadata?.summary === "string" ? sig.metadata.summary : null;
              const isOpen = expanded === sig.id;
              const src = sourceTag(sig);
              const msgDate = sig.metadata.messageDate ?? sig.metadata.mergedAt ?? sig.metadata.authorDate ?? sig.createdAt;

              return (
                <div key={sig.id} className="bg-white rounded-xl border border-zinc-200 shadow-sm overflow-hidden">
                  <button
                    onClick={() => setExpanded(isOpen ? null : sig.id)}
                    className="w-full text-left px-4 py-3 hover:bg-zinc-50 transition-colors"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap mb-1">
                          <span className="text-sm font-semibold text-zinc-900">{sig.topic}</span>
                          {sig.ticketId && (
                            <span className="text-xs bg-indigo-100 text-indigo-700 px-2 py-0.5 rounded-full font-medium">ticketed</span>
                          )}
                          {sig.notes && (
                            <StickyNote size={12} className="text-amber-500" />
                          )}
                        </div>
                        {summary && (
                          <p className="text-xs text-zinc-500 line-clamp-2 text-left">{summary}</p>
                        )}
                      </div>
                      <div className="flex flex-col items-end gap-1.5 shrink-0">
                        <div className="flex items-center gap-2">
                          <ConfidenceBadge value={sig.confidence} />
                          <span className="text-xs text-zinc-400">
                            {new Date(String(msgDate)).toLocaleDateString()}
                          </span>
                          {isOpen ? <ChevronUp size={14} className="text-zinc-400" /> : <ChevronDown size={14} className="text-zinc-400" />}
                        </div>
                        <div className="flex items-center gap-2">
                          <SourceTag tag={src} />
                          <UrgencyBar value={sig.urgency} />
                        </div>
                      </div>
                    </div>
                  </button>

                  {isOpen && (
                    <div className="border-t border-zinc-100 px-4 py-4 bg-zinc-50 space-y-4">
                      {summary && (
                        <div>
                          <p className="text-xs font-medium text-zinc-400 uppercase tracking-wide mb-1">Summary</p>
                          <p className="text-sm text-zinc-800 leading-relaxed">{summary}</p>
                        </div>
                      )}

                      <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-xs text-zinc-500">
                        {!!sig.metadata.repo && <span><span className="text-zinc-400">Repo:</span> {String(sig.metadata.repo)}</span>}
                        {!!sig.metadata.author && <span><span className="text-zinc-400">Author:</span> {String(sig.metadata.author)}</span>}
                        {!!(sig.metadata.mergedAt ?? sig.metadata.authorDate ?? sig.metadata.messageDate) && (
                          <span><span className="text-zinc-400">Date:</span> {new Date(String(sig.metadata.mergedAt ?? sig.metadata.authorDate ?? sig.metadata.messageDate)).toLocaleDateString()}</span>
                        )}
                        {!!sig.metadata.chatLabel && <span><span className="text-zinc-400">Chat:</span> {String(sig.metadata.chatLabel)}</span>}
                        {!!sig.metadata.from && <span><span className="text-zinc-400">From:</span> {String(sig.metadata.from)}</span>}
                        {!!sig.metadata.subject && <span><span className="text-zinc-400">Subject:</span> {String(sig.metadata.subject)}</span>}
                        {!!sig.entry?.title && <span><span className="text-zinc-400">Entry:</span> {sig.entry.title}</span>}
                      </div>

                      {!!(sig.metadata.prUrl ?? sig.metadata.url) && (
                        <a
                          href={String(sig.metadata.prUrl ?? sig.metadata.url)}
                          target="_blank" rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-indigo-600 hover:text-indigo-800"
                        >
                          {sig.metadata.prUrl
                            ? `View PR #${String(sig.metadata.prNumber ?? "")}`
                            : `View commit ${String(sig.metadata.sha ?? "").slice(0, 7)}`}
                          <ExternalLink size={11} />
                        </a>
                      )}

                      <NotesEditor
                        signal={sig}
                        onSaved={(notes) => setSignals((ss) => ss.map((s) => s.id === sig.id ? { ...s, notes } : s))}
                      />

                      <div className="flex items-center gap-3 pt-1 border-t border-zinc-200">
                        {!sig.ticketId ? (
                          <button
                            onClick={() => setTicketModal(sig)}
                            className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-zinc-900 text-white hover:bg-zinc-700 transition-colors"
                          >
                            <Ticket size={12} /> Create ticket
                          </button>
                        ) : (
                          <Link to="/tickets" className="inline-flex items-center gap-1 text-xs text-indigo-600 hover:text-indigo-800">
                            View ticket →
                          </Link>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {ticketModal && (
        <CreateTicketModal
          signal={ticketModal}
          onCreated={(ticketId) => handleTicketCreated(ticketModal, ticketId)}
          onClose={() => setTicketModal(null)}
        />
      )}
    </div>
  );
}
