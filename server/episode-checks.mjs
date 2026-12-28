import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { request } from "./network.mjs";
import { isMaccms, listUrl } from "./maccms-categories.mjs";
import { explain } from "./source-profiles.mjs";

// Watches every saved show (favorites and downloads, from every source) for new episodes.
// MacCMS sites are asked directly, up to 20 shows per request, so their source does not have
// to be the active one. Other sources can only be read through the Windows host while active,
// so their shows wait until then.
// The first successful check only records how many episodes exist. Later ones report the rest
// as new until the show is opened, its new episodes are queued, or it is marked as seen.

const EVERY = 6 * 3600000;
const BATCH = 20;
const PARALLEL = 4;

export const showKey = (sourceId, id) => `${sourceId}:${id}`;

export function stateFileFor(dir, sourceId) {
  return path.join(dir, `state-source-${crypto.createHash("sha256").update(sourceId).digest("hex").slice(0, 24)}.json`);
}

// Counts episodes the way the source adapter does (parseEpisodes in subscription.rs): of the
// play lists a site offers, the best-scoring one is the one the app plays.
export function countEpisodes(v, origin = "") {
  const froms = String(v?.vod_play_from || "").split("$$$");
  let best = 0, bestScore = -1;
  String(v?.vod_play_url || "").split("$$$").forEach((group, i) => {
    let count = 0, m3u8 = false, mp4 = false, https = false, page = false;
    for (const part of group.trim().split("#")) {
      const seg = part.trim();
      if (!seg) continue;
      const sep = seg.indexOf("$");
      let url = (sep >= 0 ? seg.slice(sep + 1) : seg).trim();
      if (url.startsWith("//")) url = "https:" + url;
      else if (url.startsWith("/") && origin) url = origin + url;
      if (!/^https?:\/\//i.test(url)) continue;
      if (/^https:/i.test(url)) https = true;
      if (/\.m3u8(\?|$)/i.test(url)) m3u8 = true;
      else if (/\.mp4(\?|$)/i.test(url)) mp4 = true;
      else if (/\.(?:html?|php)(\?|$)|\/share\//i.test(url)) page = true;
      count++;
    }
    if (!count) return;
    let score = Math.min(count, 40);
    if (m3u8 || String(froms[i] || "").toLowerCase().includes("m3u8")) score += 100;
    else if (mp4) score += 40;
    else if (page) score -= 60;
    if (https) score += 20;
    if (score > bestScore) { bestScore = score; best = count; }
  });
  return best;
}

export function detailUrl(api, ids) {
  // listUrl knows how to add a query to every API address style, including ?url= proxies.
  return listUrl(api).replace(/ac(=|%3D)list$/, (_, eq) => `ac${eq}detail${eq === "=" ? "&" : "%26"}ids${eq}${ids.join(eq === "=" ? "," : "%2C")}`);
}

export class EpisodeChecks {
  // snapshot(): installed sources. jobs(): the download list. detail(sourceId, id): the host's
  // detail call, which only works for the active source. apiFor(source): a MacCMS API address.
  constructor(dir, { snapshot, jobs, detail, apiFor, fetchJson, now = Date.now, every = EVERY, log = () => {} }) {
    Object.assign(this, { dir, snapshot, jobs, detail, apiFor, now, every, log });
    this.file = path.join(dir, "episode-checks.json");
    this.fetchJson = fetchJson || (async url => {
      const r = await request(url, { headers: { Accept: "application/json" }, max: 16 * 1024 * 1024, timeoutMs: 15000 });
      return JSON.parse(r.bytes.toString("utf8").replace(/^\uFEFF/, ""));
    });
    this.shows = []; this.active = null; this.running = null; this.done = 0; this.total = 0; this.error = "";
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(this.file, "utf8")) || {}; } catch {}
    this.records = saved.records || {};
    this.lastRun = saved.lastRun || 0;
  }
  save() {
    fs.writeFileSync(this.file + ".tmp", JSON.stringify({ lastRun: this.lastRun, records: this.records }));
    fs.renameSync(this.file + ".tmp", this.file);
  }
  // Every saved show, whatever source it came from.
  async collect() {
    const { sources = [], activeSourceId = null } = await this.snapshot();
    const byId = new Map(sources.map(s => [s.id, s]));
    const shows = new Map(), readable = new Set();
    const add = (source, id) => {
      const key = showKey(source.id, id);
      if (!shows.has(key)) shows.set(key, { key, id, source, favorite: false, title: "", episodes: new Set() });
      return shows.get(key);
    };
    for (const source of sources) {
      let state = {};
      try { state = JSON.parse(fs.readFileSync(stateFileFor(this.dir, source.id), "utf8")); }
      catch (e) { if (e.code !== "ENOENT") continue; }
      readable.add(source.id);
      for (const id of Array.isArray(state.favs) ? state.favs : [])
        if (Number.isSafeInteger(id) && id > 0) add(source, id).favorite = true;
    }
    for (const job of this.jobs()) {
      const source = byId.get(job.sourceId);
      if (!source || job.status !== "complete") continue;
      const show = add(source, job.id);
      show.title = show.title || job.title;
      show.episodes.add(job.ep);
    }
    this.active = activeSourceId;
    this.shows = [...shows.values()];
    // Forget shows that are no longer saved, so saving one again starts fresh.
    for (const [key, r] of Object.entries(this.records))
      if (readable.has(r.sourceId) && !shows.has(key)) delete this.records[key];
    return this.shows;
  }
  record(show) {
    return this.records[show.key] ||= { sourceId: show.source.id, id: show.id };
  }
  found(show, { title, cover, count }) {
    if (!(count > 0)) return this.failed(show, "The site lists no playable episodes right now.");
    const r = this.record(show), now = this.now();
    if (r.seen === undefined) r.seen = count;
    else if (count > (r.count || 0) && count > r.seen) {
      r.updatedAt = now;
      this.log("episodes", "done", `${count - r.seen} new episode${count - r.seen === 1 ? "" : "s"} online`, { title: String(title || r.title || show.title || ""), id: show.id, sourceId: show.source.id });
    }
    Object.assign(r, { count, checkedAt: now, title: String(title || r.title || "").slice(0, 200), cover: String(cover || r.cover || "").slice(0, 2000) });
    delete r.error; delete r.waiting;
  }
  failed(show, error) {
    const r = this.record(show);
    r.checkedAt = this.now(); r.error = explain(error); delete r.waiting;
  }
  async checkDirect(api, shows) {
    let origin = "";
    try { origin = new URL(api).origin; } catch {}
    const read = async batch => {
      const data = await this.fetchJson(detailUrl(api, batch.map(s => s.id)));
      if (!Array.isArray(data?.list)) throw Error("Unexpected token: no show list");
      const byId = new Map(data.list.map(v => [Number(v?.vod_id), v]));
      return batch.filter(show => {
        const v = byId.get(show.id);
        if (v) { this.found(show, { title: v.vod_name, cover: v.vod_pic, count: countEpisodes(v, origin) }); this.done++; }
        return !v;
      });
    };
    for (let i = 0; i < shows.length; i += BATCH) {
      const batch = shows.slice(i, i + BATCH);
      let missing;
      try { missing = await read(batch); }
      catch (e) { return { rest: shows.slice(i), error: e?.message || String(e) }; }
      // Some sites only answer for one id at a time.
      for (const show of missing) {
        try {
          if (batch.length === 1 || (await read([show])).length) { this.failed(show, "The site no longer lists this show."); this.done++; }
        } catch (e) { this.failed(show, e?.message || String(e)); this.done++; }
      }
    }
    return { rest: [] };
  }
  async checkSource(source, shows) {
    let rest = shows, error = "";
    const api = isMaccms(source) ? this.apiFor(source) : null;
    if (api) ({ rest, error } = await this.checkDirect(api, shows));
    for (const show of rest) {
      if (source.id !== this.active) {
        if (api) this.failed(show, error);
        else this.record(show).waiting = true;
      } else {
        try {
          const d = await this.detail(source.id, show.id);
          this.found(show, { title: d.title, cover: d.cover, count: Array.isArray(d.episodes) && d.episodes.length ? d.episodes.length : Number(d.episode_count || d.total_episodes) || 0 });
        } catch (e) { this.failed(show, error || e?.message || String(e)); }
      }
      this.done++;
    }
    this.save();
  }
  // Checks now. Without `only`, every saved show is checked.
  run(only) {
    if (this.running) return this.running;
    this.done = 0; this.total = 0; this.error = "";
    this.running = (async () => {
      try {
        await this.collect();
        const wanted = only ? this.shows.filter(only) : this.shows;
        this.total = wanted.length;
        const groups = new Map();
        for (const show of wanted) {
          if (!groups.has(show.source.id)) groups.set(show.source.id, []);
          groups.get(show.source.id).push(show);
        }
        const queue = [...groups.values()];
        await Promise.all(Array.from({ length: PARALLEL }, async () => {
          for (let shows; (shows = queue.shift());) await this.checkSource(shows[0].source, shows);
        }));
        if (!only) {
          this.lastRun = this.now();
          const failed = wanted.filter(s => this.records[s.key]?.error).length;
          if (wanted.length) this.log("episodes", "info", `Checked ${wanted.length} saved show${wanted.length === 1 ? "" : "s"} for new episodes${failed ? `, ${failed} could not be read` : ""}`);
        }
        this.save();
      } catch (e) {
        const error = e?.message || String(e);
        // The minute-by-minute check would repeat the same problem.
        if (error !== this.lastError) this.log("episodes", "error", "New-episode check failed", { detail: error });
        this.error = this.lastError = error;
      }
      finally { this.running = null; }
    })();
    return this.running;
  }
  // Called every minute: a full check when one is due, otherwise only shows saved since the
  // last check, and shows that were waiting for the source that is active now.
  tick() {
    if (this.running) return this.running;
    if (this.now() - this.lastRun >= this.every) return this.run();
    return this.run(show => {
      const r = this.records[show.key];
      return !r || (r.waiting && show.source.id === this.active);
    });
  }
  // `count` is what the person was shown on the show's page, which can be newer than the last check.
  seen({ sourceId, id, count, all }) {
    if (all === true) for (const r of Object.values(this.records)) { if (r.count) r.seen = Math.max(r.seen, r.count); }
    else {
      const r = this.records[showKey(sourceId, id)];
      if (r?.count) {
        if (Number.isSafeInteger(count) && count > r.count && count <= 100000) r.count = count;
        r.seen = Math.max(r.seen, r.count);
      }
    }
    this.save();
  }
  status() {
    const shows = this.shows.map(show => {
      const r = this.records[show.key] || {};
      return {
        key: show.key, id: show.id, sourceId: show.source.id,
        sourceName: show.source.englishName || show.source.name || show.source.id,
        active: show.source.id === this.active, favorite: show.favorite,
        title: r.title || show.title || "", cover: r.cover || "",
        count: r.count || 0, seen: r.seen || 0, newCount: Math.max(0, (r.count || 0) - (r.seen || 0)),
        downloaded: show.episodes.size, lastDownloaded: Math.max(0, ...show.episodes),
        checkedAt: r.checkedAt || 0, updatedAt: r.updatedAt || 0,
        error: r.error || "", waiting: r.waiting === true && show.source.id !== this.active,
      };
    });
    shows.sort((a, b) => Number(b.newCount > 0) - Number(a.newCount > 0) || b.updatedAt - a.updatedAt || a.title.localeCompare(b.title));
    return {
      running: !!this.running, done: this.done, total: this.total, error: this.error,
      lastRun: this.lastRun, everyHours: this.every / 3600000,
      newShows: shows.filter(s => s.newCount).length, shows,
    };
  }
}
