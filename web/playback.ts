export type PlayInfo = { video_url?: string; video_url_hevc?: string };
export function sourceFor(info: PlayInfo, quality: string) {
  return (quality === "hevc" ? info.video_url_hevc || info.video_url : info.video_url || info.video_url_hevc) || "";
}
type Entry = { controller: AbortController; expires: number; promise: Promise<PlayInfo>; warmed?: string };

// A short-lived, per-browser cache: current episode plus one prepared successor.
export class PlaybackSources {
  private entries = new Map<string, Entry>();
  private active = "";
  constructor(private load: (id: number, ep: number, signal: AbortSignal) => Promise<PlayInfo>) {}
  activate(id: number, ep: number) {
    const next = `${id}:${ep}`;
    if (this.active === next) return;
    this.active = next;
    for (const [key, entry] of this.entries) if (key !== this.active) {
      entry.controller.abort(); this.entries.delete(key);
    }
  }
  clear() {
    for (const entry of this.entries.values()) entry.controller.abort();
    this.entries.clear(); this.active = "";
  }
  get(id: number, ep: number, fresh = false): Promise<PlayInfo> {
    const key = `${id}:${ep}`, previous = this.entries.get(key);
    if (!fresh && previous && previous.expires > Date.now()) return previous.promise;
    previous?.controller.abort();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    const entry: Entry = { controller, expires: Infinity, promise: Promise.resolve({}) };
    entry.promise = this.load(id, ep, controller.signal).then((info) => {
      entry.expires = Date.now() + 30000;
      return info;
    }).catch((error) => {
      if (this.entries.get(key) === entry) this.entries.delete(key);
      throw error;
    }).finally(() => clearTimeout(timer));
    this.entries.set(key, entry);
    return entry.promise;
  }
  async prepare(id: number, ep: number, quality: string) {
    if (document.visibilityState === "hidden" ||
        (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
    const key = `${id}:${ep}`;
    for (const [other, entry] of this.entries) if (other !== this.active && other !== key) {
      entry.controller.abort(); this.entries.delete(other);
    }
    const info = await this.get(id, ep);
    const entry = this.entries.get(key), url = sourceFor(info, quality);
    if (!entry || entry.controller.signal.aborted || entry.warmed === url || !url) return;
    // Never preload a segment or a whole MP4; only recognizable HLS manifests.
    if (!/\.m3u8$/i.test(new URL(url).pathname)) return;
    entry.warmed = url;
    const warm = new AbortController();
    const abort = () => warm.abort();
    entry.controller.signal.addEventListener("abort", abort, { once: true });
    const timeout = setTimeout(abort, 6000);
    try {
      const response = await fetch(`/media?u=${encodeURIComponent(url)}`, { signal: warm.signal });
      if (!response.ok) { await response.body?.cancel(); return; }
      const reader = response.body?.getReader();
      if (!reader) return;
      let bytes = 0;
      try {
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          bytes += part.value.length;
          if (bytes > 2 * 1024 * 1024) break;
        }
      } finally { await reader.cancel(); }
    } finally {
      clearTimeout(timeout);
      entry.controller.signal.removeEventListener("abort", abort);
    }
  }
}
