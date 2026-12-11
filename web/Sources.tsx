import { useEffect, useRef, useState } from "react";
import { englishSourceName } from "../src/shared/model/sourceProfiles";

export default function Sources({ initial, onError, onManage }: {
  initial: any; onError: (error: unknown) => void; onManage: () => void;
}) {
  const [snapshot, setSnapshot] = useState(initial || { sources: [] });
  const [open, setOpen] = useState(false), [query, setQuery] = useState("");
  const [busy, setBusy] = useState("");
  const activeId = useRef(initial?.activeSourceId);
  useEffect(() => {
    let alive = true;
    const refresh = async () => {
      if (document.visibilityState === "hidden") return;
      try {
        const response = await fetch("/api/sources");
        if (!response.ok) return;
        const next = await response.json();
        if (!alive || !Array.isArray(next.sources)) return;
        if (activeId.current !== undefined && activeId.current !== next.activeSourceId) {
          location.reload(); return;
        }
        activeId.current = next.activeSourceId; setSnapshot(next);
      } catch { /* Keep the last source list if the host briefly disconnects. */ }
    };
    void refresh(); const timer = setInterval(() => void refresh(), 6000);
    return () => { alive = false; clearInterval(timer); };
  }, []);
  const sources = [...(snapshot.sources || [])].sort((a: any, b: any) => Number(b.active) - Number(a.active) || englishSourceName(a).localeCompare(englishSourceName(b)));
  const active = sources.find((source: any) => source.active);
  const filtered = sources.filter((source: any) =>
    [englishSourceName(source), source.name, source.summary, source.sampleText, ...(source.origins || [])]
      .join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const host = (source: any) => {
    try { return new URL(source.origins?.[0]).hostname; } catch { return ""; }
  };
  async function choose(source: any) {
    if (source.active) { setOpen(false); return; }
    setBusy(source.id);
    try {
      document.querySelectorAll("video").forEach(video => video.pause());
      const response = await fetch("/api/sources", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sourceActivate", id: source.id }) });
      const result = await response.json();
      if (!response.ok) throw Error(result.error || "Could not switch source");
      location.reload();
    } catch (error) { onError(error); setBusy(""); }
  }
  return <section className="source-switcher" aria-label="Video sources">
    <div className="source-current">
      <div><span className="muted">Source</span><strong>{active ? englishSourceName(active) : "No source selected"}</strong>
        {active?.summary && <small>{active.summary}</small>}</div>
      <button aria-expanded={open} aria-controls="source-picker" onClick={() => setOpen(!open)}>Change source <span aria-hidden>▾</span></button>
    </div>
    {open && <div id="source-picker" className="source-picker">
      <div className="toolbar"><input autoFocus aria-label="Find a source" placeholder="Find a source or content type…" value={query} onChange={event => setQuery(event.target.value)} />
        <button onClick={onManage}>Manage sources</button><button onClick={() => setOpen(false)}>Close</button></div>
      <p className="muted">Descriptions use the source’s listed categories and a small recent catalog sample.</p>
      {!sources.length && <p>Import a source in Settings or the Windows source manager.</p>}
      {!!sources.length && !filtered.length && <p>No matching sources.</p>}
      <div className="source-grid">{filtered.map((source: any) => <button key={source.id} className={`source-card ${source.active ? "active" : ""}`} disabled={!!busy} aria-pressed={source.active} onClick={() => void choose(source)}>
        <strong>{englishSourceName(source)}</strong>
        {source.name !== englishSourceName(source) && <span className="source-original">{source.name}</span>}
        <span className="source-host">{host(source)}</span>
        <span>{source.summary || "Content type has not been verified yet."}</span>
        {source.sampleText && <small>Recent sample: {source.sampleText}</small>}
        <small className="muted">{source.checkStatus === "checked" ? "Catalog checked" : source.checkStatus === "unavailable" ? "Live catalog unavailable; description uses listed categories" : "Catalog sample pending"}
          {source.checkedAt ? ` · ${new Date(source.checkedAt).toLocaleDateString()}` : ""}</small>
        <span className="source-action">{busy === source.id ? "Switching…" : source.active ? "✓ Active" : "Browse this source"}</span>
      </button>)}</div>
    </div>}
  </section>;
}
