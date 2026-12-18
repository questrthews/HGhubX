import fs from "node:fs";
import path from "node:path";
import { request } from "./network.mjs";

// The Windows source host keeps at most 24 categories per source (manifest limit), and
// MacCMS sites usually list short dramas and AI categories last, so those were cut off.
// The host passes any category id through to the site, so this module reads each MacCMS
// source's full category list (`ac=list`) and serves every leaf category instead.
// Lists are cached in maccms-categories.json and refreshed daily, one source at a time.

const DAY = 86400000;
const RETRY = 3600000;
const DRAMA = /短剧|短劇|漫剧|微剧|爽剧|爽文|擦边剧|女频|女恋|男频|总裁|闪婚|言情|脑洞|穿越|重生|逆袭|战神|赘婿|萌宝/;
const AI_DRAMA = /ai.{0,2}(短剧|漫剧)/i;
const JUNK = /^子类\d*$|图片|贴图|小说|公告|头条|资讯/;

export function isMaccms(source) {
  return source?.author === "MacCMS Subscription" || /^MacCMS JSON\b/.test(String(source?.description || ""));
}

// Same rule as the source adapter: categories that are another category's parent hold no
// videos of their own, so only leaves are listed (all entries on flat sites).
export function leafChannels(classes) {
  const entries = [], parents = new Set(), seen = new Set();
  for (const c of Array.isArray(classes) ? classes : []) {
    const id = String(c?.type_id ?? "").trim();
    const label = String(c?.type_name ?? "").replace(/\s+/g, " ").trim().slice(0, 64);
    if (!id || id.length > 64 || !label || /[<>]/.test(label) || seen.has(id)) continue;
    seen.add(id);
    const pid = String(c?.type_pid ?? "").trim();
    if (pid && pid !== "0") parents.add(pid);
    entries.push({ id, label });
  }
  const leaves = entries.filter(e => !parents.has(e.id));
  const chosen = (leaves.length ? leaves : entries).filter(e => !JUNK.test(e.label));
  return orderChannels(chosen);
}

// AI dramas first, then other short-drama categories, then the site's own order.
// ("AI换脸" is face-swap porn, not an AI drama, so only AI + 短剧/漫剧 counts.)
export function orderChannels(list) {
  const rank = c => AI_DRAMA.test(c.label) ? 0 : DRAMA.test(c.label) ? 1 : 2;
  return list.map((c, i) => [rank(c), i, c]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]);
}

export function apiFromCode(code) {
  const m = /const API_URL = ("(?:[^"\\]|\\.)*");/.exec(String(code || ""));
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}

// Mirrors the adapter's buildUrl, including proxy-style `?url=` API addresses.
export function listUrl(api) {
  const q = api.indexOf("?");
  if (q >= 0) {
    const query = api.slice(q + 1);
    if (query.startsWith("url=")) {
      let inner = query.slice(4);
      if (/^https?%3a/i.test(inner) && !inner.includes("&")) { try { inner = decodeURIComponent(inner); } catch {} }
      if (/^https?:\/\//i.test(inner)) return api.slice(0, q + 1) + "url=" + encodeURIComponent(inner + (inner.includes("?") ? "&" : "?") + "ac=list");
    }
    return api + "&ac=list";
  }
  return api + "?ac=list";
}

const defaultStore = () => process.env.HGHUB_SOURCE_STORE
  || (process.env.APPDATA ? path.join(process.env.APPDATA, "com.hghubx.app", "sources") : null);

export class MaccmsCategories {
  constructor(dir, { storeRoot = defaultStore(), fetchList, now = Date.now } = {}) {
    this.file = path.join(dir, "maccms-categories.json");
    this.storeRoot = storeRoot;
    this.now = now;
    this.fetchList = fetchList || (async url => {
      const r = await request(url, { headers: { Accept: "application/json" }, max: 4 * 1024 * 1024, timeoutMs: 10000 });
      return JSON.parse(r.bytes.toString("utf8").replace(/^\uFEFF/, ""));
    });
    this.queue = []; this.queued = new Set(); this.running = null;
    try { this.records = JSON.parse(fs.readFileSync(this.file, "utf8")) || {}; } catch { this.records = {}; }
  }
  save() {
    fs.writeFileSync(this.file + ".tmp", JSON.stringify(this.records));
    fs.renameSync(this.file + ".tmp", this.file);
  }
  apiFor(source) {
    if (this.storeRoot && source.version) {
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(this.storeRoot, source.id, "releases", source.version, "package.json"), "utf8"));
        const api = apiFromCode(pkg.code);
        if (api) return api;
      } catch {}
    }
    const origin = source.origins?.[0];
    return origin ? origin.replace(/\/+$/, "") + "/api.php/provide/vod" : null;
  }
  stale(source) {
    const r = this.records[source.id];
    if (!r) return true;
    if (r.version !== source.version) return true;
    return r.channels?.length ? this.now() - r.fetchedAt > DAY : this.now() - (r.failedAt || 0) > RETRY;
  }
  async refresh(source) {
    const api = this.apiFor(source);
    if (!api) return;
    const prev = this.records[source.id] || {};
    try {
      const data = await this.fetchList(listUrl(api));
      const channels = leafChannels(data?.class);
      if (!channels.length) throw Error("No categories");
      this.records[source.id] = { api, version: source.version, channels, fetchedAt: this.now() };
    } catch (e) {
      this.records[source.id] = { ...prev, api, version: source.version, failedAt: this.now(), error: String(e?.message || e).slice(0, 200) };
    }
    this.save();
  }
  schedule(sources, { active } = {}) {
    for (const s of sources) {
      if (!isMaccms(s) || this.queued.has(s.id) || !this.stale(s)) continue;
      this.queued.add(s.id);
      if (s.id === active) this.queue.unshift(s); else this.queue.push(s);
    }
    if (!this.running && this.queue.length) this.running = this.pump();
    return this.running;
  }
  async pump() {
    try {
      while (this.queue.length) {
        const s = this.queue.shift();
        try { await this.refresh(s); } finally { this.queued.delete(s.id); }
      }
    } finally { this.running = null; }
  }
  // Swaps in the full category list for every MacCMS source that has one cached, and
  // queues the rest. The installed list stays when the site can't be reached.
  decorate(snapshot) {
    const sources = Array.isArray(snapshot?.sources) ? snapshot.sources : [];
    void this.schedule(sources, { active: snapshot?.activeSourceId });
    return { ...snapshot, sources: sources.map(source => {
      const r = isMaccms(source) && this.records[source.id];
      if (!r?.channels?.length) return source;
      const installed = new Map((source.catalog?.channels || []).map(c => [String(c.id), c]));
      const channels = orderChannels(r.channels).map(c => ({ ...(installed.get(c.id) || { kind: "video" }), id: c.id, label: c.label }));
      return { ...source, catalog: { ...(source.catalog || {}), channels }, categoryCount: channels.length, categoriesFrom: "site" };
    }) };
  }
}
