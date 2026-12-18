import { useState } from "react";

type Row = { input: string; name?: string; status: "added" | "failed" | "skipped"; message: string };

// One box for every way of adding sources: a site address, a MacCMS API address, several
// addresses (one per line), a LunaTV/TVBox subscription list, or a native source package.
// MacCMS sites are checked before anything is installed; packages and share codes go to the
// app's own importer as before.
export function routeFor(text: string): "sourceImport" | "sourceAdd" {
  const t = text.trim();
  if (/^[{[]/.test(t)) {
    try {
      const data = JSON.parse(t);
      if (data && (data.manifest || data.schemaVersion)) return "sourceImport";
    } catch { /* not JSON: let the server explain */ }
    return "sourceAdd";
  }
  if (!/[.\s]/.test(t)) return "sourceImport"; // share code
  if (/^https?:\/\/\S+\.(json|hgsrc)(\?\S*)?$/i.test(t) && !/api\.php/i.test(t)) return "sourceImport"; // package link
  return "sourceAdd";
}

export default function AddSources({ onAdded, onError }: { onAdded: () => void; onError: (e: unknown) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  async function submit() {
    const input = text.trim();
    if (!input) return;
    setBusy(true); setRows([]);
    try {
      const action = routeFor(input);
      const response = await fetch("/api/sources", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, input }) });
      const result = await response.json();
      if (!response.ok) throw Error(result.error || "Could not add the source.");
      const next: Row[] = action === "sourceAdd" ? result.results : [{ input: "Source package", status: "added", message: "Installed." }];
      setRows(next);
      if (next.some((r) => r.status === "added")) { onAdded(); if (next.every((r) => r.status !== "failed")) setText(""); }
    } catch (e) { onError(e); } finally { setBusy(false); }
  }
  return <div className="add-sources">
    <label>Site address, API address, subscription list, or source package
      <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)}
        placeholder={"tyyszy.com\nhttps://example.com/api.php/provide/vod"} /></label>
    <p className="muted">For MacCMS sites, a plain address is enough. Each site is checked first, and short-drama categories are listed first. Put several addresses on separate lines to add them all at once.</p>
    <div className="toolbar"><button disabled={busy || !text.trim()} onClick={() => void submit()}>{busy ? "Checking and adding…" : "Add"}</button></div>
    {rows.length > 0 && <ul className="add-results">
      {rows.map((r, i) => <li key={i} className={r.status}>
        <strong>{r.status === "added" ? "Added" : r.status === "skipped" ? "Skipped" : "Not added"}</strong>{" "}
        {r.name || r.input}: <span className="muted">{r.message}</span>
      </li>)}
    </ul>}
  </div>;
}
