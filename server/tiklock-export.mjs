import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { seriesList } from "./library-view.mjs";

// Publishes finished HGhubX downloads into a TikLock archive as a TikLock extension
// ("data/Extensions/hghubx"), so TikLock's library, offline viewer and LAN portal show
// them with one group per series. Videos are hard links: no second copy on disk.
// HGhubX only ever writes inside data/Extensions/hghubx; the rest of the archive is read-only.

export const EXTENSION_ID = "hghubx";
const FORMAT = "TikLock-Extension";

const sha = (text) => crypto.createHash("sha1").update(text).digest("hex");
const empty = () => ({ format: FORMAT, version: 1, meta: {}, watch: {}, pages: {}, queue: [], files: {}, fileUrls: {} });

function sameFile(a, b) {
  try {
    const x = fs.statSync(a), y = fs.statSync(b);
    return x.ino === y.ino && x.dev === y.dev && x.ino !== 0;
  } catch { return false; }
}

export class TikLockExport {
  constructor(dir, library, translator = null) {
    this.file = path.join(dir, "tiklock.json");
    this.library = library;
    this.translator = translator;
    this.running = null;
    this.signature = "";
    this.last = null;
    try { this.config = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch { this.config = {}; }
  }

  status() {
    return { archive: this.config.archive || "", copyAcrossDrives: this.config.copyAcrossDrives === true, running: !!this.running, last: this.last };
  }

  configure({ archive, copyAcrossDrives } = {}) {
    if (archive !== undefined) {
      const value = String(archive || "").trim();
      if (value) {
        if (!path.isAbsolute(value)) throw Error("Enter the full path of the TikLock archive folder.");
        if (!fs.existsSync(path.join(value, "data"))) throw Error("That folder doesn't look like a TikLock archive (it has no data folder).");
      }
      this.config.archive = value;
    }
    if (copyAcrossDrives !== undefined) this.config.copyAcrossDrives = copyAcrossDrives === true;
    fs.writeFileSync(this.file + ".tmp", JSON.stringify(this.config, null, 1));
    fs.renameSync(this.file + ".tmp", this.file);
    this.signature = "";
    return this.status();
  }

  // Called every few seconds; exports only when the finished downloads changed.
  tick() {
    if (!this.config.archive || this.running) return;
    const sig = this.library.jobs.filter((j) => j.status === "complete").map((j) => `${j.key}:${j.title}:${j.mediaTitle || ""}:${j.media?.root || ""}:${j.media?.relative || ""}`).join("|");
    if (sig === this.signature) return;
    this.signature = sig;
    return this.run().catch(() => {});
  }

  run() {
    if (!this.config.archive) return Promise.reject(Error("Set the TikLock archive folder first."));
    if (this.running) return this.running;
    this.running = Promise.resolve()
      .then(() => this.englishTitles())
      .then((titles) => this.export(titles))
      .then((result) => {
        this.last = { ...result, at: Date.now() };
        const problem = result.problems[0];
        this.library.log?.("files", problem ? "error" : "info", `TikLock updated: ${result.series} shows, ${result.episodes} episodes`, problem && { detail: problem });
        return this.last;
      })
      .catch((error) => { this.library.log?.("files", "error", "TikLock update failed", { detail: error.message }); this.last = { error: error.message, at: Date.now() }; throw error; })
      .finally(() => (this.running = null));
    return this.running;
  }

  // English show names for Chinese titles, from the translation provider when one is set up
  // (answers are cached by the translator). Any failure keeps the original title.
  async englishTitles() {
    const titles = new Map();
    if (!this.translator?.status().configured) return titles;
    for (const series of seriesList(this.library.jobs)) {
      if (series.englishTitle || !/[\u3400-\u9fff]/.test(series.title || "")) continue;
      try {
        const out = await this.translator.translate(series.title, "English", false, "plex-title-v1");
        if (out && !/[\u3400-\u9fff]/.test(out)) titles.set(series.key, out.trim().slice(0, 120));
      } catch {}
    }
    return titles;
  }

  export(titles = new Map()) {
    const root = this.config.archive;
    if (!fs.existsSync(path.join(root, "data"))) throw Error("The TikLock archive folder is missing or has no data folder.");
    const base = path.join(root, "data", "Extensions", EXTENSION_ID);
    const filesDir = path.join(base, "files");
    const indexFile = path.join(base, "index.json");
    fs.mkdirSync(filesDir, { recursive: true });

    let index = empty();
    if (fs.existsSync(indexFile)) {
      const old = JSON.parse(fs.readFileSync(indexFile, "utf8"));
      if (old?.format !== FORMAT || old.version !== 1) throw Error("The existing TikLock index for HGhubX is in a format this version doesn't know; nothing was changed.");
      index = { ...empty(), ...old };
    }

    const jobs = new Map(this.library.jobs.map((j) => [j.key, j]));
    const wanted = {};
    const watch = {};
    const result = { series: 0, episodes: 0, linked: 0, copied: 0, skipped: 0, removed: 0, problems: [] };
    for (const series of seriesList(this.library.jobs)) {
      const wid = sha(series.key).slice(0, 10);
      const title = series.englishTitle || titles.get(series.key) || series.title || "Untitled";
      watch[wid] = { url: "", depth: 0, name: String(title).slice(0, 120), addedAt: index.watch[wid]?.addedAt || new Date(series.added || Date.now()).toISOString() };
      result.series++;
      // TikLock sorts a group by savedAt, so spread episodes a millisecond apart in episode order.
      const start = Math.min(...series.episodes.map((e) => e.added || Date.now()));
      series.episodes.forEach((episode, i) => {
        const job = jobs.get(episode.key);
        const source = job && this.library.videoFile(job);
        if (!source || !fs.existsSync(source)) { result.skipped++; return; }
        const id = sha(`${series.key}:${episode.ep}`);
        const ext = (path.extname(source) || ".mp4").toLowerCase();
        const rel = `data/Extensions/${EXTENSION_ID}/files/${id}${ext}`;
        const target = path.join(filesDir, `${id}${ext}`);
        if (!sameFile(source, target)) {
          fs.rmSync(target, { force: true });
          try {
            fs.linkSync(source, target);
            result.linked++;
          } catch (error) {
            if (error.code === "EXDEV" && this.config.copyAcrossDrives) {
              fs.copyFileSync(source, target);
              result.copied++;
            } else {
              result.skipped++;
              const problem = error.code === "EXDEV"
                ? `Some videos are in ${path.dirname(path.dirname(source))}, which is on a different drive (${path.parse(source).root}) than the TikLock archive (${path.parse(root).root}), so they can't be linked. In Settings, set the HGhubX media folder to a folder on ${path.parse(root).root} (existing videos are moved there), or turn on copying below.`
                : `${title} episode ${episode.ep}: ${error.message}`;
              if (result.problems.length < 5 && !result.problems.includes(problem)) result.problems.push(problem);
              return;
            }
          }
        }
        wanted[id] = {
          file: rel,
          kind: "video",
          url: "",
          page: "",
          watch: wid,
          title: `${title} · Episode ${episode.ep}`.slice(0, 300),
          bytes: fs.statSync(target).size,
          savedAt: new Date(start + i).toISOString(),
        };
        result.episodes++;
      });
    }
    // Remove what HGhubX no longer has (only files this extension owns).
    for (const [id, entry] of Object.entries(index.files)) {
      if (wanted[id]) continue;
      const file = path.join(root, ...String(entry?.file || "").split("/"));
      if (String(entry?.file || "").startsWith(`data/Extensions/${EXTENSION_ID}/files/`) && !String(entry.file).includes("..")) fs.rmSync(file, { force: true });
      result.removed++;
    }
    index.meta = { ...index.meta, name: "HGhubX", source: "HGhubX downloads", nsfw: index.meta?.nsfw === true };
    index.watch = watch;
    index.files = wanted;
    index.pages = {};
    index.queue = [];
    const text = JSON.stringify(index);
    if (!fs.existsSync(indexFile) || fs.readFileSync(indexFile, "utf8") !== text) {
      fs.writeFileSync(indexFile + ".tmp", text);
      fs.renameSync(indexFile + ".tmp", indexFile);
    }
    return result;
  }
}
