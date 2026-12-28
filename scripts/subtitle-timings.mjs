// Prints how long each subtitle step took, from the times the work files were saved.
// Read-only and offline. It never prints titles, file names, folders, ids, sources or subtitle text.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const LIMIT = 25;
const data = process.env.HGHUB_DATA || path.join(os.homedir(), "HGhubX-Library");
const downloads = path.join(data, "downloads");
const saved = file => { try { return fs.statSync(file).mtimeMs; } catch { return null; } };
const count = (file, field) => {
  try { const list = JSON.parse(fs.readFileSync(file, "utf8"))[field]; return Array.isArray(list) ? list : []; } catch { return null; }
};
const clock = ms => ms ? new Date(ms).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "-";
const length = ms => {
  if (ms === null || ms < 0) return "-";
  const s = Math.round(ms / 1000);
  if (s >= 3 * 3600) return "(paused)";
  return s >= 60 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s` : `${s}s`;
};
const between = (a, b) => a && b ? b - a : null;

let jobs, folders;
try {
  jobs = JSON.parse(fs.readFileSync(path.join(downloads, "library.json"), "utf8"));
  folders = fs.readdirSync(downloads, { withFileTypes: true }).filter(entry => entry.isDirectory());
} catch {
  console.log("Could not read the HGhubX downloads list. Nothing was changed.");
  process.exit(1);
}

const episodes = folders.map(entry => {
  const file = name => path.join(downloads, entry.name, name);
  const speech = count(file("transcript.json"), "segments");
  return {
    embedded: saved(file("embedded.json")), speech: saved(file("transcript.json")), screen: saved(file("ocr.json")),
    done: saved(file("english.vtt")), lines: count(file("reconciled.json"), "cues")?.length ?? null,
    minutes: speech?.length ? speech.at(-1).end / 60 : null,
  };
}).filter(episode => episode.speech).sort((a, b) => a.speech - b.speech).slice(-LIMIT);

console.log(`HGhubX subtitle timings (latest ${episodes.length} episodes, oldest first)\n`);
const table = [["#", "Listening finished", "Talk ends at", "Lines", "Listening", "Reading screen", "Story+translate+polish", "Whole episode"]];
episodes.forEach((e, i) => table.push([
  String(i + 1), clock(e.speech), e.minutes ? `${e.minutes.toFixed(1)} min` : "-", String(e.lines ?? "-"),
  length(between(e.embedded, e.speech)), length(between(e.speech, e.screen)), length(between(e.screen, e.done)), length(between(e.embedded, e.done)),
]));
const widths = table[0].map((_, column) => Math.max(...table.map(row => row[column].length)));
for (const row of table) console.log(row.map((cell, column) => cell.padEnd(widths[column])).join("  ").trimEnd());

const tally = {};
for (const job of jobs) {
  const status = String(job.subtitles?.status || "not requested").replace(/[^a-z -]/g, "");
  tally[status] = (tally[status] || 0) + 1;
}
console.log("\nSubtitle status of all downloads:");
for (const [status, n] of Object.entries(tally)) console.log(`  ${status}: ${n}`);

const day = Date.now() - 24 * 3600000;
const downloaded = jobs.map(job => job.completed).filter(at => at > day).sort((a, b) => a - b);
const subtitled = jobs.map(job => job.subtitles?.completedAt).filter(at => at > day).sort((a, b) => a - b);
console.log("\nLast 24 hours:");
for (const [name, list] of [["Downloads", downloaded], ["Subtitles", subtitled]]) {
  console.log(`  ${name} finished: ${list.length}${list.length ? ` (${clock(list[0])} to ${clock(list.at(-1))})` : ""}`);
}
