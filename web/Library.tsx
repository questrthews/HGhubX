import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from "react";

// Source-agnostic offline library: every completed download, grouped by series,
// playable in a vertical swipe feed. Needs no active source or network access.

export type Episode = {
  key: string; ep: number; bytes: number; position: number; duration: number;
  subtitles: boolean; noSpeech?: boolean; added: number;
};
export type Series = {
  key: string; sourceId: string; id: number; title: string; englishTitle: string;
  episodes: Episode[]; added: number; lastWatched: number; watched: number;
  nextKey: string | null; thumbKey: string | null;
};
type FeedItem = { series: Series; episode: Episode };

const SORTS: Record<string, [string, (a: Series, b: Series) => number]> = {
  recent: ["Recently watched or added", (a, b) => Math.max(b.lastWatched, b.added) - Math.max(a.lastWatched, a.added)],
  added: ["Recently downloaded", (a, b) => b.added - a.added],
  watched: ["Recently watched", (a, b) => b.lastWatched - a.lastWatched || b.added - a.added],
  title: ["Title A–Z", (a, b) => (a.englishTitle || a.title).localeCompare(b.englishTitle || b.title, "en", { sensitivity: "base" })],
  episodes: ["Most episodes", (a, b) => b.episodes.length - a.episodes.length],
  progress: ["Most left to watch", (a, b) => (b.episodes.length - b.watched) - (a.episodes.length - a.watched)],
  size: ["Largest on disk", (a, b) => size(b) - size(a)],
};
const FILTERS: Record<string, [string, (s: Series) => boolean]> = {
  all: ["All shows", () => true],
  unwatched: ["Not started", (s) => s.watched === 0 && !s.lastWatched],
  started: ["In progress", (s) => (s.watched > 0 || !!s.lastWatched) && s.watched < s.episodes.length],
  finished: ["Finished", (s) => s.watched === s.episodes.length],
  subtitles: ["Missing subtitles", (s) => s.episodes.some((e) => !e.subtitles && !e.noSpeech)],
};
const size = (s: Series) => s.episodes.reduce((n, e) => n + e.bytes, 0);
const stored = (key: string, fallback: string, allowed: object) => {
  try { const v = localStorage.getItem(key); return v && v in allowed ? v : fallback; } catch { return fallback; }
};
const store = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* private mode */ } };
type TitleProps = { text?: string; as?: "span" | "p" | "h2" };

const finished = (e: Episode) => e.duration > 0 && e.position >= e.duration * 0.9;

async function loadLibrary(): Promise<Series[]> {
  const response = await fetch("/api/library", { credentials: "same-origin" });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(body.error || "Could not load the offline library.");
  return body.series || [];
}

