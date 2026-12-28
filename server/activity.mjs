import fs from "node:fs";
import path from "node:path";

// What happened and when: one JSON line per event in <data>/activity.jsonl, newest last.
// area: downloads, subtitles, batches, files, episodes, sources or app. level: done, info or error.
const KEEP = 5000;

export class Activity {
  constructor(dir, { keep = KEEP, now = Date.now } = {}) {
    this.file = path.join(dir, "activity.jsonl");
    this.keep = keep;
    this.now = now;
    this.entries = [];
    let text = "";
    try { text = fs.readFileSync(this.file, "utf8"); } catch {}
    for (const line of text.split("\n")) {
      if (!line) continue;
      // A line cut short by a crash or a power failure is skipped.
      try { const entry = JSON.parse(line); if (Number.isFinite(entry?.at) && typeof entry.text === "string") this.entries.push(entry); } catch {}
    }
    this.entries.forEach((entry, i) => { entry.n = i + 1; });
    this.next = this.entries.length + 1;
    // Also repairs a file whose last line has no line break.
    if (this.entries.length > keep || (text && !text.endsWith("\n"))) this.rewrite();
    this.add = this.add.bind(this);
  }
  rewrite() {
    this.entries = this.entries.slice(-this.keep);
    try {
      fs.writeFileSync(this.file + ".tmp", this.entries.map(e => JSON.stringify(e) + "\n").join(""));
      fs.renameSync(this.file + ".tmp", this.file);
    } catch {}
  }
  // `job` supplies the show and episode. A history that can't be written must never stop the work itself.
  add(area, level, text, { job, ...more } = {}) {
    const entry = {
      n: this.next++, at: this.now(), area, level, text: String(text).slice(0, 500),
      ...(job && { title: job.title, ep: job.ep, id: job.id, sourceId: job.sourceId }), ...more,
    };
    this.entries.push(entry);
    if (this.entries.length > this.keep * 1.2) this.rewrite();
    else try { fs.appendFileSync(this.file, JSON.stringify(entry) + "\n"); } catch {}
    return entry;
  }
  list({ area = "", errors = false, before = Infinity, limit = 200 } = {}) {
    const found = [];
    let more = false;
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i];
      if (entry.n >= before || (area && entry.area !== area) || (errors && entry.level !== "error")) continue;
      if (found.length === limit) { more = true; break; }
      found.push(entry);
    }
    return { entries: found, more };
  }
  // How long one episode took lately, for estimates. Zero until something has finished.
  average(area, count = 10) {
    const times = [];
    for (let i = this.entries.length - 1; i >= 0 && times.length < count; i--) {
      const entry = this.entries[i];
      if (entry.area === area && entry.level === "done" && entry.ms > 0) times.push(entry.ms);
    }
    return times.length ? Math.round(times.reduce((a, b) => a + b, 0) / times.length) : 0;
  }
  clear() { this.entries = []; this.rewrite(); }
}
