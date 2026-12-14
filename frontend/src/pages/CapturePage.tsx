import { useState, useEffect, type FormEvent } from "react";
import { api, type Entry } from "../api";
import { cn } from "../lib/utils";

const SOURCES = ["WEB", "API", "CLI", "MCP"] as const;

export default function CapturePage() {
  const [text, setText] = useState("");
  const [title, setTitle] = useState("");
  const [source, setSource] = useState<Entry["source"]>("WEB");
  const [tagsRaw, setTagsRaw] = useState("");
  const [saving, setSaving] = useState(false);
  const [flash, setFlash] = useState("");
  const [recent, setRecent] = useState<Entry[]>([]);

  useEffect(() => {
    api.listRecent(10).then((r) => setRecent(r.entries)).catch(() => {});
  }, [flash]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setSaving(true);
    try {
      const tags = tagsRaw.split(",").map((t) => t.trim()).filter(Boolean);
      await api.captureEntry({ text, title: title || undefined, source, tags });
      setText("");
      setTitle("");
      setTagsRaw("");
      setFlash("Captured!");
      setTimeout(() => setFlash(""), 2500);
    } catch (err) {
      setFlash(`Error: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  }

  const inp = "w-full border border-zinc-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-300 bg-white text-zinc-800";

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="bg-white border-b border-zinc-200 px-6 py-4 shrink-0">
        <h1 className="text-lg font-semibold text-zinc-900">Capture</h1>
        <p className="text-xs text-zinc-400">Save decisions, notes, snippets, and ideas</p>
      </div>

      <div className="flex-1 overflow-y-auto">
        <div className="max-w-2xl mx-auto px-6 py-6 space-y-6">
          <form onSubmit={handleSubmit} className="bg-white rounded-xl border border-zinc-200 shadow-sm p-5 space-y-4">
            <div>
              <label className="block text-xs font-medium text-zinc-500 mb-1">Title (optional)</label>
              <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} className={inp} placeholder="Short label" />
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-500 mb-1">Content *</label>
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                required rows={6}
                className={cn(inp, "resize-y")}
                placeholder="Decision, note, snippet, idea…"
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-zinc-500 mb-1">Source</label>
                <select value={source} onChange={(e) => setSource(e.target.value as Entry["source"])} className={inp}>
                  {SOURCES.map((s) => <option key={s}>{s}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-500 mb-1">Tags (comma-separated)</label>
                <input type="text" value={tagsRaw} onChange={(e) => setTagsRaw(e.target.value)} className={inp} placeholder="adr, decision, api" />
              </div>
            </div>
            <div className="flex items-center gap-3">
              <button
                type="submit"
                disabled={saving || !text.trim()}
                className="bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white font-medium rounded-lg px-4 py-2 text-sm transition-colors"
              >
                {saving ? "Saving…" : "Save entry"}
              </button>
              {flash && (
                <span className={cn("text-sm", flash.startsWith("Error") ? "text-red-600" : "text-emerald-600")}>{flash}</span>
              )}
            </div>
          </form>

          {recent.length > 0 && (
            <div>
              <h3 className="text-xs font-semibold text-zinc-400 uppercase tracking-wide mb-3">Recent entries</h3>
              <ul className="space-y-2">
                {recent.map((e) => (
                  <li key={e.id} className="bg-white rounded-lg border border-zinc-200 px-4 py-3">
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-sm font-medium text-zinc-900 truncate">
                        {e.title ?? <span className="italic text-zinc-400">Untitled</span>}
                      </span>
                      <span className="text-xs text-zinc-400 shrink-0">{new Date(e.createdAt).toLocaleDateString()}</span>
                    </div>
                    <p className="text-xs text-zinc-500 mt-1 line-clamp-2">{e.text}</p>
                    {e.tags.length > 0 && (
                      <div className="flex gap-1 mt-2 flex-wrap">
                        {e.tags.map((t) => (
                          <span key={t} className="text-xs bg-zinc-100 text-zinc-600 rounded px-2 py-0.5">{t}</span>
                        ))}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
