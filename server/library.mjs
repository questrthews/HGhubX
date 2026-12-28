import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { isTextSubtitle } from "./embedded-subtitles.mjs";
import { mediaPath } from "./media-folder.mjs";
import { request } from "./network.mjs";
export class Library {
  constructor(
    dir,
    {
      quotaGB = Infinity,
      minFreeGB = 1,
      storageDirs = () => [],
      ffmpeg = "ffmpeg",
      ffprobe = "ffprobe",
      fetchResource = request,
      fetchToFile,
      automaticSubtitles = () => false,
      log = () => {},
    } = {},
  ) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, "library.json");
    // No fixed cap by default: the drive's free space is the limit. HGHUB_QUOTA_GB can still set one.
    this.quota = Number.isFinite(quotaGB) && quotaGB > 0 ? quotaGB * 1024 ** 3 : Infinity;
    this.storageDirs = storageDirs;
    this.minFree = minFreeGB * 1024 ** 3;
    this.ffmpeg = ffmpeg;
    this.ffprobe = ffprobe;
    this.fetchResource = fetchResource;
    this.fetchToFile = fetchToFile;
    this.automaticSubtitles = automaticSubtitles;
    this.log = log;
    this.paused = false;
    this.jobs = [];
    this.active = null;
    try {
      this.jobs = JSON.parse(fs.readFileSync(this.file, "utf8"));
    } catch {}
    for (const j of this.jobs) delete j.organizing;
    for (const j of this.jobs)
      if (["downloading", "converting"].includes(j.status)) {
        j.status = "failed";
        j.error = "Server restarted; retry this download";
        j.ended = Date.now();
        this.log("downloads", "error", "Download interrupted because HGhubX was closed", { job: j });
      }
    this.save();
  }
  save() {
    fs.writeFileSync(this.file + ".tmp", JSON.stringify(this.jobs));
    fs.renameSync(this.file + ".tmp", this.file);
  }
  videoFile(job) {return mediaPath(job) || path.join(this.dir,job.key,"video.mp4");}
  used() {
    let n = 0;
    for (const j of this.jobs) {
      const d = path.join(this.dir, j.key);
      if (fs.existsSync(d))
        for (const f of fs.readdirSync(d))
          n += fs.statSync(path.join(d, f)).size;
    }
    for (const j of this.jobs) {
      const file=mediaPath(j);
      if(file && fs.existsSync(file))n+=fs.statSync(file).size;
      if(file)for(const suffix of [".eng.srt",".eng.vtt"]) {const sidecar=file.slice(0,-4)+suffix;if(fs.existsSync(sidecar))n+=fs.statSync(sidecar).size;}
    }
    return n;
  }
  // Free space on every drive HGhubX writes to: the staging folder and the media folder.
  drives() {
    const seen = new Map();
    for (const dir of [this.dir, ...this.storageDirs()].filter(Boolean)) {
      try {
        const s = fs.statfsSync(dir);
        const root = path.parse(path.resolve(dir)).root.toUpperCase();
        if (!seen.has(root)) seen.set(root, { path: dir, root, free: s.bavail * s.bsize, total: s.blocks * s.bsize });
      } catch {}
    }
    return [...seen.values()];
  }
  room(extra = 0) {
    if (this.quota !== Infinity && this.used() + extra > this.quota)
      throw Error(`Download storage limit reached (${Math.round(this.quota / 1024 ** 3)} GB, set by HGHUB_QUOTA_GB)`);
    for (const drive of this.drives())
      if (drive.free - extra < this.minFree)
        throw Error(`Drive ${drive.root} is almost full (less than ${Math.round(this.minFree / 1024 ** 3)} GB free). Free up space to continue downloading.`);
  }
  add({ id, ep, title, quality = "auto", convertToHevc = false, sourceId = "legacy", redownload = false }) {
    if (
      !Number.isSafeInteger(id) ||
      id < 1 ||
      !Number.isSafeInteger(ep) ||
      ep < 1 ||
      ep > 100000
    )
      throw Error("Invalid episode");
    if (!["auto", "standard", "hevc"].includes(quality)) throw Error("Invalid quality");
    const existing = this.jobs.find(
      (j) =>
        j.sourceId === sourceId &&
        j.id === id &&
        j.ep === ep &&
        (j.quality === quality || (quality === "auto" && j.quality === "hevc")) &&
        !["failed", "cancelled"].includes(j.status),
    );
    if (existing && redownload !== true) return existing;
    if (this.jobs.filter((j) => j.status === "queued").length >= 100)
      throw Error("Queue is full");
    this.room();
    const j = {
      key: crypto.randomUUID(),
      id,
      ep,
      title: String(title || `Video ${id}`).slice(0, 200),
      quality,
      sourceId,
      convertToHevc: convertToHevc === true,
      status: "queued",
      bytes: 0,
      progress: 0,
      created: Date.now(),
      ...(this.automaticSubtitles() && {subtitles:{status:"waiting-download"}}),
    };
    this.jobs.push(j);
    this.save();
    return j;
  }
  cancel(key) {
    const j = this.jobs.find((j) => j.key === key);
    if (!j) throw Error("Download not found");
    if (j.status === "complete")
      throw Error("Use delete for completed downloads");
    if (j.status !== "cancelled") this.log("downloads", "info", "Download cancelled", { job: j });
    j.status = "cancelled";
    j.ended = Date.now();
    if (this.active?.key === key) {
      this.active.controller.abort();
      this.active.process?.kill();
    } else
      fs.rmSync(path.join(this.dir, key), { recursive: true, force: true });
    this.save();
  }
  // Puts waiting downloads ahead of the others, or behind them. The list order is the download order.
  move(jobs, where) {
    if (!jobs.length) return;
    const moving = new Set(jobs);
    const rest = this.jobs.filter((j) => !moving.has(j));
    const first = rest.findIndex((j) => j.status === "queued");
    rest.splice(where === "next" && first >= 0 ? first : rest.length, 0, ...jobs);
    this.jobs = rest;
    this.save();
  }
  // Queues a failed or cancelled download again. False while its last attempt is still stopping.
  retry(j) {
    if (this.active?.key === j.key) return false;
    this.jobs = this.jobs.filter((x) => x !== j);
    const existing = this.jobs.some((x) => x.sourceId === j.sourceId && x.id === j.id && x.ep === j.ep && !["failed", "cancelled"].includes(x.status));
    if (!existing) {
      for (const k of ["error", "started", "ended", "transcoded", "preservedSubtitleTracks"]) delete j[k];
      Object.assign(j, { status: "queued", bytes: 0, progress: 0, retried: Date.now() });
      if (this.automaticSubtitles()) j.subtitles ||= { status: "waiting-download" };
      this.jobs.push(j);
      this.log("downloads", "info", "Download queued again", { job: j });
    }
    this.save();
    return true;
  }
  remove(key) {
    if (this.active?.key === key)
      throw Error("Cancel and wait before deleting");
    const job=this.jobs.find(j=>j.key===key), media=job && mediaPath(job);
    if(media)for(const file of [media,media.slice(0,-4)+".eng.srt",media.slice(0,-4)+".eng.vtt"])if(fs.existsSync(file))fs.unlinkSync(file);
    if (job?.status === "complete") this.log("files", "info", "Downloaded video deleted", { job });
    this.jobs = this.jobs.filter((j) => j.key !== key);
    fs.rmSync(path.join(this.dir, key), { recursive: true, force: true });
    fs.rmSync(path.join(this.dir, "thumbs", `${key}.jpg`), { force: true });
    this.save();
  }
  async pump(getPlayback) {
    if (this.active || this.paused) return;
    const j = this.jobs.find((j) => j.status === "queued");
    if (!j) return;
    this.active = { key: j.key, controller: new AbortController() };
    const signal = this.active.controller.signal;
    const dir = path.join(this.dir, j.key);
    fs.mkdirSync(dir, { recursive: true });
    try {
      j.status = "downloading";
      j.started = Date.now();
      this.save();
      const info = await getPlayback(j.id, j.ep, j.sourceId);
      const ranked = (info.qualities || [])
        .filter(q => typeof q.url === "string" && q.url && (Number(q.height) > 0 || Number(q.bandwidth) > 0))
        .sort((a, b) => (Number(b.width) * Number(b.height) || Number(b.height) || 0) - (Number(a.width) * Number(a.height) || Number(a.height) || 0) || (Number(b.bandwidth) || 0) - (Number(a.bandwidth) || 0));
      let url = j.quality === "auto" && ranked.length ? ranked[0].url :
        j.quality !== "standard"
          ? info.video_url_hevc || info.video_url
          : info.video_url;
      if (!url) throw Error("No stream is available for this episode. Sign in to the video service in Settings, or try another episode.");
      const get = async (u, max = 32 * 1024 * 1024) =>
        this.fetchResource(u, {
          sourceId: j.sourceId,
          signal,
          max,
          onChunk: (c) => {
            this.room(c.length);
            j.bytes += c.length;
          },
        });
      let inputFile = "local.m3u8";
      if (/\.mp4(?:\?|$)/i.test(url) && this.fetchToFile) {
        inputFile = "source.mp4";
        await this.fetchToFile(url, path.join(dir, inputFile), { sourceId: j.sourceId, signal, onChunk: c => { this.room(c.length); j.bytes += c.length; } });
      } else {
      let response;
      try {
        response = await get(url, 2 * 1024 * 1024);
        if (!response.bytes.toString().trimStart().startsWith("#EXTM3U"))
          throw Error("This download requires an HLS playlist");
      } catch (error) {
        if (signal.aborted || j.quality !== "auto" || !info.video_url || url === info.video_url) throw error;
        response = await get(info.video_url, 2 * 1024 * 1024);
      }
      let text = response.bytes.toString();
      if (!text.trimStart().startsWith("#EXTM3U"))
        throw Error("This download requires an HLS playlist");
      for (let depth = 0; text.includes("#EXT-X-STREAM-INF"); depth++) {
        if (depth > 3) throw Error("Playlist nesting limit");
        const lines = text.split(/\r?\n/);
        const variants = [];
        for (let i = 0; i < lines.length; i++)
          if (lines[i].startsWith("#EXT-X-STREAM-INF")) {
            if (/AUDIO=|SUBTITLES=/.test(lines[i]))
              throw Error(
                "Separate audio/subtitle renditions are not yet supported",
              );
            const uri = lines
              .slice(i + 1)
              .find((l) => l.trim() && !l.startsWith("#"));
            if (uri)
              variants.push({
                url: new URL(uri, response.url).href,
                rate: Number(/BANDWIDTH=(\d+)/.exec(lines[i])?.[1] || 0),
                pixels: (() => {
                  const size = /RESOLUTION=(\d+)x(\d+)/.exec(lines[i]);
                  return size ? Number(size[1]) * Number(size[2]) : 0;
                })(),
              });
          }
        variants.sort((a, b) => b.pixels - a.pixels || b.rate - a.rate);
        if (!variants[0]) throw Error("Empty master playlist");
        response = await get(variants[0].url, 2 * 1024 * 1024);
        text = response.bytes.toString();
      }
      if (!text.includes("#EXT-X-ENDLIST"))
        throw Error("Live streams cannot be downloaded");
      if (/#EXT-X-(BYTERANGE|GAP|PART|PRELOAD-HINT|SESSION-KEY)/.test(text))
        throw Error("Unsupported HLS layout");
      const lines = text.split(/\r?\n/);
      const total = lines.filter((l) => l.trim() && !l.startsWith("#")).length;
      let done = 0;
      let seq = 0;
      const resources = new Map();
      const save = async (uri, extension) => {
        const u = new URL(uri, response.url).href;
        if (resources.has(u)) return resources.get(u);
        const filename = `part-${seq++}.${extension}`;
        const r = await get(u);
        fs.writeFileSync(path.join(dir, filename), r.bytes);
        resources.set(u, filename);
        return filename;
      };
      const out = [];
      for (const line of lines) {
        if (signal.aborted) throw Error("Cancelled");
        if (line.startsWith("#EXT-X-KEY")) {
          if (
            !/METHOD=(AES-128|NONE)(?:,|$)/.test(line) ||
            (/KEYFORMAT=/.test(line) && !line.includes('KEYFORMAT="identity"'))
          )
            throw Error("Protected or unsupported encryption is not supported");
        }
        if (line.startsWith("#EXT-X-KEY") || line.startsWith("#EXT-X-MAP")) {
          const m = /URI="([^"]+)"/.exec(line);
          if (!m && !/^#EXT-X-KEY:METHOD=NONE\s*$/.test(line))
            throw Error("Unsupported playlist resource URI");
          out.push(
            m
              ? line.replace(
                  m[0],
                  `URI="${await save(m[1], line.startsWith("#EXT-X-KEY") ? "key" : "mp4")}"`,
                )
              : line,
          );
        } else if (line.trim() && !line.startsWith("#")) {
          out.push(await save(line.trim(), "ts"));
          j.progress = Math.round((++done / Math.max(1, total)) * 90);
          this.save();
        } else if (line.startsWith("#EXT") && /URI=|SERVER-URI=/.test(line))
          throw Error("Unsupported external playlist resource");
        else out.push(line);
      }
      fs.writeFileSync(path.join(dir, "local.m3u8"), out.join("\n"));
      }
      j.status = "converting";
      this.save();
      this.room(j.bytes);
      const run = (executable, args) => new Promise((resolve, reject) => {
        if (signal.aborted) return reject(Error("Cancelled"));
        const child = spawn(executable, args, { cwd: dir, windowsHide: true, signal });
        this.active.process = child;
        let error = "", output = "", storageError;
        const monitor = setInterval(() => {
          try { this.room(); } catch (e) { storageError = e; child.kill(); }
        }, 500);
        child.stdout.on("data", (b) => { output = (output + b.toString()).slice(-65536); });
        child.stderr.on("data", (b) => { error = (error + b.toString()).slice(-1000); });
        child.on("error", (e) => {
          clearInterval(monitor);
          reject(Error(e.code === "ENOENT" ? "FFmpeg and FFprobe must be installed and on PATH." : e.message));
        });
        child.on("close", (code) => {
          clearInterval(monitor);
          if (storageError) reject(storageError);
          else if (code === 0) resolve(output.trim());
          else reject(Error(error || "Conversion cancelled or failed"));
        });
      });
      let convert = false;
      if (j.convertToHevc) {
        const codec = await run(this.ffprobe, [
          "-v", "error", "-protocol_whitelist", "file,crypto,data", ...(inputFile.endsWith(".m3u8") ? ["-allowed_extensions", "ALL"] : []),
          "-i", inputFile, "-select_streams", "v:0",
          "-show_entries", "stream=codec_name", "-of", "csv=p=0",
        ]);
        convert = codec.split(/\r?\n/).some((name) => name.trim() && name.trim() !== "hevc");
      }
      const subtitleProbe = JSON.parse(await run(this.ffprobe,[
        "-v","error","-protocol_whitelist","file,crypto,data",...(inputFile.endsWith(".m3u8")?["-allowed_extensions","ALL"]:[]),
        "-i",inputFile,"-select_streams","s","-show_entries","stream=index,codec_name","-of","json",
      ]));
      const subtitleStreams=(subtitleProbe.streams || []).filter(s=>isTextSubtitle(s.codec_name));
      if(subtitleStreams.length>32)throw Error("Too many embedded subtitle tracks.");
      j.preservedSubtitleTracks=subtitleStreams.length;
      j.transcoded = convert;
      this.save();
      await run(
          this.ffmpeg,
          [
            "-nostdin",
            "-v",
            "error",
            "-protocol_whitelist",
            "file,crypto,data",
            ...(inputFile.endsWith(".m3u8") ? ["-allowed_extensions", "ALL"] : []),
            "-i",
            inputFile,
            "-map",
            "0:v?",
            "-map",
            "0:a?",
            ...subtitleStreams.flatMap(s=>["-map",`0:${s.index}`]),
            ...(convert ? [
              "-c:v", "libx265", "-crf", "24", "-preset", "medium",
              "-pix_fmt", "yuv420p", "-x265-params", "pools=4:frame-threads=2:log-level=error",
              "-c:a", "copy", "-tag:v", "hvc1",
            ] : ["-c", "copy", ...(j.convertToHevc ? ["-tag:v", "hvc1"] : [])]),
            ...(subtitleStreams.length ? ["-c:s","mov_text"] : []),
            "-movflags",
            "+faststart",
            "-n",
            "video.mp4",
          ],
      );
      this.room();
      if (signal.aborted) throw Error("Cancelled");
      for (const f of fs.readdirSync(dir))
        if (f !== "video.mp4") fs.rmSync(path.join(dir, f));
      j.status = "complete";
      j.completed = Date.now();
      j.progress = 100;
      j.bytes = fs.statSync(path.join(dir, "video.mp4")).size;
      this.log("downloads", "done", "Downloaded", { job: j, startedAt: j.started, ms: j.completed - j.started, bytes: j.bytes });
    } catch (e) {
      if (j.status !== "cancelled") {
        j.status = "failed";
        j.error = e.message;
        j.ended = Date.now();
        this.log("downloads", "error", "Download failed", { job: j, detail: e.message, startedAt: j.started, ms: j.ended - j.started });
      }
      fs.rmSync(dir, { recursive: true, force: true });
    } finally {
      this.active = null;
      this.save();
      setImmediate(() => this.pump(getPlayback));
    }
  }
}
