import AddSources from "./AddSources";
import React, {
  useEffect,
  useState,
  useRef,
  createContext,
  useContext,
} from "react";
import { createRoot } from "react-dom/client";
import Player from "./Player";
import Sources from "./Sources";
import { englishSourceName } from "../src/shared/model/sourceProfiles";
import { glossaryTranslate } from "./glossary";
import Library from "./Library";
import Updates, { type EpisodeChecks, type Show } from "./Updates";
import { PlaybackSources, sourceFor } from "./playback";
import "./style.css";
type Video = {
  id: number;
  video_id?: number;
  title: string;
  description?: string;
  cover?: string;
  tags?: string[];
  episode_count?: number;
  total_episodes?: number;
  episodes?: { ep_num: number; title: string }[];
  author?: { id: number; name: string };
};
type Progress = { id: number; ep: number; t: number; dur: number; at: number };
type Shared = {
  favs: number[];
  likes: number[];
  follows: number[];
  history: Progress[];
  searchHist: string[];
  blockedTags: string[];
  blockedCreators: (number | string)[];
  hideWatched: boolean;
  convertToHevc: boolean;
};
type Job = {
  key: string;
  id: number;
  ep: number;
  title: string;
  quality: string;
  status: string;
  progress: number;
  bytes: number;
  error?: string;
  transcoded?: boolean;
  subtitles?: {status: string; done?: number; total?: number; error?: string; warnings?: string[]; evidence?: {speech: number; ocr: number; embedded?: number}; coverage?: {embedded:number;translated:number;total:number;omitted?:number}; version?: number};
  sourceId?: string;
  position?: number;
  duration?: number;
  storageError?: string;
  media?: {root:string;relative:string};
};
let sourceScope = "";
async function api<T = any>(
  url: string,
  data?: unknown,
  method?: string,
  signal?: AbortSignal,
): Promise<T> {
  const r = await fetch(url, {
    signal,
    method: method || (data === undefined ? "GET" : "POST"),
    headers: { ...(data === undefined ? {} : { "Content-Type": "application/json" }), ...(sourceScope ? { "X-HGhub-Source": sourceScope } : {}) },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const v = await r.json();
  if (!r.ok) throw Error(v.error || `HTTP ${r.status}`);
  return v;
}
const catalog = (action: string, args: object = {}, signal?: AbortSignal) =>
  api("/api/catalog", { action, ...args }, undefined, signal);
const Translation = createContext({
  enabled: true,
  configured: false,
  showOriginal: false,
});
const cache = new Map<string, string>(),
  pending = new Map<string, Promise<string>>();
function translated(text: string) {
  if (cache.has(text)) return Promise.resolve(cache.get(text)!);
  let p = pending.get(text);
  if (!p) {
    p = api("/api/translate", { text })
      .then((r) => {
        cache.set(text, r.text);
        return r.text;
      })
      .finally(() => pending.delete(text));
    pending.set(text, p);
  }
  return p;
}
function tagNames(entries: unknown[]): string[] {
  const names = entries.flatMap(entry => {
    const value = typeof entry === "string" ? entry : (entry as { name?: unknown } | null)?.name;
    return typeof value === "string" && value.trim() ? [value.trim()] : [];
  });
  return [...new Set(names)];
}
function subtitleStatus(status: string) {
  return ({"reading-story":"Reading the full script for context","reading-embedded":"Reading existing subtitles","transcribing":"Recognizing speech","reading-subtitles":"Reading onscreen text","reconciling":"Translating and correcting","polishing":"Improving scene wording","waiting-download":"Waiting for download","paused":"Automatic generation paused","queued":"Queued","complete":"Ready","failed":"Needs retry","no-speech":"No speech found, so none were made"} as Record<string,string>)[status] || status;
}
function StorageSettings() {
  const [directory,setDirectory]=useState("");
  const [internal,setInternal]=useState("");
  const [message,setMessage]=useState("");
  const [saving,setSaving]=useState(false);
  const [automaticSubtitles, setAutomaticSubtitles] = useState<boolean | null>(null);
  const [savingSubtitles, setSavingSubtitles] = useState(false);
  useEffect(()=>{
    let alive=true;
    api("/api/storage").then(s=>{if(alive){setDirectory(s.directory);setInternal(s.internalDirectory);setAutomaticSubtitles(s.automaticSubtitles === true);}}).catch(e=>{if(alive)setMessage(e.message);});
    return ()=>{alive=false;};
  },[]);
  return <>
    <label className="check">
      <input type="checkbox" checked={automaticSubtitles === true}
        disabled={automaticSubtitles === null || savingSubtitles}
        onChange={async e => {
          const enabled = e.target.checked;
          setSavingSubtitles(true);
          setMessage("");
          try {
            const result = await api("/api/storage", {automaticSubtitles: enabled});
            setAutomaticSubtitles(result.automaticSubtitles);
            setMessage(enabled ? "New downloads will get generated English subtitles." : "Automatic subtitles are off.");
          } catch (error) {
            setMessage(error instanceof Error ? error.message : String(error));
          } finally {
            setSavingSubtitles(false);
          }
        }}
      />
      Automatically create English subtitles for new downloads
    </label>
    <p className="muted">Leave this off if the video already has subtitles you can use. Generate English subtitles for any episode from Downloads.</p>
    <label>Media folder on the Windows PC
      <input value={directory} onChange={e=>setDirectory(e.target.value)} placeholder="E:\Media\HGhubX" spellCheck={false} />
    </label>
    <button disabled={saving || !directory.trim()} onClick={async()=>{
      setSaving(true);setMessage("");
      try {const result=await api("/api/storage",{directory});setDirectory(result.directory);setMessage("Folder saved. Completed videos and English subtitles will be organized there automatically.");}
      catch(e){setMessage((e as Error).message);}
      finally{setSaving(false);}
    }}>{saving ? "Saving…" : "Save media folder / retry organization"}</button>
    {message && <p role="status">{message}</p>}
    <p className="muted">Point Plex at this folder. Videos use series/episode names with matching .eng.srt and .eng.vtt subtitle files. Changing the folder also relocates completed files after verifying the copy.</p>
    {internal && <p className="muted">Internal download staging and recognition checkpoints: {internal}</p>}
  </>;
}
type DownloadBatch = {
  key: string;
  status: string;
  ids: number[];
  cursor: number;
  queued: number;
  skipped: number;
  errors: { id: number; error: string }[];
  error?: string;
};

function batchIsPending(batch: DownloadBatch) {
  return batch.status === "queued" || batch.status === "waiting-source";
}

function BatchStatus() {
  const [items, setItems] = useState<DownloadBatch[] | null>(null);
  const [error, setError] = useState("");
  const [stopping, setStopping] = useState("");
  useEffect(() => {
    let alive = true;
    async function refresh() {
      try {
        const next = await api<DownloadBatch[]>("/api/download-batches");
        if (alive) { setItems(next); setError(""); }
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      }
    }
    void refresh();
    const timer = setInterval(refresh, 3000);
    return () => { alive = false; clearInterval(timer); };
  }, []);

  async function stop(batch: DownloadBatch) {
    setStopping(batch.key);
    try {
      await api("/api/download-batches", { stop: batch.key });
      setItems(await api<DownloadBatch[]>("/api/download-batches"));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setStopping("");
    }
  }

  function row(batch: DownloadBatch) {
    const label = batch.status === "waiting-source" ? "Waiting for its source"
      : batch.status === "queued" ? "Preparing episodes"
      : batch.status === "complete" ? "Queue prepared"
      : batch.status === "complete-with-errors" ? "Queue prepared with errors"
      : "Stopped adding episodes";
    return <article className="job" key={batch.key}>
      <p><strong>{label}</strong> · {batch.cursor}/{batch.ids.length} titles prepared · {batch.queued} episodes added · {batch.skipped} already in the library or queue</p>
      {batch.errors.length > 0 && <p className="error">{batch.errors.length} titles could not be read. Queue those titles to retry.</p>}
      {batch.error && <p className="error">{batch.error}</p>}
      {batchIsPending(batch) && (
        <button disabled={!!stopping} onClick={() => void stop(batch)}>Stop adding episodes</button>
      )}
    </article>;
  }

  const pending = items?.filter(batchIsPending) || [];
  const history = items?.filter(batch => !batchIsPending(batch)).reverse() || [];
  return <>
    {error && <p className="error" role="alert">{error}</p>}
    {!items && !error && <p role="status">Loading batches…</p>}
    {pending.length > 0 && <section aria-label="Preparing download batches">
      <h2>Preparing batches</h2>
      {pending.map(row)}
    </section>}
    {history.length > 0 && <details>
      <summary>Recent batches ({history.length})</summary>
      {history.map(row)}
    </details>}
  </>;
}

// Translates one catalog string: built-in glossary first (instant, no provider
// needed), then the configured provider. Returns the original while pending.
function useTranslatedText(text: string) {
  const config = useContext(Translation);
  const known = config.enabled ? glossaryTranslate(text) : null;
  const [value, setValue] = useState(known || cache.get(text) || text);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    setFailed(false);
    if (!config.enabled) { setValue(text); return; }
    const local = glossaryTranslate(text);
    if (local) { setValue(local); return; }
    setValue(cache.get(text) || text);
    if (config.configured && /[\u3400-\u9fff]/.test(text))
      translated(text)
        .then((v) => {
          if (alive) setValue(v);
        })
        .catch(() => {
          if (alive) setFailed(true);
        });
    return () => {
      alive = false;
    };
  }, [text, config.enabled, config.configured]);
  return { value, failed };
}
function TranslatedOption({ value, text }: { value: string; text: string }) {
  const { value: label } = useTranslatedText(text);
  return <option value={value} title={text}>{label}</option>;
}
function Text({
  text = "",
  as = "span",
}: {
  text?: string;
  as?: "span" | "p" | "h2";
}) {
  const config = useContext(Translation);
  const { value, failed } = useTranslatedText(text);
  const Tag = as;
  return (
    <Tag title={text}>
      {value}
      {config.showOriginal && value !== text && (
        <small className="original">{text}</small>
      )}
      {failed && <small className="original">Translation unavailable</small>}
    </Tag>
  );
}
const media = (url: string, image = false) =>
  `/media?u=${encodeURIComponent(url)}${image ? "&image=1" : ""}`;