function shuffle<T>(items: T[]) {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

type TikLockStatus = { archive: string; copyAcrossDrives: boolean; running: boolean; last: null | { error?: string; at: number; series?: number; episodes?: number; skipped?: number; problems?: string[] } };

async function tiklockCall(body?: object): Promise<TikLockStatus> {
  const response = await fetch("/api/tiklock", body
    ? { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
    : { credentials: "same-origin" });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(data.error || "TikLock request failed.");
  return data;
}

// Publishes the library into a TikLock archive (as the "hghubx" extension) so TikLock's
// own viewer and LAN portal show these shows too. Runs again by itself after new downloads.
function TikLockPanel({ onError }: { onError: (e: unknown) => void }) {
  const [status, setStatus] = useState<TikLockStatus | null>(null);
  const [archive, setArchive] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    tiklockCall().then((s) => { setStatus(s); setArchive(s.archive); setOpen(!s.archive); }).catch(() => {});
  }, []);
  async function act(body: object) {
    setBusy(true);
    try { const s = await tiklockCall(body); setStatus(s); setArchive(s.archive); }
    catch (e) { onError(e); tiklockCall().then(setStatus).catch(() => {}); }
    finally { setBusy(false); }
  }
  if (!status) return null;
  const last = status.last;
  return (
    <details className="tiklock-panel" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Show these in TikLock</summary>
      <p className="muted">HGhubX adds your downloads to your TikLock archive as an extension, one group per show. Files are linked, not copied, so they use no extra space. It updates by itself after new downloads.</p>
      <div className="toolbar">
        <input value={archive} onChange={(e) => setArchive(e.target.value)} placeholder="TikLock archive folder, for example E:\Tiktok\Tiktok" aria-label="TikLock archive folder" />
        <button disabled={busy || archive === status.archive} onClick={() => act({ archive })}>Save</button>
        <button disabled={busy || !status.archive} onClick={() => act({ action: "export" })}>{busy ? "Working…" : "Update TikLock now"}</button>
      </div>
      <label><input type="checkbox" checked={status.copyAcrossDrives} onChange={(e) => act({ copyAcrossDrives: e.target.checked })} /> Copy files when TikLock is on a different drive (uses extra space)</label>
      {last?.error && <p role="alert">Last update failed: {last.error}</p>}
      {last && !last.error && <p className="muted">Last update {new Date(last.at).toLocaleString()}: {last.series} shows, {last.episodes} episodes{last.skipped ? `, ${last.skipped} skipped` : ""}.</p>}
      {last?.problems?.map((p) => <p key={p} role="alert">{p}</p>)}
    </details>
  );
}

export default function Library({ Title, onError, newEpisodes }: { Title: ComponentType<TitleProps>; onError: (e: unknown) => void; newEpisodes: Map<string, number> }) {
  const [series, setSeries] = useState<Series[] | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState(() => stored("hghubx-library-sort", "recent", SORTS));
  const [filter, setFilter] = useState(() => stored("hghubx-library-filter", "all", FILTERS));
  const [feed, setFeed] = useState<{ items: FeedItem[]; start: number } | null>(null);

  const reportError = useRef(onError);
  reportError.current = onError;
  const refresh = useCallback(() => {
    loadLibrary().then(setSeries).catch((e) => { setSeries([]); reportError.current(e); });
  }, []);
  useEffect(refresh, [refresh]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (series || [])
      .filter((s) => (!q || `${s.englishTitle} ${s.title}`.toLowerCase().includes(q)) && FILTERS[filter][1](s))
      .sort(SORTS[sort][1]);
  }, [series, query, sort, filter]);

  function watchSeries(s: Series, fromKey = s.nextKey) {
    const items = s.episodes.map((episode) => ({ series: s, episode }));
    setFeed({ items, start: Math.max(0, items.findIndex((i) => i.episode.key === fromKey)) });
  }
  function watchShuffle() {
    // One unwatched (or first) episode per series, in random order: a discovery feed.
    const items = shuffle((series || []).map((s) => {
      const episode = s.episodes.find((e) => e.key === s.nextKey) || s.episodes[0];
      return { series: s, episode };
    }));
    if (items.length) setFeed({ items, start: 0 });
  }

  if (feed)
    return <SwipeFeed Title={Title} items={feed.items} start={feed.start} onClose={() => { setFeed(null); refresh(); }} />;

  return (
    <>
      <div className="toolbar">
        <h1>Library</h1>
        <input type="search" placeholder="Search your downloads" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search your downloads" />
        <select aria-label="Sort library" value={sort} onChange={(e) => { setSort(e.target.value); store("hghubx-library-sort", e.target.value); }}>
          {Object.entries(SORTS).map(([k, [label]]) => <option key={k} value={k}>{label}</option>)}
        </select>
        <select aria-label="Show" value={filter} onChange={(e) => { setFilter(e.target.value); store("hghubx-library-filter", e.target.value); }}>
          {Object.entries(FILTERS).map(([k, [label]]) => <option key={k} value={k}>{label}</option>)}
        </select>
        <button onClick={watchShuffle} disabled={!series?.length}>Shuffle feed</button>
      </div>
      <p className="muted">Everything you've downloaded, from every source. This works without a source selected or an internet connection.</p>
      {series === null && <p>Loading your library…</p>}
      {series?.length === 0 && <p>No downloaded shows yet. Download episodes from Browse and they appear here.</p>}
      {series && series.length > 0 && !shown.length && <p>{query ? `No downloads match “${query}”.` : "No shows match this filter."}</p>}
      <div className="library-grid">
        {shown.map((s) => {
          const total = s.episodes.length;
          const resume = s.episodes.find((e) => e.key === s.nextKey);
          return (
            <article className="library-card" key={s.key}>
              <button className="library-poster" onClick={() => watchSeries(s)} aria-label={`Watch ${s.englishTitle || s.title}`}>
                {s.thumbKey && <img src={`/api/thumbs/${s.thumbKey}.jpg`} alt="" loading="lazy" />}
                <span className="library-badge">{total} ep{newEpisodes.has(s.key) && ` · ${newEpisodes.get(s.key)} new online`}</span>
                {s.watched > 0 && <span className="library-progress" style={{ width: `${(s.watched / total) * 100}%` }} />}
              </button>
              <div className="library-meta">
                {s.englishTitle ? <h2 title={s.title}>{s.englishTitle}</h2> : <Title as="h2" text={s.title} />}
                <p className="muted">
                  {s.watched >= total ? "Watched" : s.watched ? `${s.watched} of ${total} watched` : `${total} episode${total === 1 ? "" : "s"}`}
                </p>
                <div className="toolbar">
                  <button onClick={() => watchSeries(s)}>
                    {s.watched >= total ? "Watch again" : resume && (resume.position > 5 || s.watched) ? `Resume ep ${resume.ep}` : "Play"}
                  </button>
                  {total > 1 && <select aria-label="Choose episode" value="" onChange={(e) => e.target.value && watchSeries(s, e.target.value)}>
                    <option value="">Episodes…</option>
                    {s.episodes.map((e) => <option key={e.key} value={e.key}>Episode {e.ep}{finished(e) ? " ✓" : ""}</option>)}
                  </select>}
                </div>
              </div>
            </article>
          );
        })}
      </div>
      <TikLockPanel onError={onError} />
    </>
  );
}

