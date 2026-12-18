import fs from "node:fs";
import path from "node:path";
import { glossaryTranslate } from "./glossary.mjs";

// English names for source categories, for every source.
// Order: built-in glossary, then region/genre composition ("韩国剧", "悬疑片"),
// then names learned from the translation provider, which are saved to
// category-labels.json so each label is only translated once.

const CJK = /[\u3400-\u9fff]/;
const REGIONS = [
  ["日韩", "Japanese and Korean"], ["港台", "HK and Taiwan"], ["欧美", "Western"],
  ["国产", "Chinese"], ["华语", "Chinese"], ["大陆", "Mainland"], ["内地", "Mainland"],
  ["香港", "Hong Kong"], ["台湾", "Taiwanese"], ["韩国", "Korean"], ["日本", "Japanese"],
  ["美国", "US"], ["英国", "UK"], ["泰国", "Thai"], ["印度", "Indian"], ["海外", "International"],
  ["新马", "Singapore and Malaysia"], ["国语", "Mandarin"], ["粤语", "Cantonese"],
  ["港", "Hong Kong"], ["台", "Taiwanese"], ["韩", "Korean"], ["日", "Japanese"],
  ["美", "US"], ["英", "UK"], ["泰", "Thai"], ["陆", "Mainland"],
];
const KINDS = [
  ["电视剧", "series"], ["连续剧", "series"], ["综艺", "variety"], ["动漫", "anime"],
  ["动画", "animation"], ["电影", "movies"], ["短剧", "short dramas"], ["剧", "dramas"], ["片", "movies"],
];

export function composeLabel(text) {
  const value = String(text || "").trim();
  if (!CJK.test(value) || value.length > 12) return null;
  for (const [suffix, kind] of KINDS) {
    if (!value.endsWith(suffix) || value.length === suffix.length) continue;
    const head = value.slice(0, -suffix.length);
    const region = REGIONS.find(([zh]) => zh === head);
    if (region) return `${region[1]} ${kind}`;
    const genre = glossaryTranslate(head);
    if (genre && !genre.includes(" / ")) return suffix === "片" ? genre : `${genre} ${kind}`;
  }
  return null;
}

export class CategoryLabels {
  constructor(dir, translator, { wait = 4000 } = {}) {
    this.file = path.join(dir, "category-labels.json");
    this.translator = translator;
    this.wait = wait;
    this.pending = new Map();
    this.failed = new Map(); // label -> time of last failed provider attempt
    try { this.learned = JSON.parse(fs.readFileSync(this.file, "utf8")) || {}; } catch { this.learned = {}; }
  }

  // Synchronous lookup without the provider.
  known(text) {
    if (typeof text !== "string" || !CJK.test(text)) return null;
    const value = text.trim();
    return glossaryTranslate(value) || composeLabel(value) || this.learned[value] || null;
  }

  learn(text) {
    const value = text.trim();
    if (this.pending.has(value)) return this.pending.get(value);
    if (!this.translator?.status().configured) return Promise.resolve(null);
    if (Date.now() - (this.failed.get(value) || 0) < 10 * 60 * 1000) return Promise.resolve(null);
    const task = this.translator.translate(value, "English")
      .then((out) => {
        const clean = typeof out === "string" ? out.trim() : "";
        if (!clean || CJK.test(clean) || clean.length > 60) { this.failed.set(value, Date.now()); return null; }
        this.learned[value] = clean;
        this.save();
        return clean;
      })
      .catch(() => { this.failed.set(value, Date.now()); return null; })
      .finally(() => this.pending.delete(value));
    this.pending.set(value, task);
    return task;
  }

  save() {
    try {
      fs.writeFileSync(this.file + ".tmp", JSON.stringify(this.learned, null, 1));
      fs.renameSync(this.file + ".tmp", this.file);
    } catch {}
  }

  // Adds labelEn to each category that has a Chinese name. Unknown names are sent
  // to the provider; the response waits a few seconds for them, and anything slower
  // is picked up on the next load.
  async decorate(items) {
    if (!Array.isArray(items)) return items;
    const name = (c) => (c && typeof c === "object" ? String(c.label || c.name || "") : "");
    const missing = [...new Set(items.map(name).filter((n) => CJK.test(n) && !this.known(n)))];
    if (missing.length) {
      const all = Promise.all(missing.map((n) => this.learn(n)));
      await Promise.race([all, new Promise((r) => setTimeout(r, this.wait).unref?.())]);
    }
    return items.map((c) => {
      const en = this.known(name(c));
      return en ? { ...c, labelEn: en } : c;
    });
  }

  async decorateSources(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.sources)) return snapshot;
    const sources = await Promise.all(snapshot.sources.map(async (s) =>
      Array.isArray(s?.catalog?.channels) ? { ...s, catalog: { ...s.catalog, channels: await this.decorate(s.catalog.channels) } } : s));
    return { ...snapshot, sources };
  }
}
