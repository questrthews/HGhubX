import { useState } from "react";
import { englishSourceName } from "../src/shared/model/sourceProfiles";
import AddSources from "./AddSources";

type Group = { id: string; name: string };
type GroupState = { groups: Group[]; assignments: Record<string, string> };

function ago(ms?: number) {
  if (!ms) return "";
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}
// What the last check found, in words.
export function health(s: any): { kind: "ok" | "warn" | "bad" | "pending"; label: string; detail: string } {
  const when = s.checkedAt ? ` Checked ${ago(s.checkedAt)}.` : "";
  const lastOk = s.lastOkAt && s.checkStatus !== "checked" ? ` Last worked ${ago(s.lastOkAt)}.` : "";
  if (s.checkStatus === "checked") return { kind: "ok", label: "Working", detail: `The catalog answered.${when}` };
  if (s.checkStatus === "limited") return { kind: "warn", label: "Partly working", detail: `${s.checkError || ""}${when}${lastOk}` };
  if (s.checkStatus === "unavailable") return { kind: "bad", label: "Not working", detail: `${s.checkError || "Nothing came back from the source."}${when}${lastOk}` };
  return { kind: "pending", label: "Not checked yet", detail: "A check runs in the background." };
}

// "Edit sources and groups": groups on the left, a compact list of sources on the right.
// Pick sources with the checkboxes and move them together; expand a row to rename it or
// write your own description.
export default function SourceOrganizer({ sources, organization, search, update, onSaved, onError }: {
  sources: any[];
  organization: GroupState;
  search: string;
  update: (input: object) => Promise<boolean>;
  onSaved: () => void;
  onError: (error: unknown) => void;
}) {
  const [view, setView] = useState<string>("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [target, setTarget] = useState("");
  const [editing, setEditing] = useState("");
  const [newGroup, setNewGroup] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [checking, setChecking] = useState(false);

  const groupOf = (id: string) => organization.assignments[id] || "";
  const count = (groupId: string) => sources.filter((s) => groupOf(s.id) === groupId).length;
  const broken = sources.filter((s) => ["unavailable", "limited"].includes(s.checkStatus));
  const shown = sources.filter((s) =>
    (view === "all" || (view === "broken" ? broken.includes(s) : groupOf(s.id) === view)) &&
    [englishSourceName(s), s.name, s.summary].join(" ").toLowerCase().includes(search));
  const allShownSelected = shown.length > 0 && shown.every((s) => selected.has(s.id));

  async function run(input: object) {
    setBusy(true);
    try { return await update(input); } finally { setBusy(false); }
  }
  function toggle(id: string) {
    const next = new Set(selected);
    next.has(id) ? next.delete(id) : next.add(id);
    setSelected(next);
  }
  async function recheck(id?: string) {
    setChecking(true);
    try {
      const response = await fetch("/api/source-profiles", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "recheck", id }) });
      const result = await response.json();
      if (!response.ok) throw Error(result.error || "Could not start the check.");
      // Checks run one source at a time on the server; refresh a few times to pick up results.
      for (const wait of [3000, 8000, 20000, 45000]) setTimeout(onSaved, wait);
    } catch (e) { onError(e); } finally { setTimeout(() => setChecking(false), 3000); }
  }
  const groupName = (id: string) => organization.groups.find((g) => g.id === id)?.name || "Regular sources";

  return <div className="organizer">
    <aside className="organizer-groups" aria-label="Source groups">
      <button className={view === "all" ? "active" : ""} onClick={() => setView("all")}>All sources <span>{sources.length}</span></button>
      <button className={view === "" ? "active" : ""} onClick={() => setView("")}>Regular sources <span>{count("")}</span></button>
      {broken.length > 0 && <button className={view === "broken" ? "active broken" : "broken"} onClick={() => setView("broken")}>Not working <span>{broken.length}</span></button>}
      {organization.groups.map((g) => renaming?.id === g.id
        ? <form key={g.id} className="organizer-rename" onSubmit={async (e) => {
            e.preventDefault();
            if (await run({ action: "rename", groupId: g.id, name: renaming.name })) setRenaming(null);
          }}>
            <input autoFocus aria-label={`New name for ${g.name}`} value={renaming.name} maxLength={32}
              onChange={(e) => setRenaming({ id: g.id, name: e.target.value })} />
            <button disabled={busy || !renaming.name.trim()}>Save</button>
            <button type="button" onClick={() => setRenaming(null)}>Cancel</button>
          </form>
        : <div key={g.id} className="organizer-group">
            <button className={view === g.id ? "active" : ""} onClick={() => setView(g.id)}>{g.name} <span>{count(g.id)}</span></button>
            <button className="small" aria-label={`Rename ${g.name}`} title="Rename" onClick={() => setRenaming({ id: g.id, name: g.name })}>✎</button>
            {!count(g.id) && <button className="small" aria-label={`Delete ${g.name}`} title="Delete empty group" disabled={busy}
              onClick={() => void run({ action: "delete", groupId: g.id }).then((ok) => ok && view === g.id && setView("all"))}>✕</button>}
          </div>)}
      <form className="organizer-new" onSubmit={async (e) => {
        e.preventDefault();
        if (await run({ action: "create", name: newGroup })) setNewGroup("");
      }}>
        <input aria-label="New source group name" placeholder="New group" value={newGroup} maxLength={32} onChange={(e) => setNewGroup(e.target.value)} />
        <button disabled={busy || !newGroup.trim()}>Add</button>
      </form>
    </aside>

    <div className="organizer-main">
      <div className="toolbar organizer-actions">
        <button aria-expanded={adding} onClick={() => setAdding(!adding)}>{adding ? "Hide add box" : "+ Add sources"}</button>
        <button disabled={checking} onClick={() => void recheck()}>{checking ? "Checking…" : "Check all sources now"}</button>
      </div>
      {adding && <AddSources onAdded={onSaved} onError={onError} />}
      <div className="organizer-bulk toolbar">
        <label className="check"><input type="checkbox" checked={allShownSelected} disabled={!shown.length}
          onChange={() => setSelected(allShownSelected ? new Set([...selected].filter((id) => !shown.some((s) => s.id === id))) : new Set([...selected, ...shown.map((s) => s.id)]))} />
          {selected.size ? `${selected.size} selected` : "Select all"}</label>
        <select aria-label="Move selected sources to" value={target} onChange={(e) => setTarget(e.target.value)} disabled={!selected.size}>
          <option value="">Regular sources</option>
          {organization.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        </select>
        <button disabled={busy || !selected.size} onClick={async () => {
          if (await run({ action: "assignMany", sourceIds: [...selected], groupId: target })) setSelected(new Set());
        }}>Move selected</button>
      </div>
      {!shown.length && <p className="muted">No sources here.</p>}
      <ul className="organizer-list">
        {shown.map((s) => <li key={s.id} className={selected.has(s.id) ? "selected" : ""}>
          <div className="organizer-row">
            <input type="checkbox" aria-label={`Select ${englishSourceName(s)}`} checked={selected.has(s.id)} onChange={() => toggle(s.id)} />
            <div className="organizer-text">
              <strong>{englishSourceName(s)}{(s.customName || s.customDescription) && <span className="tag" title="You edited this source">edited</span>}</strong>
              <span className="muted">{s.summary || "No description yet"}</span>
            </div>
            <span className="organizer-in"><span className={`health-dot ${health(s).kind}`} title={`${health(s).label}. ${health(s).detail}`} aria-label={health(s).label} />{groupName(groupOf(s.id))}</span>
            <button aria-expanded={editing === s.id} onClick={() => setEditing(editing === s.id ? "" : s.id)}>{editing === s.id ? "Done" : "Edit"}</button>
          </div>
          {editing === s.id && <SourceEditor source={s} onSaved={onSaved} onError={onError} onRecheck={() => void recheck(s.id)} checking={checking} />}
        </li>)}
      </ul>
    </div>
  </div>;
}