const size = (n: number) => `${(n / 1024 ** 2).toFixed(1)} MB`;
function App() {
  const [ready, setReady] = useState(false),
    [password, setPassword] = useState(""),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [status, setStatus] = useState<any>({
      translation: { configured: false },
    }),
    [shared, setShared] = useState<Shared>({
      favs: [],
      likes: [],
      follows: [],
      history: [],
      searchHist: [],
      blockedTags: [],
      blockedCreators: [],
      hideWatched: false,
      convertToHevc: false,
    });
  const sharedRef = useRef(shared);
  sharedRef.current = shared;
  const sources = useRef<PlaybackSources | null>(null);
  if (!sources.current) sources.current = new PlaybackSources((id, ep, signal) => catalog("play", { id, ep }, signal));
  useEffect(() => () => sources.current?.clear(), []);
  const [order, setOrderState] = useState<string>(() => { try { return localStorage.getItem("hghubx-browse-order") || "source"; } catch { return "source"; } });
  const setOrder = (value: string) => { setOrderState(value); try { localStorage.setItem("hghubx-browse-order", value); } catch { /* private mode */ } };
  const [tab, setTab] = useState("browse"),
    [videos, setVideos] = useState<Video[]>([]),
    [loading, setLoading] = useState(false),
    [loadingMore, setLoadingMore] = useState(false),
    [page, setPage] = useState(1),
    [pages, setPages] = useState(1),
    [query, setQuery] = useState(""),
    [search, setSearch] = useState(""),
    [scope, setScope] = useState("feed"),
    [category, setCategory] = useState(""),
    [indexedTags, setIndexedTags] = useState<string[]>([]),
    [tagPickerOpen, setTagPickerOpen] = useState(false),
    [editingBlockedTags, setEditingBlockedTags] = useState(false),
    [tagChanges, setTagChanges] = useState<Record<string, boolean>>({}),
    [savingTags, setSavingTags] = useState(false),
    [loadingTags, setLoadingTags] = useState(false),
    [tagIndex, setTagIndex] = useState<{status: string; scanned: number; pages: number; tags: {name: string; count: number}[]} | null>(null),
    [englishSearch, setEnglishSearch] = useState(true);
  const [detail, setDetail] = useState<Video | null>(null),
    [episode, setEpisode] = useState(1),
    [quality, setQuality] = useState("standard"),
    [stream, setStream] = useState(""),
    [loadedEpisode, setLoadedEpisode] = useState(1),
    [continuePlayback, setContinuePlayback] = useState(false),
    [playLoading, setPlayLoading] = useState(false),
    [jobs, setJobs] = useState<Job[]>([]),
    [offline, setOffline] = useState<Job | null>(null),
    [checks, setChecks] = useState<EpisodeChecks | null>(null),
    [selection, setSelection] = useState<number[]>([]);
  // Endless scrolling for Discover, Favorites and Continue watching.
  const appendRef = useRef(false), moreRef = useRef<HTMLDivElement | null>(null);
  const loadMore = () => {
    if (loading || loadingMore || page >= pages) return;
    appendRef.current = true;
    setPage((p) => p + 1);
  };
  const loadMoreRef = useRef(loadMore);
  loadMoreRef.current = loadMore;
  useEffect(() => {
    const el = moreRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    // A fresh observer reports right away, so a short page that leaves the end in view keeps filling.
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) loadMoreRef.current();
    }, { rootMargin: "800px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [loading, loadingMore, tab, detail, videos.length, pages]);
  const queue = jobs.filter(job => job.status === "downloading" || job.status === "converting")
    .concat(jobs.filter(job => job.status === "queued"));
  const interrupted = jobs.filter(job => job.status === "failed" || job.status === "cancelled").reverse();
  const downloaded = jobs.filter(job => job.status === "complete");
  const subtitleJobs = jobs.filter(job => job.subtitles && !["complete", "no-speech"].includes(job.subtitles.status));
  const subtitleFailed = subtitleJobs.filter(job => job.subtitles!.status === "failed").length;
  const silentEpisodes = jobs.filter(job => job.subtitles?.status === "no-speech").length;
  const subtitlePending = subtitleJobs.filter(job => !["failed", "paused"].includes(job.subtitles!.status)).length;

  function openQueue() {
    setTab("queue");
    setDetail(null);
    setOffline(null);
    setPage(1);
  }

  const [translate, setTranslate] = useState(
      localStorage.getItem("english-translate") !== "false",
    ),
    [original, setOriginal] = useState(
      localStorage.getItem("english-original") === "true",
    );
  const [blockTags, setBlockTags] = useState(""),
    [blockCreators, setBlockCreators] = useState("");
  const tell = (e: unknown) =>
    setError(e instanceof Error ? e.message : String(e));
  async function bootstrap() {
    const [s, p] = await Promise.all([
      api("/api/status"),
      api<Shared>("/api/state"),
    ]);
    sourceScope = s.sources?.activeSourceId || "no-source";
    // With no source to browse, open the offline library instead of an empty catalog.
    if (!s.sources?.activeSourceId)
      api<{ series: unknown[] }>("/api/library")
        .then((l) => { if (l.series?.length) setTab((current) => (current === "browse" ? "library" : current)); })
        .catch(() => {});
    const activeSource = s.sources?.sources?.find((source: any) => source.active);
    if (activeSource?.capabilities?.catalog?.categories) {
      try { const categories = await catalog("categories"); s.categories = categories.items || []; } catch {}
    }
    setStatus(s);
    setShared(p);
    setBlockTags(p.blockedTags.join(", "));
    setBlockCreators(p.blockedCreators.join(", "));
    setReady(true);
    // A show from another source, picked on New episodes: the source has now been switched.
    try {
      const wanted = JSON.parse(sessionStorage.getItem("hghubx-open") || "null");
      sessionStorage.removeItem("hghubx-open");
      if (wanted?.sourceId === sourceScope) {
        void api("/api/episode-checks", { action: "seen", sourceId: wanted.sourceId, id: wanted.id }).catch(() => {});
        await open({ id: wanted.id, title: "" }, wanted.ep);
      }
    } catch { /* private mode */ }
  }
  useEffect(() => {
    bootstrap().catch(() => {});
  }, []);
  async function patch(data: Partial<Shared>) {
    const next = await api<Shared>("/api/state", data);
    setShared(next);
    return next;
  }
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    const refresh = () =>
      api<Job[]>("/api/downloads")
        .then((v) => {
          if (alive) setJobs(v);
        })
        .catch(tell);
    refresh();
    const timer = setInterval(refresh, 3000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [ready]);
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    // Endless scrolling: when the next page was asked for by scrolling, add it to what is
    // already shown instead of replacing it. Any other change (tab, search, filter) starts over at page 1.
    const append = appendRef.current && page > 1;
    appendRef.current = false;
    if (append) setLoadingMore(true);
    else setLoading(true);
    setError("");
    (async () => {
      let r;
      if (tab === "favorites" || tab === "history") {
        const watchedAt = new Map(sharedRef.current.history.map((h) => [h.id, h.at || 0]));
        let ids =
          tab === "favorites"
            ? [...sharedRef.current.favs]
            : [...sharedRef.current.history].sort((a, b) => (b.at || 0) - (a.at || 0)).map((h) => h.id);
        // Orders that need the whole list are applied before paging.
        if (order === "oldest") ids.reverse();
        if (order === "watched") ids.sort((a, b) => (watchedAt.get(b) || 0) - (watchedAt.get(a) || 0));
        const slice = ids.slice((page - 1) * 20, page * 20);
        const results = await Promise.allSettled(
          slice.map((id) => catalog("detail", { id })),
        );
        r = {
          items: results
            .filter(
              (x): x is PromiseFulfilledResult<any> => x.status === "fulfilled",
            )
            .map((x) => x.value),
          pagination: { pages: Math.ceil(ids.length / 20) || 1 },
        };
      } else if (tab === "browse")
        r = await catalog(
          search
            ? "search"
            : scope === "category"
              ? "category"
              : scope === "tag"
                ? "tag"
                : scope === "indexedTag"
                  ? "indexedTag"
                  : scope === "rank"
                  ? "rank"
                  : "feed",
          {
            page,
            size: 20,
            q: search,
            cate: category,
            tag: category,
            kind: "hot",
          },
        );
      else return;
      if (alive) {
        const next = (r.items || r.videos || []).map((v: Video) => ({
          ...v,
          id: v.id || v.video_id,
        }));
        if (append)
          setVideos((prev) => {
            const seen = new Set(prev.map((v) => v.id));
            return [...prev, ...next.filter((v: Video) => !seen.has(v.id))];
          });
        else setVideos(next);
        setPages(r.pagination?.pages || 1);
      }
    })()
      .catch((e) => {
        if (alive) tell(e);
      })
      .finally(() => {
        if (alive) {
          setLoading(false);
          setLoadingMore(false);
        }
      });
    return () => {
      alive = false;
    };
  }, [ready, tab, page, search, scope, category, scope === "indexedTag" ? tagIndex?.scanned : undefined, tab === "browse" ? "" : order]);
  useEffect(() => {
    if (!detail) {
      setStream("");
      sources.current!.clear();
      return;
    }
    let alive = true;
    sources.current!.activate(detail.id, episode);
    setPlayLoading(true);
    setError("");
    sources.current!.get(detail.id, episode)
      .then((info) => {
        if (alive) {
          const url = sourceFor(info, quality);
          if (!url) throw Error("This episode has no playable stream");
          setLoadedEpisode(episode);
          setStream(url);
        }
      })
      .catch((e) => {
        if (alive) { setStream(""); tell(e); }
      })
      .finally(() => {
        if (alive) setPlayLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [detail?.id, episode, quality]);
  // New episodes are found by the server; this keeps the counts on screen current.
  const checking = !!checks?.running;
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    const refresh = () => api<EpisodeChecks>("/api/episode-checks").then((v) => { if (alive && Array.isArray(v?.shows)) setChecks(v); }).catch(() => {});
    void refresh();
    const timer = setInterval(refresh, checking ? 1500 : 60000);
    return () => { alive = false; clearInterval(timer); };
  }, [ready, checking, tab]);
  const newEpisodes = new Map((checks?.shows || []).filter((s) => s.newCount > 0).map((s) => [s.key, s.newCount]));
  async function episodeChecks(input: object) {
    try { setChecks(await api<EpisodeChecks>("/api/episode-checks", input)); } catch (e) { tell(e); }
  }
  async function openShow(show: Show) {
    if (show.active) return open({ id: show.id, title: show.title }, show.newCount ? show.seen + 1 : undefined);
    try {
      await api("/api/sources", { action: "sourceActivate", id: show.sourceId });
      sessionStorage.setItem("hghubx-open", JSON.stringify({ sourceId: show.sourceId, id: show.id, ep: show.newCount ? show.seen + 1 : undefined }));
      location.reload();
    } catch (e) { tell(e); }
  }
  async function downloadNew(show: Show, episodes: number[]) {
    try {
      for (const ep of episodes) await api("/api/downloads", { id: show.id, ep, title: show.title, quality: "auto" });
      setNotice(`${episodes.length} episode(s) added to the download queue`);
      await episodeChecks({ action: "seen", sourceId: show.sourceId, id: show.id });
    } catch (e) { tell(e); }
    setJobs(await api<Job[]>("/api/downloads").catch(() => jobs));
  }
  async function open(v: Video, ep?: number) {
    setError("");
    setOffline(null);
    try {
      const latest = await api<Shared>("/api/state");
      setShared(latest);
      const d = await catalog("detail", { id: v.id });
      setStream("");
      setContinuePlayback(false);
      setSelection([]);
      setEpisode(ep || latest.history.find((h) => h.id === v.id)?.ep || 1);
      setDetail(d);
      if (checks?.shows.some((s) => s.key === `${sourceScope}:${v.id}` && s.newCount))
        void episodeChecks({ action: "seen", sourceId: sourceScope, id: v.id, count: d.episodes?.length });
    } catch (e) {
      tell(e);
    }
  }
  async function find(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    let q = query.trim();
    if (!q) {
      setSearch("");
      return;
    }
    try {
      if (
        englishSearch &&
        status.translation.configured &&
        !/[\u3400-\u9fff]/.test(q)
      )
        q = (await api("/api/translate", { text: q, language: "Chinese" }))
          .text;
      setSearch(q);
      setTab("browse");
      setPage(1);
      await patch({
        searchHist: [
          query,
          ...sharedRef.current.searchHist.filter((x) => x !== query),
        ].slice(0, 12),
      });
    } catch (e) {
      tell(e);
    }
  }
  useEffect(() => {
    if ((!tagPickerOpen && scope !== "indexedTag") || tagIndex?.status !== "scanning") return;
    let alive = true;
    const timer = setInterval(() => {
      void api<NonNullable<typeof tagIndex>>("/api/catalog-tags").then(index => {
        if (alive) setTagIndex(index);
      }).catch(() => {});
    }, 2500);
    return () => { alive = false; clearInterval(timer); };
  }, [tagPickerOpen, scope, tagIndex?.status]);

  async function startTagIndex(refresh = false) {
    setLoadingTags(true);
    try {
      setTagIndex(await api("/api/catalog-tags", { refresh }));
    } catch (error) { tell(error); }
    finally { setLoadingTags(false); }
  }

  async function saveBlockedTags() {
    const blocked = new Set(sharedRef.current.blockedTags);
    for (const [tag, checked] of Object.entries(tagChanges)) {
      if (checked) blocked.add(tag);
      else blocked.delete(tag);
    }
    if (blocked.size > 1000) {
      tell(new Error("You can block up to 1,000 tags per source."));
      return;
    }
    setSavingTags(true);
    try {
      const saved = await patch({ blockedTags: [...blocked] });
      setBlockTags(saved.blockedTags.join(", "));
      if ((scope === "tag" || scope === "indexedTag") && blocked.has(category)) {
        setScope("feed");
        setPage(1);
      }
      setTagChanges({});
      setEditingBlockedTags(false);
      setNotice("Blocked tags saved");
    } catch (error) { tell(error); }
    finally { setSavingTags(false); }
  }

  function tagButton(tag: string, source: "tag" | "indexedTag", count?: number) {
    const blocked = shared.blockedTags.includes(tag);
    if (editingBlockedTags) {
      const checked = Object.prototype.hasOwnProperty.call(tagChanges, tag) ? tagChanges[tag] : blocked;
      return <label className="check" key={tag}>
        <input type="checkbox" checked={checked} disabled={savingTags} onChange={event => {
          const selected = event.target.checked;
          setTagChanges(changes => ({ ...changes, [tag]: selected }));
        }} />
        <Text text={tag} />{count !== undefined && " (" + count + ")"}
      </label>;
    }
    return <button key={tag} disabled={blocked} onClick={() => {
      setCategory(tag);
      setScope(source);
      setSearch("");
      setPage(1);
      setTagPickerOpen(false);
    }}><Text text={tag} />{count !== undefined && " (" + count + ")"}{blocked && " · Blocked"}</button>;
  }

  async function toggleTagPicker() {
    setTagPickerOpen(open => !open);
    const active = status.sources?.sources?.find((source: any) => source.active);
    if (tagPickerOpen || loadingTags || indexedTags.length) return;
    if (active?.capabilities?.catalog?.tags === false) {
      await startTagIndex();
      return;
    }
    setLoadingTags(true);
    try {
      const directory = await catalog("tags");
      const entries = (directory.categories || []).flatMap((group: { tags?: unknown[] }) => group.tags || []);
      const names = tagNames([...entries, ...(directory.items || []), ...(directory.tags || [])]);
      setIndexedTags(names);
      if (!names.length) setTagIndex(await api("/api/catalog-tags", {}));
    } catch {
      try { setTagIndex(await api("/api/catalog-tags", {})); } catch (error) { tell(error); }
    } finally {
      setLoadingTags(false);
    }
  }
  async function startBatch(saved = false) {
    try {
      const batch = await api<DownloadBatch>("/api/download-batches", saved ? {saved:true} : {id:detail?.id});
      setNotice(saved ? `${batch.ids.length} saved ${batch.ids.length === 1 ? "title" : "titles"} in the batch queue` : "Whole series added to the batch queue");
      openQueue();
    } catch(e) {tell(e);}
  }
  async function makeSubtitles(job: Job, regenerate = false) {
    try {
      const updated = await api<Job>(`/api/subtitles/${job.key}`, { regenerate });
      setJobs(current => current.map(item => item.key === updated.key ? { ...item, subtitles: updated.subtitles } : item));
      setNotice("English subtitle generation requested");
    } catch (error) { tell(error); }
  }
  async function removeSubtitles(job: Job) {
    try {
      const updated = await api<Job>(`/api/subtitles/${job.key}`, undefined, "DELETE");
      setJobs(current => current.map(item => item.key === updated.key ? { ...item, subtitles: updated.subtitles } : item));
    } catch (error) { tell(error); }
  }
  async function clearSubtitles(onlyFailed: boolean) {
    try { setJobs(await api<Job[]>(`/api/subtitle-queue${onlyFailed ? "?only=failed" : ""}`, undefined, "DELETE")); }
    catch (error) { tell(error); }
  }
  async function rebuildShowSubtitles(id: number, resetContext = false) {
    try {
      const queued = await api<Job[]>("/api/subtitle-series", { id, resetContext });
      const byKey = new Map(queued.map(job => [job.key, job]));
      setJobs(current => current.map(job => byKey.get(job.key) ?? job));
      setDetail(null);
      setOffline(null);
      setTab("subtitles");
      setNotice((resetContext ? "Show context reset. " : "") + "English subtitles requested for " + queued.length + " episode(s)");
    } catch (error) { tell(error); }
  }
  async function download(episodes: number[]) {
    if (!detail) return;
    setError("");
    try {
      for (const ep of episodes)
        await api("/api/downloads", {
          id: detail.id,
          ep,
          title: detail.title,
          quality: "auto",
        });
      setNotice(`${episodes.length} episode(s) added to the download queue`);
      setJobs(await api("/api/downloads"));
    } catch (e) {
      tell(e);
    }
  }
  async function jobAction(j: Job, action: string) {
    try {
      if (action === "retry" || action === "redownload")
        await api("/api/downloads", {
          id: j.id,
          sourceId: j.sourceId || "legacy",
          redownload: action === "redownload",
          ep: j.ep,
          title: j.title,
          quality: "auto",
        });
      else
        await api(
          `/api/downloads/${j.key}${action === "cancel" ? "/cancel" : ""}`,
          action === "cancel" ? {} : undefined,
          action === "cancel" ? "POST" : "DELETE",
        );
      setJobs(await api("/api/downloads"));
    } catch (e) {
      tell(e);
    }
  }
  const progress = (id: number, ep: number, t: number, dur: number) => {
    void patch({ history: [{ id, ep, t, dur, at: Date.now() }] }).catch(tell);
  };
  const episodesOf = (v: Video) => Number(v.episode_count || v.total_episodes || 1);
  const watchedIds = new Set(shared.history.map((h) => h.id));
  const pageOrders: Record<string, (a: Video, b: Video) => number> = {
    most: (a, b) => episodesOf(b) - episodesOf(a),
    fewest: (a, b) => episodesOf(a) - episodesOf(b),
    title: (a, b) => String(a.title || "").localeCompare(String(b.title || ""), "zh-Hans-u-co-pinyin"),
    unwatched: (a, b) => Number(watchedIds.has(a.id)) - Number(watchedIds.has(b.id)),
  };
  const visible = videos.filter(
    (v) =>
      (tab === "history" ||
        !shared.hideWatched ||
        !shared.history.some((h) => h.id === v.id)) &&
      !v.tags?.some((t) => typeof t === "string" && shared.blockedTags.includes(t.trim())) &&
      !shared.blockedCreators.some(
        (c) => String(c) === String(v.author?.id) || c === v.author?.name,
      ),
  );
  if (pageOrders[order]) visible.sort(pageOrders[order]);
  if (!ready)
    return (
      <main className="signin">
        <h1>
          HGhubX <em>English</em>
        </h1>
        <p>Your private video library, shared across your PC and iPad.</p>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setError("");
            try {
              await api("/auth", { password });
              setPassword("");
              await bootstrap();
            } catch (e) {
              tell(e);
            }
          }}
        >
          <label>
            Server access password
            <input
              autoFocus
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </label>
          <button>Sign in</button>
        </form>
        <p className="muted">
          Use the password printed on the Windows server’s first launch.
        </p>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
      </main>
    );
  return (
    <Translation.Provider
      value={{
        enabled: translate,
        configured: status.translation.configured,
        showOriginal: original,
      }}
    >
      <div className="app">
        <header>
          <a href="/" className="brand">
            HGhubX <em>English</em>
          </a>
          <span className="muted">Private library</span>
        </header>
        {(() => {
          // Four main sections; Browse and Downloads each have their own sub-views.
          const go = (k: string) => { setTab(k); setDetail(null); setOffline(null); setPage(1); };
          const pending = queue.length + subtitlePending;
          const groups: { key: string; label: string; views: [string, string][] }[] = [
            { key: "library", label: "Library", views: [["library", "Library"]] },
            { key: "browse", label: checks?.newShows ? `Browse (${checks.newShows} new)` : "Browse", views: [["browse", "Discover"], ["favorites", "Favorites"], ["updates", checks?.newShows ? `New episodes (${checks.newShows})` : "New episodes"], ["history", "Continue watching"]] },
            { key: "downloads", label: pending ? `Downloads (${pending})` : "Downloads", views: [
              ["queue", queue.length ? `Downloading (${queue.length})` : "Downloading"],
              ["subtitles", subtitlePending ? `Subtitles (${subtitlePending})` : "Subtitles"],
              ["downloads", "Finished"],
            ] },
            { key: "settings", label: "Settings", views: [["settings", "Settings"]] },
          ];
          const current = groups.find((g) => g.views.some(([k]) => k === tab)) || groups[1];
          return (
            <>
              <nav>
                {groups.map((g) => (
                  <button
                    key={g.key}
                    className={g === current ? "active" : ""}
                    aria-current={g === current ? "page" : undefined}
                    onClick={() => go(g === current ? tab : g.key === "downloads" ? (queue.length ? "queue" : subtitlePending ? "subtitles" : "downloads") : g.views[0][0])}
                  >
                    {g.label}
                  </button>
                ))}
              </nav>
              {current.views.length > 1 && (
                <nav className="subnav" aria-label={`${current.label} views`}>
                  {current.views.map(([k, label]) => (
                    <button key={k} className={tab === k ? "active" : ""} aria-current={tab === k ? "page" : undefined} onClick={() => go(k)}>
                      {label}
                    </button>
                  ))}
                </nav>
              )}
            </>
          );
        })()}
        <Sources initial={status.sources} onError={tell} onManage={() => { setTab("settings"); setDetail(null); setOffline(null); }} />
        {error && (
          <div role="alert" className="error">
            {error}
            <button onClick={() => setError("")}>Dismiss</button>
          </div>
        )}
        {notice && (
          <div role="status" className="notice">
            {notice}
            <button onClick={() => setNotice("")}>Dismiss</button>
          </div>
        )}
        <main>
          {!status.translation.configured && (
            <p className="notice">
              English menus are ready. Catalog translation needs an Ollama or
              hosted provider configured on the Windows server. See the setup
              guide.
            </p>
          )}
          {offline && (
            <section className="detail">
              <button onClick={() => setOffline(null)}>Close player</button>
              <h2>
                <Text text={offline.title} />
              </h2>
              <Player
                key={offline.id}
                sourceId={`${offline.id}:${offline.ep}`}
                url={`/offline/${offline.key}`}
                subtitles={jobs.find(j=>j.key===offline.key)?.subtitles?.status === "complete" ? `/api/subtitles/${offline.key}` : undefined}
                autoPlay={continuePlayback}
                onEnded={() => {
                  const next = jobs.find((job) => (job.sourceId || "legacy") === (offline.sourceId || "legacy") && job.id === offline.id && job.ep === offline.ep + 1 && job.status === "complete");
                  if (next) { setContinuePlayback(true); setOffline(next); }
                }}
                start={
                  offline.position || 0
                }
                onProgress={(t, d) => { void api(`/api/downloads/${offline.key}/progress`, { position: t, duration: d }).catch(tell); }}
              />
            </section>
          )}
          {detail && (
            <section className="detail">
              <div className="toolbar">
                <button onClick={() => setDetail(null)}>Back to library</button>
                <button
                  onClick={() =>
                    patch({
                      favs: shared.favs.includes(detail.id)
                        ? shared.favs.filter((x) => x !== detail.id)
                        : [detail.id, ...shared.favs],
                    }).catch(tell)
                  }
                >
                  {shared.favs.includes(detail.id) ? "★ Saved" : "☆ Favorite"}
                </button>
              </div>
              <Text as="h2" text={detail.title} />
              <Text as="p" text={detail.description} />
              <div className="toolbar">
                <label>
                  Episode
                  <select
                    value={episode}
                    onChange={(e) => setEpisode(Number(e.target.value))}
                  >
                    {Array.from(
                      {
                        length: Math.min(
                          detail.episode_count || detail.total_episodes || 1,
                          10000,
                        ),
                      },
                      (_, i) => (
                        <option key={i} value={i + 1}>
                          Episode {i + 1}
                        </option>
                      ),
                    )}
                  </select>
                </label>
                <label>
                  Playback quality
                  <select
                    value={quality}
                    onChange={(e) => setQuality(e.target.value)}
                  >
                    <option value="standard">Standard (most compatible)</option>
                    <option value="hevc">
                      HEVC / high quality if available
                    </option>
                  </select>
                </label>
                <button onClick={() => download([episode])}>
                  Download episode
                </button>
                <button onClick={() => startBatch()}>Download whole series</button>
                <button onClick={() => rebuildShowSubtitles(detail.id)}>Rebuild subtitles for this show</button>
                <button onClick={() => rebuildShowSubtitles(detail.id, true)}>Reset subtitle context and rebuild</button>
                <button onClick={async () => {
                  try {
                    const job = await api<Job>("/api/downloads", {id:detail.id, ep:episode, title:detail.title, quality:"auto"});
                    if(job.status === "complete") await makeSubtitles(job, true);
                    else { await api(`/api/subtitle-requests/${job.key}`, {}); setNotice("Downloading this episode, then generating English subtitles"); }
                    setJobs(await api("/api/downloads"));
                  } catch(e) {tell(e);}
                }}>Create English subtitles</button>
                <small>Downloads automatically choose the best available source.</small>
              </div>
              {playLoading && (
                <p>Loading stream…</p>
              )}
              {(
                stream && (
                  <Player
                    key={detail.id}
                    sourceId={`${detail.id}:${loadedEpisode}`}
                    url={stream}
                    subtitles={(() => {const j=jobs.find(j=>j.sourceId===sourceScope && j.id===detail.id && j.ep===loadedEpisode && j.subtitles?.status==="complete");return j ? `/api/subtitles/${j.key}` : undefined;})()}
                    autoPlay={continuePlayback}
                    onPrepareNext={() => {
                      if (loadedEpisode === episode && episode < (detail.episode_count || detail.total_episodes || 1))
                        void sources.current!.prepare(detail.id, episode + 1, quality).catch(() => {});
                    }}
                    onEnded={() => {
                      if (loadedEpisode < (detail.episode_count || detail.total_episodes || 1)) {
                        setContinuePlayback(true); setEpisode(loadedEpisode + 1);
                      }
                    }}
                    onRefreshSource={async (reason) => {
                      const info = await sources.current!.get(detail.id, loadedEpisode, true);
                      const next = reason === "media" && info.video_url ? info.video_url : sourceFor(info, quality);
                      if (!next) throw Error("This episode has no available stream. Try another episode.");
                      return next;
                    }}
                    start={
                      shared.history.find(
                        (h) => h.id === detail.id && h.ep === loadedEpisode,
                      )?.t || 0
                    }
                    onProgress={(t, d) => progress(detail.id, loadedEpisode, t, d)}
                  />
                )
              )}
              <details>
                <summary>Select episodes to download</summary>
                <div className="episodes">
                  {Array.from(
                    {
                      length: Math.min(
                        detail.episode_count || detail.total_episodes || 1,
                        10000,
                      ),
                    },
                    (_, i) => (
                      <label key={i}>
                        <input
                          type="checkbox"
                          checked={selection.includes(i + 1)}
                          onChange={(e) =>
                            setSelection(
                              e.target.checked
                                ? [...selection, i + 1]
                                : selection.filter((n) => n !== i + 1),
                            )
                          }
                        />
                        {i + 1}
                      </label>
                    ),
                  )}
                </div>
                <button
                  disabled={!selection.length}
                  onClick={() => download(selection)}
                >
                  Queue {selection.length} selected
                </button>
              </details>
            </section>
          )}
          {["browse", "favorites", "history"].includes(tab) && !detail && (
            <>
              {tab === "favorites" && <button disabled={!shared.favs.length} onClick={() => { setTab("updates"); void episodeChecks({ action: "check" }); }}>Check for new episodes</button>}
              {tab === "favorites" && <button disabled={!shared.favs.length} onClick={() => startBatch(true)}>Download all saved titles</button>}
              <div className="toolbar">
                <h1>
                  {tab === "favorites"
                    ? "Favorites"
                    : tab === "history"
                      ? "Continue watching"
                      : "Discover"}
                </h1>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={shared.hideWatched}
                    onChange={(e) =>
                      patch({ hideWatched: e.target.checked }).catch(tell)
                    }
                  />
                  Hide watched
                </label>
                <select aria-label="Order" value={tab === "browse" && ["oldest", "watched"].includes(order) ? "source" : tab === "history" && order === "watched" ? "source" : order} onChange={(e) => { setOrder(e.target.value); setPage(1); }}>
                  <option value="source">{tab === "favorites" ? "Recently saved" : tab === "history" ? "Recently watched" : "Source order"}</option>
                  {tab !== "browse" && <option value="oldest">{tab === "favorites" ? "Oldest saved" : "Least recently watched"}</option>}
                  {tab === "favorites" && <option value="watched">Recently watched</option>}
                  <option value="unwatched">Not watched first</option>
                  <option value="most">Most episodes</option>
                  <option value="fewest">Fewest episodes</option>
                  <option value="title">Title A–Z (original title)</option>
                </select>
              </div>
              {tab === "browse" && (
                <>
                  <form className="search" onSubmit={find}>
                    <input
                      aria-label="Search videos"
                      placeholder="Search videos…"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                    <button>Search</button>
                    <button
                      type="button"
                      onClick={() => {
                        setSearch("");
                        setQuery("");
                        setPage(1);
                      }}
                    >
                      Clear
                    </button>
                  </form>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={englishSearch}
                      onChange={(e) => setEnglishSearch(e.target.checked)}
                    />
                    Translate English searches to Chinese
                  </label>
                  <div className="toolbar">
                    <button
                      onClick={() => {
                        setScope("feed");
                        setSearch("");
                        setPage(1);
                      }}
                    >
                      Latest
                    </button>
                    <button
                      onClick={() => {
                        setScope("rank");
                        setSearch("");
                        setPage(1);
                      }}
                    >
                      Popular
                    </button>
                    <button
                      aria-expanded={tagPickerOpen}
                      onClick={() => void toggleTagPicker()}
                    >
                      Browse tags
                    </button>
                    <select
                      aria-label="Category"
                      value={scope === "category" ? category : ""}
                      onChange={(e) => {
                        setCategory(e.target.value);
                        setScope(e.target.value ? "category" : "feed");
                        setSearch("");
                        setPage(1);
                      }}
                    >
                      <option value="">All categories</option>
                      {(status.categories?.length ? status.categories : status.sources?.sources?.find((s: any) => s.active)?.catalog?.channels || []).map((c: any) => <TranslatedOption key={c.id} value={c.id} text={String(c.labelEn || c.label || c.name || "")} />)}
                    </select>
                  </div>
                  {(scope === "tag" || scope === "indexedTag") && (
                    <div className="toolbar">
                      <span>Tag <Text text={category} /></span>
                      <button onClick={() => {
                        setScope("feed");
                        setPage(1);
                      }}>Clear tag</button>
                    </div>
                  )}
                  {tagPickerOpen && (
                    <section aria-label="Tag filters">
                      <div className="toolbar">
                        {editingBlockedTags ? <>
                          <button disabled={savingTags || !Object.keys(tagChanges).length} onClick={() => void saveBlockedTags()}>Save blocked tags</button>
                          <button disabled={savingTags} onClick={() => {
                            setTagChanges({});
                            setEditingBlockedTags(false);
                          }}>Cancel</button>
                        </> : <button onClick={() => setEditingBlockedTags(true)}>Select tags to block</button>}
                      </div>
                      {editingBlockedTags && shared.blockedTags.length > 0 && <>
                        <h2>Blocked tags</h2>
                        <div className="toolbar">{shared.blockedTags.map(tag => tagButton(tag, "tag"))}</div>
                      </>}
                      {loadingTags && <p role="status">Loading source tags…</p>}
                      {indexedTags.length > 0 && (
                        <>
                          <h2>Source tags</h2>
                          <div className="toolbar">{indexedTags.filter(tag => !editingBlockedTags || !shared.blockedTags.includes(tag)).map(tag => tagButton(tag, "tag"))}</div>
                        </>
                      )}
                      {!tagIndex && !loadingTags && indexedTags.length > 0 && <button onClick={() => void startTagIndex()}>Scan catalog for more tags</button>}
                      {tagIndex && (
                        <>
                          <h2>Catalog tags</h2>
                          <p role="status">{tagIndex.status === "complete" ? "Catalog index ready" :
                            tagIndex.status === "scanning" ? "Scanning catalog" :
                            tagIndex.status === "limited" ? "Index covers part of this catalog" : "Catalog scan paused"}
                            {tagIndex.pages > 0 && " · " + tagIndex.scanned + "/" + tagIndex.pages + " pages"}
                          </p>
                          {tagIndex.status !== "scanning" && <button disabled={loadingTags} onClick={() => void startTagIndex(tagIndex.status !== "paused")}>
                            {tagIndex.status === "paused" ? "Resume scan" : "Refresh tag index"}
                          </button>}
                          <div className="toolbar">{tagIndex.tags.filter(({name}) => !editingBlockedTags || (!shared.blockedTags.includes(name) && !indexedTags.includes(name))).map(({name, count}) => tagButton(name, "indexedTag", count))}</div>
                          {tagIndex.status === "complete" && !tagIndex.tags.length && <p>No tags were found in this catalog.</p>}
                        </>
                      )}
                    </section>
                  )}
                </>
              )}
              {loading ? (
                <p role="status">Loading videos…</p>
              ) : (
                <>
                  <div className="grid">
                    {visible.map((v) => (
                      <article key={v.id}>
                        <button className="card" onClick={() => open(v)}>
                          {v.cover && (
                            <img
                              src={media(v.cover, true)}
                              alt=""
                              loading="lazy"
                            />
                          )}
                          <div>
                            <Text as="h2" text={v.title} />
                            {newEpisodes.has(`${sourceScope}:${v.id}`) && <strong className="new-episodes">{newEpisodes.get(`${sourceScope}:${v.id}`)} new</strong>}
                            <p className="muted">
                              {v.episode_count || v.total_episodes || 1}{" "}
                              episodes · <Text text={v.author?.name || "HGhubX"} />
                            </p>
                            <p>
                              {v.tags?.slice(0, 3).map((t) => (
                                <Text key={t} text={t} />
                              ))}
                            </p>
                            {shared.history.find((h) => h.id === v.id) && (
                              <small>
                                Resume episode{" "}
                                {shared.history.find((h) => h.id === v.id)?.ep}
                              </small>
                            )}
                          </div>
                        </button>
                        <button
                          className="favorite"
                          aria-label={`Favorite ${v.title}`}
                          onClick={() =>
                            patch({
                              favs: shared.favs.includes(v.id)
                                ? shared.favs.filter((x) => x !== v.id)
                                : [v.id, ...shared.favs],
                            }).catch(tell)
                          }
                        >
                          {shared.favs.includes(v.id) ? "★ Saved" : "☆ Save"}
                        </button>
                        {tab === "favorites" && <>
                          <button onClick={() => rebuildShowSubtitles(v.id)}>Rebuild show subtitles</button>
                          <button onClick={() => rebuildShowSubtitles(v.id, true)}>Reset subtitle context and rebuild</button>
                        </>}
                      </article>
                    ))}
                  </div>
                  {!visible.length && (
                    <p>
                      No videos here. Try another search or change your filters.
                    </p>
                  )}
                  <div className="toolbar pagination" ref={moreRef}>
                    {page < pages ? (
                      <button disabled={loadingMore} onClick={loadMore}>
                        {loadingMore ? "Loading more…" : "Load more"}
                      </button>
                    ) : (
                      videos.length > 0 && <span className="muted">That's everything ({videos.length} shown).</span>
                    )}
                  </div>
                </>
              )}
            </>
          )}
          {tab === "queue" && (
            <>
              <h1>Download queue</h1>
              <button disabled={!shared.favs.length} onClick={() => startBatch(true)}>Download all saved titles</button>
              <p className="muted">Episodes download one at a time. Series and saved-title batches add episodes as space opens in the queue.</p>
              {!queue.length && <p>No episodes are downloading or waiting to download.</p>}
              {queue.map(j => (
                <article className="job" key={j.key}>
                  <Text as="h2" text={j.title} />
                  <p>Episode {j.ep} · {j.quality === "auto" ? "best available" : j.quality} · {j.status} · {size(j.bytes)}</p>
                  {j.status !== "queued" && <progress aria-label={`Episode ${j.ep} download progress`} max="100" value={j.progress} />}
                  <button onClick={() => jobAction(j, "cancel")}>Cancel</button>
                </article>
              ))}
              <BatchStatus />
              {interrupted.length > 0 && <section>
                <h2>Failed and cancelled</h2>
                {interrupted.map(j => (
                  <article className="job" key={j.key}>
                    <Text as="h2" text={j.title} />
                    <p>Episode {j.ep} · {j.status}</p>
                    {j.error && <p className="error">{j.error}</p>}
                    <div className="toolbar">
                      <button onClick={() => jobAction(j, "retry")}>Retry</button>
                      <button onClick={() => jobAction(j, "delete")}>Remove</button>
                    </div>
                  </article>
                ))}
              </section>}
            </>
          )}
          {tab === "subtitles" && (
            <>
              <h1>Subtitle queue</h1>
              {!subtitleJobs.length && <p>No pending subtitle jobs.</p>}
              {subtitleJobs.length > 0 && <>
                <p className="muted">Removing an episode here only stops its subtitles. The video stays in Downloads.</p>
                <div className="toolbar">
                  {subtitleFailed > 0 && <button onClick={() => void clearSubtitles(true)}>Remove failed ({subtitleFailed})</button>}
                  <button onClick={() => {
                    if (confirm(`Remove all ${subtitleJobs.length} from the subtitle queue? The videos are kept.`)) void clearSubtitles(false);
                  }}>Remove all</button>
                </div>
              </>}
              {silentEpisodes > 0 && <p className="muted">No speech was found in {silentEpisodes} downloaded episode{silentEpisodes === 1 ? "" : "s"}, so no subtitles were made. You can try again from Downloads.</p>}
              {subtitleJobs.map(job => {
                const subtitles = job.subtitles!;
                return (
                  <article className="job" key={job.key}>
                    <Text as="h2" text={job.title} />
                    <p>Episode {job.ep} · {subtitleStatus(subtitles.status)}</p>
                    {!!subtitles.total && <progress aria-label="Subtitle progress" max={subtitles.total} value={subtitles.done || 0} />}
                    {subtitles.error && <p className="error">{subtitles.error}</p>}
                    <div className="toolbar">
                      {job.status === "complete" && ["failed", "paused"].includes(subtitles.status) &&
                        <button onClick={() => makeSubtitles(job, true)}>Retry subtitles</button>}
                      <button aria-label={`Remove episode ${job.ep} of ${job.title} from the subtitle queue`} onClick={() => void removeSubtitles(job)}>Remove</button>
                    </div>
                  </article>
                );
              })}
            </>
          )}
          {tab === "updates" && !detail && <Updates Title={Text} checks={checks} onOpen={openShow} onDownload={downloadNew}
            onCheck={() => void episodeChecks({ action: "check" })}
            onSeen={(show) => void episodeChecks(show ? { action: "seen", sourceId: show.sourceId, id: show.id } : { action: "seen", all: true })} />}
          {tab === "library" && <Library Title={Text} onError={tell} newEpisodes={newEpisodes} />}
          {tab === "downloads" && (
            <>
              <h1>Downloads</h1>
              <button onClick={openQueue}>View download queue</button>
              <p className="muted">
                Files are stored in your configured media folder. Use Create English subtitles on an episode when you need them.
              </p>
              {!downloaded.length && <p>No completed downloads yet.</p>}
              {downloaded.map((j) => (
                <article className="job" key={j.key}>
                  <Text as="h2" text={j.title} />
                  <p>
                    Episode {j.ep} · {j.quality === "auto" ? "best available" : j.quality} · {j.status} · {size(j.bytes)}
                    {j.transcoded && " · converted to HEVC"}
                  </p>
                  {j.storageError && <p className="error">Media folder: {j.storageError}. Save the folder in Settings to retry.</p>}
                  {j.media && <p className="muted">Stored in {j.media.root} · {j.media.relative}</p>}
                  {j.subtitles && <p>English subtitles: {subtitleStatus(j.subtitles.status)}{j.subtitles.total ? ` · ${j.subtitles.done || 0}/${j.subtitles.total}` : ""}</p>}
                  {j.subtitles?.evidence && <p className="muted">Recognition: {j.subtitles.evidence.embedded || 0} embedded cues · {j.subtitles.evidence.speech} speech segments · {j.subtitles.evidence.ocr} onscreen captions</p>}
                  {j.subtitles?.coverage && <p className="muted">Processed {j.subtitles.coverage.translated}/{j.subtitles.coverage.total} cues · {j.subtitles.coverage.embedded} embedded cues processed · {j.subtitles.coverage.omitted || 0} noise cues omitted</p>}
                  {j.subtitles?.warnings?.map((warning,i)=><p className="muted" key={i}>{warning}</p>)}
                  {j.subtitles?.error && <p className="error">{j.subtitles.error}</p>}
                  <div className="toolbar">
                    <button onClick={() => jobAction(j,"redownload")}>Download fresh copy (keep this one)</button>
                    {j.subtitles?.status !== "complete" && <button disabled={["queued","transcribing","reading-subtitles","reading-embedded","reconciling","polishing","reading-story","translating","waiting-download"].includes(j.subtitles?.status || "")} onClick={() => makeSubtitles(j)}>Create English subtitles</button>}
                    {j.subtitles?.status === "complete" && <button onClick={() => makeSubtitles(j,true)}>Rebuild English subtitles</button>}
                    {j.subtitles?.status === "complete" && <a className="button" href={`/api/subtitles/${j.key}`} download="english.vtt">Save English subtitles</a>}
                    <button onClick={() => { setContinuePlayback(false); setOffline(j); }}>
                      Play offline copy
                    </button>
                    <a
                      className="button"
                      href={`/offline/${j.key}`}
                      download={`${j.title}-ep${j.ep}.mp4`}
                    >
                      Save MP4 to this device
                    </a>
                    <button
                      onClick={() => {
                        if (confirm("Delete this downloaded file?"))
                          jobAction(j, "delete");
                      }}
                    >
                      Delete
                    </button>
                  </div>
                </article>
              ))}
            </>
          )}
          {tab === "settings" && (
            <>
              <h1>Settings</h1>
              <section>
                <h2>English translation</h2>
                <p>
                  Provider: {status.translation.provider || "off"} · Model:{" "}
                  {status.translation.model}
                </p>
                {status.translation.server && <p>Server: {status.translation.server}</p>}
                <p className="muted">The whole script supplies story context. Translated scenes receive light English editing and cautious OCR-noise cleanup, preserving dialogue and timing.</p>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={translate}
                    onChange={(e) => {
                      setTranslate(e.target.checked);
                      localStorage.setItem(
                        "english-translate",
                        String(e.target.checked),
                      );
                    }}
                  />
                  Automatically translate titles, descriptions, and tags
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={original}
                    onChange={(e) => {
                      setOriginal(e.target.checked);
                      localStorage.setItem(
                        "english-original",
                        String(e.target.checked),
                      );
                    }}
                  />
                  Show original text below translations
                </label>
                <p className="muted">
                  Translations run in the background and are cached on the
                  server. Hosted providers receive the catalog text. Configure
                  provider settings in the Windows environment, then restart.
                </p>
              </section>
              <section>
                <h2>Downloads</h2>
                <p>Source quality is selected automatically. Original video quality is preserved unless conversion is enabled.</p>
                <label className="check">
                  <input type="checkbox" checked={!!shared.convertToHevc}
                    onChange={(e) => patch({ convertToHevc: e.target.checked }).catch(tell)} />
                  Convert new downloads to HEVC to save space
                </label>
                <p className="muted">Conversion runs on the Windows PC, can take a while, and may reduce quality. Existing HEVC streams are copied without re-encoding. Existing downloads are kept as they are.</p>
              </section>
              <section>
                <h2>Filters</h2>
                <label>
                  Blocked tags (original names, separated by commas)
                  <input
                    value={blockTags}
                    onChange={(e) => setBlockTags(e.target.value)}
                  />
                </label>
                <label>
                  Blocked creator names or IDs (separated by commas)
                  <input
                    value={blockCreators}
                    onChange={(e) => setBlockCreators(e.target.value)}
                  />
                </label>
                <button
                  onClick={() =>
                    patch({
                      blockedTags: blockTags === shared.blockedTags.join(", ") ? shared.blockedTags : blockTags
                        .split(",")
                        .map((x) => x.trim())
                        .filter(Boolean),
                      blockedCreators: blockCreators
                        .split(",")
                        .map((x) => x.trim())
                        .filter(Boolean),
                    })
                      .then(() => setNotice("Filters saved"))
                      .catch(tell)
                  }
                >
                  Save filters
                </button>
              </section>
              <section>
                <h2>Storage</h2>
                <p>
                  {size(jobs.reduce((n, j) => n + j.bytes, 0))} downloaded
                  {(status.drives || []).map((d: { root: string; freeGB: number; totalGB: number }) => ` · ${d.freeGB.toFixed(0)} GB free on ${d.root.replace(/[\\/]$/, "")}`).join("")}
                  {status.quotaGB ? ` · ${status.quotaGB} GB limit` : ""}
                  {" · downloads pause when a drive has less than "}{status.minFreeGB ?? 2}{" GB free"}
                </p>
                <StorageSettings />
              </section>
              <section>
                <h2>Sources and extensions</h2>
                {status.sources?.unavailable && <p role="alert">{status.sources.unavailable}</p>}
                <p>Add sources here or in the Windows app. Installed sources are shared with every device. Complete site sign-in and verification in the Windows app.</p>
                {(status.sources?.sources || []).map((source: any) => <div key={source.id} className="toolbar">
                  <strong>{englishSourceName(source)}</strong>
                  {source.name !== englishSourceName(source) && <span className="muted">{source.name}</span>}<span>{source.version}</span>
                  <button disabled={source.active} onClick={async () => {
                    try { await api("/api/sources", { action: "sourceActivate", id: source.id }); location.reload(); } catch (e) { tell(e); }
                  }}>{source.active ? "Active" : "Use this source"}</button>
                </div>)}
                <AddSources onAdded={async () => { setStatus(await api("/api/status")); setNotice("Added. Choose Use this source to switch to it."); }} onError={tell} />
              </section>
            </>
          )}
        </main>
        <footer>
          HGhubX English · Personal use · One private household library
        </footer>
      </div>
    </Translation.Provider>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
