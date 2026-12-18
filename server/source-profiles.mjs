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
export class SourceProfiles {
  constructor(dir, translator, inspect) {
    this.file = path.join(dir, "source-profiles.json");
    this.translator = translator; this.inspectSource = inspect;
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
      if (source.id === "com.hghubx.demo-offline" || this.checking.has(source.id) || Date.now() - (record.checkedAt || 0) < 86400000) continue;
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
        try {
          const info = await this.inspectSource(source.id);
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
          record.checkedAt = Date.now(); this.checking.delete(source.id); this.save();
        }
      }
    } finally { this.running = false; }
  }
  async namesReady() { await Promise.all(this.names.values()); this.save(); }
}