function SourceEditor({ source, onSaved, onError, onRecheck, checking }: { source: any; onSaved: () => void; onError: (e: unknown) => void; onRecheck: () => void; checking: boolean }) {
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
    <p className="muted">Original name: {source.name}{source.origins?.[0] ? ` · ${(() => { try { return new URL(source.origins[0]).hostname; } catch { return ""; } })()}` : ""}</p>
    <label>Name<input value={name} maxLength={80} placeholder={source.autoName || englishSourceName(source)} onChange={(e) => setName(e.target.value)} /></label>
    <label>Description<textarea value={description} maxLength={400} rows={2} placeholder={source.autoSummary || "No description yet"} onChange={(e) => setDescription(e.target.value)} /></label>
    <p className={`source-health ${health(source).kind}`}><strong>{health(source).label}.</strong> {health(source).detail}{" "}
      <button className="small" disabled={checking} onClick={onRecheck}>{checking ? "Checking…" : "Check again"}</button></p>
    {source.sampleText && <p className="muted">Recent titles: {source.sampleText}</p>}
    <div className="toolbar">
      <button disabled={saving || !changed} onClick={() => void save({ name, description })}>{saving ? "Saving…" : "Save"}</button>
      {(source.customName || source.customDescription) && <button disabled={saving} onClick={() => void save({ name: "", description: "" })}>Use generated text</button>}
    </div>
  </div>;
}