function SwipeFeed({ Title, items, start, onClose }: { Title: ComponentType<TitleProps>; items: FeedItem[]; start: number; onClose: () => void }) {
  const [active, setActive] = useState(start);
  const [muted, setMuted] = useState(false);
  const [paused, setPaused] = useState(false);
  const [captions, setCaptions] = useState(true);
  const scroller = useRef<HTMLDivElement>(null);
  const slides = useRef<(HTMLElement | null)[]>([]);

  const go = useCallback((index: number) => {
    const target = slides.current[Math.max(0, Math.min(items.length - 1, index))];
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [items.length]);

  useEffect(() => {
    slides.current[start]?.scrollIntoView({ block: "start" });
  }, [start]);

  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries)
        if (entry.isIntersecting && entry.intersectionRatio > 0.6) {
          const index = Number((entry.target as HTMLElement).dataset.index);
          setActive(index);
          setPaused(false);
        }
    }, { root, threshold: [0.6] });
    slides.current.forEach((slide) => slide && observer.observe(slide));
    return () => observer.disconnect();
  }, [items]);

  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowDown" || e.key === "PageDown") { e.preventDefault(); go(active + 1); }
      else if (e.key === "ArrowUp" || e.key === "PageUp") { e.preventDefault(); go(active - 1); }
      else if (e.key === " ") { e.preventDefault(); setPaused((p) => !p); }
      else if (e.key === "m") setMuted((m) => !m);
    };
    window.addEventListener("keydown", keys);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", keys); document.body.style.overflow = overflow; };
  }, [active, go, onClose]);

  return (
    <div className="swipe-feed" role="dialog" aria-label="Offline feed">
      <div className="swipe-scroller" ref={scroller}>
        {items.map((item, index) => (
          <section className="swipe-slide" key={item.episode.key + ":" + index} data-index={index} ref={(el) => { slides.current[index] = el; }}>
            {Math.abs(index - active) <= 1 ? (
              <FeedVideo item={item} active={index === active} paused={paused} muted={muted} captions={captions}
                onEnded={() => (index < items.length - 1 ? go(index + 1) : setPaused(true))}
                onTogglePause={() => setPaused((p) => !p)} />
            ) : (
              <img className="swipe-placeholder" src={`/api/thumbs/${item.episode.key}.jpg`} alt="" loading="lazy" />
            )}
            <div className="swipe-info">
              {item.series.englishTitle ? <h2>{item.series.englishTitle}</h2> : <Title as="h2" text={item.series.title} />}
              <p>Episode {item.episode.ep} of {item.series.episodes.length}</p>
            </div>
          </section>
        ))}
      </div>
      <div className="swipe-controls">
        <button onClick={onClose} aria-label="Close feed">✕</button>
        <button onClick={() => setMuted((m) => !m)} aria-pressed={muted}>{muted ? "Unmute" : "Mute"}</button>
        {items[active]?.episode.subtitles && <button onClick={() => setCaptions((c) => !c)} aria-pressed={captions}>CC</button>}
        <button onClick={() => go(active - 1)} disabled={active === 0} aria-label="Previous">▲</button>
        <button onClick={() => go(active + 1)} disabled={active >= items.length - 1} aria-label="Next">▼</button>
      </div>
    </div>
  );
}

