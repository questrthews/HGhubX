import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { bytes, clock, duration, Elapsed, episodeList, when } from "./when";

// The download, batch and subtitle queues. The server (server/queues.mjs) makes every change.

export type Step = { step: string; at: number; ms?: number };
export type QueueJob = {
  key: string; id: number; ep: number; title: string; sourceId?: string; quality: string; status: string;
  progress: number; bytes: number; error?: string; created?: number; started?: number; ended?: number;
  subtitles?: { status: string; done?: number; total?: number; error?: string; startedAt?: number; endedAt?: number; steps?: Step[] };
};
export type QueueStatus = {
  downloads?: { paused: boolean; averageMs: number };
  subtitles?: { paused: boolean; averageMs: number; order: string[] };
};
type Batch = {
  key: string; status: string; ids: number[]; cursor: number; queued: number; skipped: number; title?: string;
  errors: { id: number; error: string }[]; error?: string; created?: number; ended?: number;
};
type Title = ComponentType<{ text?: string; as?: "span" | "p" | "h2" }>;
type Change = (input: object) => Promise<void>;
type Props = { Title: Title; jobs: QueueJob[]; status: QueueStatus; change: Change };

export async function queueCall<T = any>(url: string, body?: object): Promise<T> {
  const response = await fetch(url, body
    ? { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
    : { credentials: "same-origin" });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(data.error || `HTTP ${response.status}`);
  return data;
}

export function subtitleStatus(status: string) {
  return ({ "reading-story": "Reading the full script for context", "reading-embedded": "Reading existing subtitles", "transcribing": "Recognizing speech", "reading-subtitles": "Reading onscreen text", "reconciling": "Translating and correcting", "polishing": "Improving scene wording", "waiting-download": "Waiting for download", "paused": "Automatic generation paused", "queued": "Queued", "complete": "Ready", "failed": "Needs retry", "no-speech": "No speech found, so none were made" } as Record<string, string>)[status] || status;
}
const idle = ["queued", "waiting-download", "paused", "failed", "complete", "no-speech"];
export const subtitlesRunning = (jobs: QueueJob[]) => jobs.filter(j => j.subtitles && !idle.includes(j.subtitles.status));
export const downloading = (jobs: QueueJob[]) => jobs.filter(j => ["downloading", "converting"].includes(j.status));

// Neighbours from the same show share one card, so the cards stay in the order the work will be done.
function runs(jobs: QueueJob[]) {
  const groups: QueueJob[][] = [];
  for (const job of jobs) {
    const last = groups.at(-1)?.[0];
    if (last && last.id === job.id && last.sourceId === job.sourceId) groups.at(-1)!.push(job);
    else groups.push([job]);
  }
  return groups;
}
export function Estimate({ average, waiting, paused }: { average?: number; waiting: number; paused?: boolean }) {
  if (!average || !waiting) return null;
  return <p className="muted">Lately about {duration(average)} per episode{paused ? "." : `, so the ${waiting} waiting need about ${duration(average * waiting)}.`}</p>;
}

export function StepTimes({ steps }: { steps?: Step[] }) {
  if (!steps?.length) return null;
  return <ol className="steps">
    {steps.map((s, i) => <li key={i}>
      <time>{clock(s.at)}</time> {subtitleStatus(s.step)} · {s.ms === undefined ? <><Elapsed since={s.at} /> so far</> : duration(s.ms)}
    </li>)}
  </ol>;
}

export function CurrentDownload({ job, Title, children }: { job: QueueJob; Title: Title; children?: ReactNode }) {
  const seconds = job.started ? (Date.now() - job.started) / 1000 : 0;
  return <article className="job">
    <Title as="h2" text={job.title} />
    <p>Episode {job.ep} · {job.status} · {bytes(job.bytes)}{job.status === "downloading" && seconds > 2 && job.bytes > 0 && ` · ${bytes(job.bytes / seconds)}/s`}</p>
    {!!job.started && <p className="muted">Started {when(job.started)} · running for <Elapsed since={job.started} /></p>}
    <progress aria-label={`Episode ${job.ep} download progress`} max="100" value={job.progress || undefined} />
    {children}
  </article>;
}
export function CurrentSubtitles({ job, Title, children }: { job: QueueJob; Title: Title; children?: ReactNode }) {
  const s = job.subtitles!;
  return <article className="job">
    <Title as="h2" text={job.title} />
    <p>Episode {job.ep} · {subtitleStatus(s.status)}{!!s.total && ` · ${Math.round(((s.done || 0) / s.total) * 100)}% of the lines`}</p>
    {!!s.startedAt && <p className="muted">Started {when(s.startedAt)} · running for <Elapsed since={s.startedAt} /></p>}
    {!!s.total && <progress aria-label="Subtitle progress" max={s.total} value={s.done || 0} />}
    <StepTimes steps={s.steps} />
    {children}
  </article>;
}

function Waiting({ jobs, queue, Title, change, verb }: { jobs: QueueJob[]; queue: string; Title: Title; change: Change; verb: string }) {
  const groups = runs(jobs);
  return <>{groups.map((group, index) => {
    const keys = group.map(j => j.key), first = group[0], since = Math.min(...group.map(j => j.created || Infinity));
    const cancel = queue === "downloads" ? "cancel" : "remove", word = queue === "downloads" ? "Cancel" : "Remove";
    return <article className="job" key={first.key}>
      <Title as="h2" text={first.title} />
      <p>{episodeList(group.map(j => j.ep))} · {group.length} waiting</p>
      {queue === "downloads" && Number.isFinite(since) && <p className="muted">Added {when(since)}</p>}
      <div className="toolbar">
        {index > 0 && <button onClick={() => void change({ queue, action: "next", keys })}>{verb} next</button>}
        {index < groups.length - 1 && <button onClick={() => void change({ queue, action: "last", keys })}>Move to the end</button>}
        <button onClick={() => {
          if (group.length === 1 && queue !== "downloads") return void change({ queue, action: cancel, keys });
          const question = queue === "downloads"
            ? "Cancel every waiting or running download of this show? Episodes you already have are kept."
            : `Remove these ${group.length} episodes from the subtitle queue? The videos are kept.`;
          if (confirm(question)) void change({ queue, action: cancel, ...(queue === "downloads" ? { show: { sourceId: first.sourceId || "legacy", id: first.id } } : { keys }) });
        }}>{queue === "downloads" ? "Cancel this show" : word}</button>
      </div>
      {group.length > 1 && <details>
        <summary>Choose single episodes</summary>
        <ul className="queue-rows">
          {group.map(j => <li key={j.key}>
            <span>Episode {j.ep}</span>
            <button aria-label={`${verb} episode ${j.ep} next`} onClick={() => void change({ queue, action: "next", keys: [j.key] })}>Next</button>
            <button aria-label={`${word} episode ${j.ep}`} onClick={() => void change({ queue, action: cancel, keys: [j.key] })}>{word}</button>
          </li>)}
        </ul>
      </details>}
    </article>;
  })}</>;
}

export function DownloadQueue({ Title, jobs, status, change, savedTitles, onDownloadSaved }: Props & { savedTitles: number; onDownloadSaved: () => void }) {
  const [batches, setBatches] = useState<Batch[]>([]);
  const [batchError, setBatchError] = useState("");
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let alive = true;
    const refresh = () => queueCall<Batch[]>("/api/download-batches").then(items => {
      if (alive && Array.isArray(items)) { setBatches(items); setBatchError(""); }
    }).catch(e => { if (alive) setBatchError(e.message); });
    void refresh();
    const timer = setInterval(refresh, 3000);
    return () => { alive = false; clearInterval(timer); };
  }, [version]);
  const act: Change = async input => { await change(input); setVersion(v => v + 1); };

  const current = downloading(jobs), waiting = jobs.filter(j => j.status === "queued");
  const stopped = jobs.filter(j => ["failed", "cancelled"].includes(j.status)).sort((a, b) => (b.ended || b.created || 0) - (a.ended || a.created || 0));
  const open = batches.filter(b => ["queued", "waiting-source"].includes(b.status));
  const past = batches.filter(b => !open.includes(b)).reverse();
  const paused = !!status.downloads?.paused;

  function row(batch: Batch, index = 0) {
    const label = { "waiting-source": "Waiting for its source", queued: "Adding episodes", complete: "Finished", "complete-with-errors": "Finished with errors", stopped: "Stopped" }[batch.status] || batch.status;
    const go = (action: string) => void act({ queue: "batches", action, keys: [batch.key] });
    return <article className="job" key={batch.key}>
      <p><strong>{label}</strong> · {batch.cursor}/{batch.ids.length} titles done · {batch.queued} episodes added · {batch.skipped} already there</p>
      {batch.title && open.includes(batch) && <p>Now: <Title text={batch.title} /></p>}
      {!!batch.created && <p className="muted">Started {when(batch.created)}{batch.ended ? ` · ended ${when(batch.ended)}` : ""}</p>}
      {batch.errors.length > 0 && <p className="error">{batch.errors.length} {batch.errors.length === 1 ? "title" : "titles"} could not be read.</p>}
      {batch.error && open.includes(batch) && <p className="error">{batch.error}</p>}
      <div className="toolbar">
        {open.includes(batch) ? <>
          {index > 0 && <button onClick={() => go("next")}>Do this batch next</button>}
          <button onClick={() => go("stop")}>Stop adding episodes</button>
        </> : <>
          {batch.status === "stopped" && batch.cursor < batch.ids.length && <button onClick={() => go("resume")}>Continue</button>}
          {batch.errors.length > 0 && <button onClick={() => go("retry")}>Try those titles again</button>}
          <button onClick={() => go("remove")}>Remove</button>
        </>}
      </div>
    </article>;
  }

  return <>
    <h1>Download queue</h1>
    <div className="toolbar">
      <button aria-pressed={paused} onClick={() => void act({ queue: "downloads", action: paused ? "resume" : "pause" })}>{paused ? "Resume downloads" : "Pause downloads"}</button>
      {(current.length + waiting.length + open.length > 0) && <button onClick={() => {
        if (confirm("Cancel every waiting and running download, and stop all batches? Finished downloads are kept.")) void act({ queue: "downloads", action: "cancel", all: true });
      }}>Cancel everything</button>}
      <button disabled={!savedTitles} onClick={onDownloadSaved}>Download all saved titles</button>
    </div>
    {paused && <p className="notice queue-notice" role="status">Downloads are paused.{current.length > 0 && " The episode in progress will finish first."}</p>}
    <Estimate average={status.downloads?.averageMs} waiting={waiting.length} paused={paused} />
    {!current.length && !waiting.length && <p>No episodes are downloading or waiting to download.</p>}
    {current.map(j => <CurrentDownload key={j.key} job={j} Title={Title}>
      <button onClick={() => void act({ queue: "downloads", action: "cancel", keys: [j.key] })}>Cancel</button>
    </CurrentDownload>)}
    <Waiting jobs={waiting} queue="downloads" Title={Title} change={act} verb="Download" />
    {batchError && <p className="error" role="alert">{batchError}</p>}
    {open.length > 0 && <section aria-label="Batches adding episodes">
      <h2>Batches</h2>
      <p className="muted">A batch adds its episodes above as space opens in the queue.</p>
      {open.map(row)}
    </section>}
    {past.length > 0 && <details>
      <summary>Earlier batches ({past.length})</summary>
      <div className="toolbar"><button onClick={() => void act({ queue: "batches", action: "remove", keys: past.map(b => b.key) })}>Clear earlier batches</button></div>
      {past.map(b => row(b))}
    </details>}
    {stopped.length > 0 && <section>
      <h2>Failed and cancelled ({stopped.length})</h2>
      <div className="toolbar">
        {stopped.some(j => j.status === "failed") && <button onClick={() => void act({ queue: "downloads", action: "retry", keys: stopped.filter(j => j.status === "failed").map(j => j.key) })}>Retry all failed</button>}
        <button onClick={() => void act({ queue: "downloads", action: "remove", keys: stopped.map(j => j.key) })}>Clear this list</button>
      </div>
      {stopped.map(j => <article className="job" key={j.key}>
        <Title as="h2" text={j.title} />
        <p>Episode {j.ep} · {j.status}{!!j.ended && ` ${when(j.ended)}`}</p>
        {j.error && <p className="error">{j.error}</p>}
        <div className="toolbar">
          <button onClick={() => void act({ queue: "downloads", action: "retry", keys: [j.key] })}>Retry</button>
          <button onClick={() => void act({ queue: "downloads", action: "remove", keys: [j.key] })}>Remove</button>
        </div>
      </article>)}
    </section>}
  </>;
}

