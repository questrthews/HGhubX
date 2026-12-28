import { useCallback, useEffect, useState, type ComponentType } from "react";
import { CurrentDownload, CurrentSubtitles, downloading, Estimate, queueCall, StepTimes, subtitlesRunning, type QueueJob, type QueueStatus, type Step } from "./Queues";
import { bytes, clock, day, duration, episodeList } from "./when";

// What is happening now, and a history of what happened and when (server/activity.mjs).

type Entry = {
  n: number; at: number; area: string; level: "done" | "info" | "error"; text: string; detail?: string;
  title?: string; ep?: number; id?: number; sourceId?: string; startedAt?: number; ms?: number; bytes?: number; lines?: number; steps?: Step[];
};
type Row = Entry & { eps: number[]; from: number };
const AREAS: Record<string, string> = { downloads: "Downloads", subtitles: "Subtitles", batches: "Batches", files: "Files", episodes: "New episodes", sources: "Sources", app: "App" };

// Adding a whole show is one event to a person, not a hundred.
function join(entries: Entry[]) {
  const rows: Row[] = [];
  for (const entry of entries) {
    const last = rows.at(-1);
    if (last && entry.ep !== undefined && last.eps.length && !entry.ms && !last.ms && last.area === entry.area && last.text === entry.text
      && (entry.detail === last.detail || entry.area === "files") && last.id === entry.id && last.sourceId === entry.sourceId && last.from - entry.at < 120000) {
      last.eps.push(entry.ep);
      last.from = entry.at;
      if (entry.detail !== last.detail) delete last.detail;
    } else rows.push({ ...entry, eps: entry.ep === undefined ? [] : [entry.ep], from: entry.at });
  }
  return rows;
}

export default function Activity({ Title, jobs, status, onError, onOpen }: {
  Title: ComponentType<{ text?: string; as?: "span" | "p" | "h2" }>; jobs: QueueJob[]; status: QueueStatus;
  onError: (e: unknown) => void; onOpen: (tab: string) => void;
}) {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [more, setMore] = useState(false), [limit, setLimit] = useState(200);
  const [area, setArea] = useState(""), [errors, setErrors] = useState(false);
  const [failure, setFailure] = useState("");
  const load = useCallback(() => queueCall<{ entries?: Entry[]; more?: boolean }>(`/api/activity?limit=${limit}&area=${area}${errors ? "&errors=1" : ""}`), [limit, area, errors]);
  useEffect(() => {
    let alive = true;
    const refresh = () => load().then(r => { if (alive) { setEntries(r.entries || []); setMore(!!r.more); setFailure(""); } }).catch(e => { if (alive) setFailure(e.message); });
    void refresh();
    const timer = setInterval(refresh, 3000);
    return () => { alive = false; clearInterval(timer); };
  }, [load]);

  const download = downloading(jobs), subtitles = subtitlesRunning(jobs);
  const waiting = jobs.filter(j => j.status === "queued").length;
  const subtitlesWaiting = jobs.filter(j => j.subtitles?.status === "queued").length;
  const rows = join(entries || []);
  return <>
    <h1>Activity</h1>
    <section aria-label="Right now">
      <h2>Right now</h2>
      <div className="now">
        <div>
          <h3>Downloads{status.downloads?.paused ? " (paused)" : ""}</h3>
          {download.map(j => <CurrentDownload key={j.key} job={j} Title={Title} />)}
          {!download.length && <p>Nothing is downloading.</p>}
          <p>{waiting} waiting. <button onClick={() => onOpen("queue")}>Open download queue</button></p>
          <Estimate average={status.downloads?.averageMs} waiting={waiting} paused={status.downloads?.paused} />
        </div>
        <div>
          <h3>Subtitles{status.subtitles?.paused ? " (paused)" : ""}</h3>
          {subtitles.map(j => <CurrentSubtitles key={j.key} job={j} Title={Title} />)}
          {!subtitles.length && <p>No subtitles are being made.</p>}
          <p>{subtitlesWaiting} waiting. <button onClick={() => onOpen("subtitles")}>Open subtitle queue</button></p>
          <Estimate average={status.subtitles?.averageMs} waiting={subtitlesWaiting} paused={status.subtitles?.paused} />
        </div>
      </div>
    </section>
    <section aria-label="History">
      <h2>History</h2>
      <div className="toolbar">
        <select aria-label="Show" value={area} onChange={e => { setArea(e.target.value); setLimit(200); }}>
          <option value="">Everything</option>
          {Object.entries(AREAS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <label className="check"><input type="checkbox" checked={errors} onChange={e => { setErrors(e.target.checked); setLimit(200); }} /> Problems only</label>
        <button disabled={!entries?.length} onClick={async () => {
          if (!confirm("Clear the whole history? Your downloads and queues are not touched.")) return;
          try {
            const r = await fetch("/api/activity", { method: "DELETE", credentials: "same-origin" });
            if (!r.ok) throw Error("The history could not be cleared.");
            setEntries([]); setMore(false);
          } catch (e) { onError(e); }
        }}>Clear history</button>
      </div>
      {failure && <p className="error" role="alert">{failure}</p>}
      {!entries && !failure && <p role="status">Loading history…</p>}
      {entries && !rows.length && <p>{errors ? "No problems recorded." : "Nothing recorded yet. New events appear here as they happen."}</p>}
      <ol className="history">
        {rows.map((row, i) => <li key={row.n} className={row.level}>
          {(i === 0 || day(rows[i - 1].at) !== day(row.at)) && <h3>{day(row.at)}</h3>}
          <div className="event">
            <time dateTime={new Date(row.at).toISOString()}>{clock(row.at)}</time>
            <div>
              <strong>{row.text}</strong>
              {row.title && <> · <Title text={row.title} /></>}
              {row.eps.length > 0 && <> · {episodeList(row.eps)}</>}
              {(!!row.ms || !!row.bytes) && <div className="muted">
                {[row.startedAt && `started ${clock(row.startedAt)}`, row.ms && `took ${duration(row.ms)}`, row.bytes && bytes(row.bytes), row.lines && `${row.lines} lines`].filter(Boolean).join(" · ")}
              </div>}
              {row.detail && <div className="event-detail">{row.detail}</div>}
              {!!row.steps?.length && <details><summary>Time per step</summary><StepTimes steps={row.steps} /></details>}
            </div>
            <span className="muted">{AREAS[row.area] || row.area}</span>
          </div>
        </li>)}
      </ol>
      {more && <button onClick={() => setLimit(n => n + 300)}>Show older</button>}
    </section>
  </>;
}
