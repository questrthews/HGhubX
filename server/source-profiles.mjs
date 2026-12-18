import fs from "node:fs";
import path from "node:path";
import { pinyin } from "pinyin-pro";

const kinds = [
  [/短剧|短劇|short.?drama/i, "short dramas"],
  [/电影|電影|片$|movies?|films?/i, "movies"],
  [/连续剧|連續劇|电视剧|電視劇|国产剧|日韩剧|欧美剧|TV|series/i, "TV series"],
  [/动漫|動畫|动画|anime|animation/i, "animation"],
  [/综艺|綜藝|variety/i, "variety shows"],
  [/纪录|紀錄|documentary/i, "documentaries"],
];
const genres = [
  [/动作|動作|action/i, "action"], [/喜剧|喜劇|comedy/i, "comedy"],
  [/爱情|愛情|romance/i, "romance"], [/科幻|sci.?fi/i, "science fiction"],
  [/恐怖|horror/i, "horror"], [/战争|戰爭|war/i, "war"],
];
function summary(categories) {
  const types = kinds.filter(([re]) => categories.some(s => re.test(s))).map(([,name]) => name);
  const styles = genres.filter(([re]) => categories.some(s => re.test(s))).map(([,name]) => name);
  if (!types.length) return "Content type has not been verified yet.";
  const text = types.join(", ");
  return text[0].toUpperCase() + text.slice(1) + (styles.length ? `. Listed genres include ${styles.join(", ")}.` : ".");
}
// Plain-English reasons for the errors a source check runs into.
export function explain(message) {
  const m = String(message || "");
  if (!m) return "";
  if (/reserved network target|ENOTFOUND|EAI_AGAIN/i.test(m))
    return /reserved/i.test(m)
      ? "Your network's DNS sends this site to a blocked or private address (usually an ISP or DNS filter)."
      : "The site's name could not be found. The site may be gone or blocked by your DNS.";
  if (/HTTP 5\d\d/.test(m)) return "The site's server is returning errors.";
  if (/HTTP 40[34]/.test(m)) return "The site refused the request or the API address moved.";
  if (/HTTP 4\d\d/.test(m)) return "The site rejected the request.";
  if (/did not respond in time|ETIMEDOUT|timeout/i.test(m)) return "The site did not respond in time.";
  if (/reset the connection|ECONNRESET|ECONNREFUSED/i.test(m)) return "The site dropped the connection.";
  if (/certificate|SSL|TLS/i.test(m)) return "The site's HTTPS certificate is not valid.";
  if (/JSON|Unexpected token/i.test(m)) return "The site answered with something other than a catalog (often a block or parking page).";
  if (/Only public HTTPS/i.test(m)) return "The site's API is not HTTPS.";
  return m.slice(0, 200);
}
// Failing sources are checked again sooner, backing off from 30 minutes to a day.
export function retryAfter(record) {
  if (record.checkStatus === "checked" || !record.failCount) return 86400000;
  return Math.min(86400000, 1800000 * 2 ** Math.min(6, record.failCount - 1));
}
function health(record, probe) {
  const now = Date.now();
  if (record.checkStatus === "checked") {
    record.lastOkAt = now; record.failCount = 0; record.checkError = "";
    return;
  }
  // The site's API answers but the host's first page came back empty.
  if (probe?.ok) {
    record.checkStatus = "limited";
    record.checkError = "The site answers, but its first page came back empty. Search or categories may still work.";
  } else {
    record.checkError = explain(probe?.error) || "Nothing came back from the source's first page.";
  }
  record.failCount = (record.failCount || 0) + 1;
}
export class SourceProfiles {
  constructor(dir, translator, inspect, probe = async () => null) {
    this.file = path.join(dir, "source-profiles.json");
    this.translator = translator; this.inspectSource = inspect; this.probeSource = probe;
    this.names = new Map(); this.checking = new Set(); this.queue = [];
    this.tail = Promise.resolve(); this.running = false;
    try { this.records = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch { this.records = {}; }
    // Your own names and descriptions. Kept apart from the generated records so a source
    // update or a fresh catalog check never overwrites them.
    this.customFile = path.join(dir, "source-custom.json");
    try { this.custom = JSON.parse(fs.readFileSync(this.customFile, "utf8")) || {}; } catch { this.custom = {}; }
  }
  customize(id, { name, description } = {}) {
    if (typeof id !== "string" || !id || id.length > 200) throw Error("Choose a source.");
    const entry = { ...(this.custom[id] || {}) };
    const clean = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
    if (name !== undefined) { const v = clean(name, 80); if (v) entry.name = v; else delete entry.name; }
    if (description !== undefined) { const v = clean(description, 400); if (v) entry.description = v; else delete entry.description; }
    if (Object.keys(entry).length) this.custom[id] = entry; else delete this.custom[id];
    fs.writeFileSync(this.customFile + ".tmp", JSON.stringify(this.custom, null, 1));
    fs.renameSync(this.customFile + ".tmp", this.customFile);
    return this.custom[id] || {};
  }
  save() {
    fs.writeFileSync(this.file + ".tmp", JSON.stringify(this.records));
    fs.renameSync(this.file + ".tmp", this.file);
  }
  record(source) {
    if (this.records[source.id]?.original !== source.name) {
      const labels = (source.catalog?.channels || []).map(c => c.label || c.name || "");
      this.records[source.id] = { original: source.name, summary: summary(labels), categoryBasis: "installed source categories" };
    }
    const record = this.records[source.id];
    if (!record.englishName && !this.names.has(source.id) && Date.now() - (record.nameAttemptAt || 0) > 60000) {
      record.nameAttemptAt = Date.now();
      const pending = this.translator.translate(source.name).then(text => {
        const clean = text.replace(/\s+/g, " ").trim();
        if (this.records[source.id] !== record || /[\u3400-\u9fff<>]/.test(clean)) return;
        record.englishName = clean.slice(0, 100); this.save();
      }).catch(() => {}).finally(() => this.names.delete(source.id));
      this.names.set(source.id, pending);
    }
    return record;
  }
  decorate(snapshot) {
    return { ...snapshot, sources: snapshot.sources.map(source => {
      const record = this.record(source);
      const fallback = pinyin(source.name.replace(/资源/g, " Videos ").replace(/影视/g, " Video "), { toneType: "none" });
      const custom = this.custom[source.id] || {};
      return { ...source, ...record, autoSummary: record.summary, autoName: record.englishName || fallback,
        summary: custom.description || record.summary, englishName: custom.name || record.englishName || fallback,
        customName: custom.name || "", customDescription: custom.description || "" };
    }) };
  }
  inspectMissing(snapshot) {
    for (const source of snapshot.sources) {
      const record = this.record(source);
      if (source.id === "com.hghubx.demo-offline" || this.checking.has(source.id) || Date.now() - (record.checkedAt || 0) < retryAfter(record)) continue;
      this.checking.add(source.id); this.queue.push(source);
    }
    void this.pump();
  }
  async pump() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length) {
        const source = this.queue.shift(), record = this.record(source);
        let probe = null;
        try {
          // The host's own check only says "nothing came back". A direct look at the site's
          // API (MacCMS sources) tells a dead site apart from a DNS block or a server error.
          const [info, probed] = await Promise.all([
            this.inspectSource(source.id).catch(() => ({ ok: false })),
            Promise.resolve().then(() => this.probeSource(source)).catch(e => ({ ok: false, error: e?.message || String(e) })),
          ]);
          probe = probed;
          if (this.records[source.id] !== record) continue;
          const categories = [...(source.catalog?.channels || []).map(c => c.label || c.name || ""), ...(info.categories || [])];
          record.summary = summary(categories);
          record.checkStatus = info.ok ? "checked" : "unavailable";
          record.sampleCount = info.titles?.length || 0;
          record.categoryBasis = info.ok ? "categories and a small recent catalog sample" : "installed categories; live catalog unavailable";
          record.sampleText = "";
          if (info.ok && info.titles?.length) {
            const original = info.titles.slice(0, 4).join("; ");
            record.sampleText = original.slice(0, 600);
            try { record.sampleText = (await this.translator.translate(original)).slice(0, 600); }
            catch { /* A translation outage does not make a reachable catalog unavailable. */ }
          }
        } catch {
          record.checkStatus = "unavailable";
          record.categoryBasis = "installed categories; live catalog unavailable";
        } finally {
          health(record, probe);
          record.checkedAt = Date.now(); this.checking.delete(source.id); this.save();
        }
      }
    } finally { this.running = false; }
  }
  // Check now instead of waiting for the next scheduled check.
  recheck(snapshot, id) {
    const sources = snapshot.sources.filter(s => !id || s.id === id);
    if (id && !sources.length) throw Error("Choose a source.");
    for (const source of sources) {
      if (source.id === "com.hghubx.demo-offline" || this.checking.has(source.id)) continue;
      this.record(source).checkedAt = 0;
    }
    this.inspectMissing(snapshot);
    return { queued: sources.length };
  }
  async namesReady() { await Promise.all(this.names.values()); this.save(); }
}