export function SubtitleQueue({ Title, jobs, status, change }: Props) {
  const all = jobs.filter(j => j.subtitles && !["complete", "no-speech"].includes(j.subtitles.status));
  const place = new Map((status.subtitles?.order || []).map((key, i) => [key, i]));
  const current = subtitlesRunning(jobs);
  const waiting = all.filter(j => j.subtitles!.status === "queued").sort((a, b) => (place.get(a.key) ?? 1e9) - (place.get(b.key) ?? 1e9));
  const later = all.filter(j => j.subtitles!.status === "waiting-download");
  const failed = all.filter(j => j.subtitles!.status === "failed"), held = all.filter(j => j.subtitles!.status === "paused");
  const silent = jobs.filter(j => j.subtitles?.status === "no-speech").length;
  const paused = !!status.subtitles?.paused;
  const act = (action: string, target: object) => void change({ queue: "subtitles", action, ...target });
  const remove = (j: QueueJob) => <button aria-label={`Remove episode ${j.ep} of ${j.title} from the subtitle queue`} onClick={() => act("remove", { keys: [j.key] })}>Remove</button>;
  const rest = (list: QueueJob[]) => list.map(job => <article className="job" key={job.key}>
    <Title as="h2" text={job.title} />
    <p>Episode {job.ep} · {subtitleStatus(job.subtitles!.status)}{!!job.subtitles!.endedAt && ` · stopped ${when(job.subtitles!.endedAt)}`}</p>
    {job.subtitles!.error && <p className="error">{job.subtitles!.error}</p>}
    <StepTimes steps={job.subtitles!.steps} />
    <div className="toolbar">
      {job.status === "complete" && <button onClick={() => act("retry", { keys: [job.key] })}>Retry subtitles</button>}
      {remove(job)}
    </div>
  </article>);
  return <>
    <h1>Subtitle queue</h1>
    <div className="toolbar">
      <button aria-pressed={paused} onClick={() => act(paused ? "resume" : "pause", {})}>{paused ? "Resume subtitles" : "Pause subtitles"}</button>
      {failed.length > 0 && <button onClick={() => act("retry", { keys: failed.map(j => j.key) })}>Retry failed ({failed.length})</button>}
      {failed.length > 0 && <button onClick={() => act("remove", { all: true, failed: true })}>Remove failed ({failed.length})</button>}
      {all.length > 0 && <button onClick={() => {
        if (confirm(`Remove all ${all.length} from the subtitle queue? The videos are kept.`)) act("remove", { all: true });
      }}>Remove all</button>}
    </div>
    {paused && <p className="notice queue-notice" role="status">Subtitles are paused. Nothing is being recognized or translated.</p>}
    <Estimate average={status.subtitles?.averageMs} waiting={waiting.length} paused={paused} />
    {!all.length && <p>No pending subtitle jobs.</p>}
    {all.length > 0 && <p className="muted">Removing an episode here only stops its subtitles. The video stays in Downloads.</p>}
    {silent > 0 && <p className="muted">No speech was found in {silent} downloaded episode{silent === 1 ? "" : "s"}, so no subtitles were made. You can try again from Downloads.</p>}
    {current.map(j => <CurrentSubtitles key={j.key} job={j} Title={Title}>{remove(j)}</CurrentSubtitles>)}
    <Waiting jobs={waiting} queue="subtitles" Title={Title} change={change} verb="Do" />
    {later.length > 0 && <section>
      <h2>Waiting for their download</h2>
      <Waiting jobs={later} queue="subtitles" Title={Title} change={change} verb="Do" />
    </section>}
    {failed.length > 0 && <section><h2>Failed</h2>{rest(failed)}</section>}
    {held.length > 0 && <section><h2>On hold because automatic subtitles are off</h2>{rest(held)}</section>}
  </>;
}