function FeedVideo({ item, active, paused, muted, captions, onEnded, onTogglePause }: {
  item: FeedItem; active: boolean; paused: boolean; muted: boolean; captions: boolean;
  onEnded: () => void; onTogglePause: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [time, setTime] = useState(0), [duration, setDuration] = useState(item.episode.duration || 0);
  const lastSave = useRef(0);
  const save = useCallback((force = false) => {
    const v = video.current;
    if (!v || !v.duration || (!force && Date.now() - lastSave.current < 5000)) return;
    lastSave.current = Date.now();
    void fetch(`/api/downloads/${item.episode.key}/progress`, {
      method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ position: v.currentTime, duration: v.duration }),
    }).catch(() => {});
  }, [item.episode.key]);

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    if (active && !paused) v.play().catch(() => { v.muted = true; void v.play().catch(() => {}); });
    else { v.pause(); if (!active) save(true); }
  }, [active, paused, save]);
  useEffect(() => () => save(true), [save]);
  useEffect(() => {
    const track = video.current?.textTracks?.[0];
    if (track) track.mode = captions ? "showing" : "hidden";
  }, [captions, active]);

  const resumeAt = !finished(item.episode) && item.episode.position > 5 ? item.episode.position : 0;
  return (
    <>
      <video
        ref={video}
        className="swipe-video"
        src={`/offline/${item.episode.key}`}
        playsInline
        muted={muted}
        preload={active ? "auto" : "metadata"}
        onLoadedMetadata={(e) => { setDuration(e.currentTarget.duration); if (resumeAt && resumeAt < e.currentTarget.duration - 3) e.currentTarget.currentTime = resumeAt; }}
        onTimeUpdate={(e) => { setTime(e.currentTarget.currentTime); save(); }}
        onEnded={() => { save(true); onEnded(); }}
        onClick={onTogglePause}
      >
        {item.episode.subtitles && <track kind="subtitles" srcLang="en" label="English" src={`/api/subtitles/${item.episode.key}`} default />}
      </video>
      {paused && active && <button className="swipe-paused" onClick={onTogglePause} aria-label="Play">▶</button>}
      <input
        className="swipe-scrub" type="range" min={0} max={duration || 0} step={0.1} value={Math.min(time, duration || 0)}
        aria-label="Seek"
        onChange={(e) => { if (video.current) video.current.currentTime = Number(e.target.value); }}
      />
    </>
  );
}
