import { useEffect, useRef, useState } from "react";
import { englishSourceName } from "../src/shared/model/sourceProfiles";

type Group = { id: string; name: string };
type GroupState = { groups: Group[]; assignments: Record<string, string> };

const GROUP_KEY = "hghubx-source-group";
const rememberedGroup = () => { try { return localStorage.getItem(GROUP_KEY); } catch { return null; } };
const rememberGroup = (id: string) => { try { localStorage.setItem(GROUP_KEY, id); } catch { /* private mode */ } };

// Your own name and description for a source, replacing the generated ones.
function SourceEditor({ source, onSaved, onError }: { source: any; onSaved: () => void; onError: (e: unknown) => void }) {
  const [name, setName] = useState(source.customName || "");
  const [description, setDescription] = useState(source.customDescription || "");
  const [saving, setSaving] = useState(false);
  const changed = name !== (source.customName || "") || description !== (source.customDescription || "");
  async function save(next: { name: string; description: string }) {
    setSaving(true);
    try {
      const response = await fetch("/api/source-profiles", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: source.id, ...next }) });
      const result = await response.json();
      if (!response.ok) throw Error(result.error || "Could not save the source description.");
      setName(result.name || ""); setDescription(result.description || ""); onSaved();
    } catch (error) { onError(error); } finally { setSaving(false); }
  }
  return <div className="source-editor">
    <label>Name<input value={name} maxLength={80} placeholder={source.autoName || englishSourceName(source)} onChange={e => setName(e.target.value)} /></label>
    <label>Description<textarea value={description} maxLength={400} rows={3} placeholder={source.autoSummary || "No description yet"} onChange={e => setDescription(e.target.value)} /></label>
    <div className="toolbar">
      <button disabled={saving || !changed} onClick={() => void save({ name, description })}>{saving ? "Saving…" : "Save"}</button>
      {(source.customName || source.customDescription) && <button disabled={saving} onClick={() => void save({ name: "", description: "" })}>Use generated text</button>}
    </div>
  </div>;
}

const browserCatalogs = [
  { name: "Dramagas · PineDrama", url: "https://dramagas.com/en/platform/PineDrama" },
  { name: "Dramagas · Melolo", url: "https://dramagas.com/en/platform/Melolo" },
];

