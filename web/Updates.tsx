import { useState, type ComponentType } from "react";

// New episodes for every saved show (favorites and downloads), from every source.
// The server does the checking (server/episode-checks.mjs); this only shows the result.

export type Show = {
  key: string; id: number; sourceId: string; sourceName: string; active: boolean; favorite: boolean;
  title: string; cover: string; count: number; seen: number; newCount: number;
  downloaded: number; lastDownloaded: number; checkedAt: number; updatedAt: number;
  error: string; waiting: boolean;
};
export type EpisodeChecks = {
  running: boolean; done: number; total: number; error: string; lastRun: number; everyHours: number;
  newShows: number; shows: Show[];
};

function ago(at: number) {
  if (!at) return "never";
  const minutes = Math.round((Date.now() - at) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} days ago`;
}
const range = (from: number, to: number) => (from === to ? `Episode ${from}` : `Episodes ${from}–${to}`);

export default function Updates({ Title, checks, onCheck, onSeen, onOpen, onDownload }: {
  Title: ComponentType<{ text?: string; as?: "span" | "p" | "h2" }>;
  checks: EpisodeChecks | null;
  onCheck: () => void;
  onSeen: (show?: Show) => void;
  onOpen: (show: Show) => void;
  onDownload: (show: Show, episodes: number[]) => Promise<void>;
}) {
  const [busy, setBusy] = useState("");
  const shows = checks?.shows || [];
  const fresh = shows.filter((s) => s.newCount > 0);
  // Downloads that stop short of the latest episode, which a first check can't call "new".
  const behind = shows.filter((s) => !s.newCount && s.downloaded > 0 && s.count > s.lastDownloaded);
  const rest = shows.filter((s) => !fresh.includes(s) && !behind.includes(s));

  async function get(show: Show, from: number) {
    setBusy(show.key);
    try { await onDownload(show, Array.from({ length: show.count - from + 1 }, (_, i) => from + i)); }
    finally { setBusy(""); }
  }
  function row(show: Show) {
    const from = show.newCount ? show.seen + 1 : show.lastDownloaded + 1;
    const missing = show.newCount > 0 || behind.includes(show);
    return (
      <article className="job" key={show.key}>
        <Title as="h2" text={show.title || `Show ${show.id}`} />
        <p>
          {show.newCount > 0 && <strong className="new-episodes">{range(from, show.count)} new · </strong>}
          {show.count ? `${show.count} episode${show.count === 1 ? "" : "s"} out` : "Not checked yet"}
          {show.downloaded > 0 && ` · ${show.downloaded} downloaded`}
        </p>
        <p className="muted">
          {show.sourceName}{show.favorite && " · Favorite"}
          {show.checkedAt > 0 && ` · checked ${ago(show.checkedAt)}`}
        </p>
        {show.waiting && <p className="muted">This source can only be checked while it is the one in use.</p>}
        {show.error && <p className="error">Last check failed: {show.error}</p>}
        <div className="toolbar">
          <button onClick={() => onOpen(show)}>{show.active ? "Open" : "Switch source and open"}</button>
          {show.active && missing && (
            <button disabled={!!busy} onClick={() => void get(show, from)}>
              {busy === show.key ? "Adding…" : `Download ${range(from, show.count).toLowerCase()}`}
            </button>
          )}
          {show.newCount > 0 && <button onClick={() => onSeen(show)}>Mark as seen</button>}
        </div>
      </article>
    );
  }
  return (
    <>
      <h1>New episodes</h1>
      <div className="toolbar">
        <button disabled={!checks || checks.running} onClick={onCheck}>
          {checks?.running ? `Checking ${checks.done}/${checks.total}…` : "Check for new episodes now"}
        </button>
        {fresh.length > 1 && <button onClick={() => onSeen()}>Mark all as seen</button>}
      </div>
      <p className="muted">
        Checks your favorites and downloaded shows on every source, by itself every {checks?.everyHours || 6} hours while HGhubX is running.
        {checks && ` Last full check: ${ago(checks.lastRun)}.`}
      </p>
      {checks?.error && <p className="error" role="alert">{checks.error}</p>}
      {!checks && <p role="status">Loading…</p>}
      {checks && !shows.length && !checks.running && <p>Nothing to check yet. Save a show with ☆ Save, or download an episode.</p>}
      {checks && shows.length > 0 && !fresh.length && <p>No new episodes since you last looked.</p>}
      {fresh.map(row)}
      {behind.length > 0 && <section>
        <h2>More episodes than you've downloaded</h2>
        {behind.map(row)}
      </section>}
      {rest.length > 0 && <details>
        <summary>Up to date and unchecked ({rest.length})</summary>
        {rest.map(row)}
      </details>}
    </>
  );
}
