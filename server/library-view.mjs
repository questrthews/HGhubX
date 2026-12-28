import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

// Source-agnostic view of completed downloads, grouped into series. Works with
// no active source: everything comes from the local library state.

const CJK = /[\u3400-\u9fff]/;

export function seriesKey(job) {
  return `${job.sourceId || "legacy"}:${job.id}`;
}

export function seriesList(jobs) {
  const groups = new Map();
  for (const job of jobs) {
    if (job.status !== "complete") continue;
    const key = seriesKey(job);
    let group = groups.get(key);
    if (!group) {
      group = { key, sourceId: job.sourceId || "legacy", id: job.id, title: job.title, englishTitle: "", episodes: [], added: 0, lastWatched: 0 };
      groups.set(key, group);
    }
    if (job.mediaTitle && !CJK.test(job.mediaTitle)) group.englishTitle = job.mediaTitle;
    group.added = Math.max(group.added, job.completed || job.created || 0);
    group.lastWatched = Math.max(group.lastWatched, job.watchedAt || 0);
    const existing = group.episodes.findIndex((episode) => episode.ep === job.ep);
    const episode = {
      key: job.key,
      ep: job.ep,
      bytes: job.bytes || 0,
      position: job.position || 0,
      duration: job.duration || 0,
      subtitles: job.subtitles?.status === "complete",
      ...(job.subtitles?.status === "no-speech" && { noSpeech: true }),
      added: job.completed || job.created || 0,
    };
    // Keep one copy per episode: the newest download wins.
    if (existing < 0) group.episodes.push(episode);
    else if (episode.added >= group.episodes[existing].added) group.episodes[existing] = episode;
  }
  return [...groups.values()]
    .map((group) => {
      group.episodes.sort((a, b) => a.ep - b.ep);
      const watched = group.episodes.filter((e) => e.duration > 0 && e.position >= e.duration * 0.9).length;
      const next = group.episodes.find((e) => !(e.duration > 0 && e.position >= e.duration * 0.9)) || group.episodes[0];
      return { ...group, watched, nextKey: next?.key || null, thumbKey: group.episodes[0]?.key || null };
    })
    .sort((a, b) => Math.max(b.lastWatched, b.added) - Math.max(a.lastWatched, a.added));
}

const inflight = new Map();

// Returns the path of a cached poster frame for a downloaded episode, creating it
// with FFmpeg on first use. Frames are small JPEGs kept in the internal library folder.
export function thumbnail(library, job) {
  const dir = path.join(library.dir, "thumbs");
  const file = path.join(dir, `${job.key}.jpg`);
  if (fs.existsSync(file)) return Promise.resolve(file);
  if (inflight.has(job.key)) return inflight.get(job.key);
  const input = library.videoFile(job);
  const task = new Promise((resolve, reject) => {
    if (!fs.existsSync(input)) return reject(Error("Video file is missing"));
    fs.mkdirSync(dir, { recursive: true });
    const temp = file + ".tmp.jpg";
    const seek = job.duration > 8 ? Math.min(30, job.duration * 0.15) : 1;
    const child = spawn(library.ffmpeg, [
      "-hide_banner", "-loglevel", "error", "-y",
      "-ss", String(seek), "-i", input,
      "-frames:v", "1", "-vf", "scale=360:-2", "-q:v", "5", temp,
    ], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    let errors = "";
    child.stderr.on("data", (chunk) => { if (errors.length < 2000) errors += chunk; });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0 || !fs.existsSync(temp)) return reject(Error(errors.trim() || "Could not create thumbnail"));
      fs.renameSync(temp, file);
      resolve(file);
    });
  }).finally(() => inflight.delete(job.key));
  inflight.set(job.key, task);
  return task;
}