export default function Sources({ initial, onError, onManage }: {
  initial: any; onError: (error: unknown) => void; onManage: () => void;
}) {
  const [snapshot, setSnapshot] = useState(initial || { sources: [] });
  const [open, setOpen] = useState(false), [query, setQuery] = useState("");
  const [busy, setBusy] = useState("");
  const [organization, setOrganization] = useState<GroupState | null>(null);
  const [groupId, setGroupId] = useState("");
  const [organizing, setOrganizing] = useState(false);
  const [groupName, setGroupName] = useState("");
  const [savingGroup, setSavingGroup] = useState(false);
  const [groupLoadError, setGroupLoadError] = useState("");
  const activeId = useRef(initial?.activeSourceId);
  const refreshNow = useRef<() => Promise<void>>(async () => {});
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
    refreshNow.current = refresh;
    void refresh(); const timer = setInterval(() => void refresh(), 6000);
    return () => { alive = false; clearInterval(timer); };
  }, []);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setGroupLoadError("");
    fetch("/api/source-groups").then(async response => {
      if (!response.ok) throw Error("Could not load source groups.");
      const next = await response.json();
      if (!alive) return;
      setOrganization(next);
      // First time: open on the group the active source is in.
      if (rememberedGroup() === null && activeId.current) setGroupId(next.assignments?.[activeId.current] || "");
    }).catch(error => { if (alive) setGroupLoadError(error.message); });
    return () => { alive = false; };
  }, [open]);

  const sources = [...(snapshot.sources || [])].sort((a: any, b: any) => Number(b.active) - Number(a.active) || englishSourceName(a).localeCompare(englishSourceName(b)));
  const active = sources.find((source: any) => source.active);
  const group = organization?.groups.find(item => item.id === groupId);
  const selectedGroupId = group?.id || "";
  const search = query.trim().toLowerCase();
  const matchingCatalogs = !organizing && !selectedGroupId
    ? browserCatalogs.filter(catalog => catalog.name.toLowerCase().includes(search))
    : [];
  const filtered = sources.filter((source: any) =>
    (organizing || (organization?.assignments[source.id] || "") === selectedGroupId) &&
    [englishSourceName(source), source.name, source.summary, source.sampleText, ...(source.origins || [])]
      .join(" ").toLowerCase().includes(search));
  const host = (source: any) => {
    try { return new URL(source.origins?.[0]).hostname; } catch { return ""; }
  };
  async function updateGroup(input: object) {
    setSavingGroup(true);
    try {
      const response = await fetch("/api/source-groups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      const next = await response.json();
      if (!response.ok) throw Error(next.error || "Could not save source groups.");
      setOrganization(next);
      return true;
    } catch (error) {
      onError(error);
      return false;
    } finally {
      setSavingGroup(false);
    }
  }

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
      <button aria-expanded={open} aria-controls="source-picker" onClick={() => {
        if (!open) { setGroupId(rememberedGroup() ?? ""); setOrganizing(false); setQuery(""); }
        setOpen(!open);
      }}>Change source <span aria-hidden>▾</span></button>
    </div>
    {open && <div id="source-picker" className="source-picker">
      <div className="toolbar"><input autoFocus aria-label="Find a source" placeholder="Find a source or content type…" value={query} onChange={event => setQuery(event.target.value)} />
        <button onClick={onManage}>Manage sources</button><button onClick={() => setOpen(false)}>Close</button></div>
      {!organization && (groupLoadError ? <p role="alert">{groupLoadError} Close and reopen the picker to retry.</p> : <p role="status">Loading source groups…</p>)}
      {organization && <>
        <div className="toolbar">
          <button aria-pressed={!organizing && !selectedGroupId} onClick={() => { setOrganizing(false); setGroupId(""); rememberGroup(""); }}>Regular sources</button>
          {organization.groups.map(item => <button key={item.id} aria-pressed={!organizing && selectedGroupId === item.id}
            onClick={() => { setOrganizing(false); setGroupId(item.id); rememberGroup(item.id); }}>{item.name}</button>)}
          <button aria-pressed={organizing} onClick={() => setOrganizing(!organizing)}>Edit sources and groups</button>
        </div>
        {organizing && <div className="toolbar">
          <form className="toolbar" onSubmit={async event => {
            event.preventDefault();
            if (await updateGroup({ action: "create", name: groupName })) setGroupName("");
          }}>
            <input aria-label="New source group name" placeholder="New group name" value={groupName} maxLength={32}
              onChange={event => setGroupName(event.target.value)} />
            <button disabled={savingGroup || !groupName.trim()}>Create group</button>
          </form>
          {organization.groups.filter(item => !Object.values(organization.assignments).includes(item.id)).map(item =>
            <button key={item.id} disabled={savingGroup} onClick={() => void updateGroup({ action: "delete", groupId: item.id })}>
              Delete empty group {item.name}
            </button>
          )}
        </div>}
      </>}
      {!!matchingCatalogs.length && <div className="toolbar" aria-label="Browser catalogs" role="group">
        <span className="muted">Opens in a new tab</span>
        {matchingCatalogs.map(catalog => <a key={catalog.url} className="button" href={catalog.url}
          target="_blank" rel="noopener noreferrer">{catalog.name}</a>)}
      </div>}
      {!!filtered.length && <p className="muted">Descriptions use the source’s listed categories and a small recent catalog sample.</p>}
      {!sources.length && !search && <p>Import a source in Settings or the Windows source manager.</p>}
      {organization && (!!sources.length || !!search) && !filtered.length && !matchingCatalogs.length &&
        <p>No matching sources in this group.</p>}
      <div className="source-grid">{organization && filtered.map((source: any) => organizing
        ? <div className="source-card" key={source.id}>
            <strong>{englishSourceName(source)}</strong>
            {source.name !== englishSourceName(source) && <span className="source-original">{source.name}</span>}
            <SourceEditor source={source} onError={onError} onSaved={() => void refreshNow.current()} />
            <label>Group for {englishSourceName(source)}
              <select value={organization.assignments[source.id] || ""} disabled={savingGroup}
                onChange={event => void updateGroup({ action: "assign", sourceId: source.id, groupId: event.target.value })}>
                <option value="">Regular sources</option>
                {organization.groups.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </label>
          </div>
        : <button key={source.id} className={`source-card ${source.active ? "active" : ""}`} disabled={!!busy} aria-pressed={source.active} onClick={() => void choose(source)}>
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
