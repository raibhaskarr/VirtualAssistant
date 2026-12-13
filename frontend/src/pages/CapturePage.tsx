import { useState, useEffect, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, clearToken, getStoredUser, type Entry } from "../api";

const SOURCES = ["WEB", "API", "CLI", "MCP"] as const;

export default function CapturePage() {
  const navigate = useNavigate();
  const user = getStoredUser();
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

  function handleLogout() {
    clearToken();
    navigate("/login", { replace: true });
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <nav className="bg-white border-b border-gray-200 px-4 py-3 flex items-center justify-between">
        <span className="font-semibold text-gray-900">virtualAssistant</span>
        <div className="flex items-center gap-4 text-sm">
          <span className="font-medium text-blue-600">Capture</span>
          <Link to="/search" className="text-gray-500 hover:text-gray-900">Search</Link>
          <Link to="/tickets" className="text-gray-500 hover:text-gray-900">Tickets</Link>
          <Link to="/signals" className="text-gray-500 hover:text-gray-900">Signals</Link>
          <Link to="/deployments" className="text-gray-500 hover:text-gray-900">Deployments</Link>
          <span className="text-gray-400">|</span>
          <span className="text-gray-500">{user?.email}</span>
          <button onClick={handleLogout} className="text-gray-400 hover:text-gray-700">Sign out</button>
        </div>
      </nav>

      <div className="max-w-2xl mx-auto px-4 py-8 space-y-8">
        <form onSubmit={handleSubmit} className="bg-white rounded-xl shadow-sm border border-gray-200 p-6 space-y-4">
          <h2 className="font-semibold text-gray-900">Capture an entry</h2>

          <div>
            <label className="block text-xs font-medium text-gray-500 uppercase mb-1">Title (optional)</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              placeholder="Short label"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-gray-500 uppercase mb-1">Content</label>
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              required
              rows={6}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 resize-y"
              placeholder="Decision, note, snippet, idea…"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-gray-500 uppercase mb-1">Source</label>
              <select
                value={source}
                onChange={(e) => setSource(e.target.value as Entry["source"])}
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                {SOURCES.map((s) => <option key={s}>{s}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-500 uppercase mb-1">Tags (comma-separated)</label>
              <input
                type="text"
                value={tagsRaw}
                onChange={(e) => setTagsRaw(e.target.value)}
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                placeholder="adr, decision, api"
              />
            </div>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="submit"
              disabled={saving || !text.trim()}
              className="bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white font-medium rounded-lg px-4 py-2 text-sm transition-colors"
            >
              {saving ? "Saving…" : "Save entry"}
            </button>
            {flash && (
              <span className={flash.startsWith("Error") ? "text-sm text-red-600" : "text-sm text-green-600"}>
                {flash}
              </span>
            )}
          </div>
        </form>

        {recent.length > 0 && (
          <div>
            <h3 className="text-xs font-medium text-gray-500 uppercase mb-3">Recent entries</h3>
            <ul className="space-y-2">
              {recent.map((e) => (
                <li key={e.id} className="bg-white rounded-lg border border-gray-200 px-4 py-3">
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-sm font-medium text-gray-900 truncate">
                      {e.title ?? <span className="italic text-gray-400">Untitled</span>}
                    </span>
                    <span className="text-xs text-gray-400 shrink-0">
                      {new Date(e.createdAt).toLocaleDateString()}
                    </span>
                  </div>
                  <p className="text-xs text-gray-500 mt-1 line-clamp-2">{e.text}</p>
                  {e.tags.length > 0 && (
                    <div className="flex gap-1 mt-2 flex-wrap">
                      {e.tags.map((t) => (
                        <span key={t} className="text-xs bg-gray-100 text-gray-600 rounded px-2 py-0.5">{t}</span>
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
  );
}
