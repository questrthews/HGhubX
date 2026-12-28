import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { Subtitles, recognitionLimit } from "./subtitles.mjs";
import { Library } from "./library.mjs";
import { Translator } from "./translation.mjs";

// The stand-in for Python is a shell script, so these run on Linux and macOS only.
const skip = process.platform === "win32";
const until = async check => {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail("Timed out");
};

function setup(t, { jobs, transcribe = "exit 1", audio = true, translator } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hghub-subs-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "downloads");
  fs.mkdirSync(dir);
  const base = path.join(root, "base.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=black:s=64x64:d=1",
    ...(audio ? ["-f", "lavfi", "-i", "anullsrc", "-shortest"] : []), base]);
  for (const job of jobs) {
    if (job.status !== "complete" || job.missing) continue;
    fs.mkdirSync(path.join(dir, job.key));
    fs.copyFileSync(base, path.join(dir, job.key, "video.mp4"));
  }
  fs.writeFileSync(path.join(dir, "library.json"), JSON.stringify(jobs));
  const python = path.join(root, "python");
  // $1 is the script, $2 the video and $3 the output file.
  fs.writeFileSync(python, `#!/bin/sh\ncase "$1" in *transcribe.py) echo run >> "${root}/runs"; ${transcribe};; *) exit 1;; esac\n`, { mode: 0o755 });
  const library = new Library(dir, { minFreeGB: 0 });
  const make = () => new Subtitles(library, translator || { status: () => ({ configured: true }) }, { HGHUB_WHISPER_PYTHON: python });
  const runs = () => { try { return fs.readFileSync(path.join(root, "runs"), "utf8").trim().split("\n").length; } catch { return 0; } };
  return { root, dir, library, subtitles: make(), runs };
}
const episode = (ep, subtitles = { status: "queued", manual: true }, more = {}) =>
  ({ key: `aaaa-${ep}`, id: 1, ep, title: "Show", sourceId: "s", status: "complete", ...(subtitles && { subtitles }), ...more });
const nothing = `echo '{"segments":[]}' > "$3"`;
const speech = `echo '{"segments":[{"start":0,"end":1,"text":"你好吗"}]}' > "$3"`;

test("a video without speech finishes and the queue moves on", { skip }, async t => {
  const { library, subtitles, runs } = setup(t, { jobs: [episode(1), episode(2)], transcribe: nothing });
  await subtitles.tick();
  assert.equal(library.jobs[0].subtitles.status, "no-speech");
  assert.equal(library.jobs[0].subtitles.error, undefined);
  await subtitles.tick();
  assert.equal(library.jobs[1].subtitles.status, "no-speech");
  await subtitles.tick();
  assert.equal(runs(), 2);
  // Asking again listens again instead of reusing the empty transcript.
  subtitles.request(library.jobs[0]);
  await subtitles.tick();
  assert.equal(runs(), 3);
  assert.equal(library.jobs[0].subtitles.status, "no-speech");
});

test("a video with no sound track counts as no speech", { skip }, async t => {
  const { library, subtitles, runs } = setup(t, { jobs: [episode(1)], audio: false });
  await subtitles.tick();
  assert.equal(library.jobs[0].subtitles.status, "no-speech");
  assert.equal(runs(), 0);
});

test("a recognition failure is still reported as a failure", { skip }, async t => {
  const { library, subtitles } = setup(t, { jobs: [episode(1)] });
  await subtitles.tick();
  assert.equal(library.jobs[0].subtitles.status, "failed");
  assert.match(library.jobs[0].subtitles.error, /Speech recognition failed/);
});

test("old no-speech failures leave the queue at startup", { skip }, t => {
  const { library } = setup(t, { jobs: [
    episode(1, { status: "failed", manual: true, error: "No speech or selectable subtitles were detected. OCR only verifies existing cues." }),
    episode(2, { status: "failed", manual: true, error: "Translation provider HTTP 500" }),
  ] });
  assert.deepEqual(library.jobs.map(j => j.subtitles.status), ["no-speech", "failed"]);
});

test("removing the episode in progress stops it and starts the next one", { skip }, async t => {
  const { library, subtitles, runs } = setup(t, { jobs: [episode(1), episode(2)], transcribe: "exec sleep 30" });
  const work = subtitles.tick();
  await until(() => runs() === 1);
  await subtitles.remove([library.jobs[0]]);
  await work;
  assert.equal(subtitles.active, null);
  assert.equal(library.jobs[0].subtitles, undefined);
  assert.equal(library.jobs.length, 2);
  const next = subtitles.tick();
  assert.equal(subtitles.active, "aaaa-2");
  await until(() => runs() === 2);
  await subtitles.stop();
  await next;
});

test("removal does not wait for a slow translation, and can be asked for again", { skip }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hghub-tr-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const translator = new Translator(root, { HGHUB_TRANSLATOR: "ollama" });
  let asked = 0;
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = (url, { signal }) => { asked++; return new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason))); };
  const { library, subtitles } = setup(t, { jobs: [episode(1)], transcribe: speech, translator });
  const work = subtitles.tick();
  await until(() => asked === 1);
  const removed = subtitles.remove([library.jobs[0]]);
  subtitles.request(library.jobs[0]);
  await removed;
  await work;
  assert.equal(library.jobs[0].subtitles.status, "queued");
  assert.equal(asked, 1);
  assert.equal(translator.pending.size, 0);
});

test("removing a rebuild brings back the finished subtitles", { skip }, async t => {
  const { library, subtitles } = setup(t, { jobs: [episode(1, { status: "complete", completedAt: 5 })] });
  subtitles.request(library.jobs[0], true);
  await subtitles.tick();
  assert.equal(library.jobs[0].subtitles.status, "failed");
  subtitles.request(library.jobs[0], true);
  await subtitles.removeQueued();
  assert.deepEqual(library.jobs[0].subtitles, { status: "complete", completedAt: 5 });
});

test("clearing only failures leaves the rest queued", { skip }, async t => {
  const { library, subtitles } = setup(t, { jobs: [episode(1, { status: "failed", error: "x" }), episode(2), episode(3, { status: "no-speech" })] });
  await subtitles.removeQueued(true);
  assert.deepEqual(library.jobs.map(j => j.subtitles?.status), [undefined, "queued", "no-speech"]);
});

test("a missing or invalid video file fails instead of hanging", { skip }, async t => {
  const { library, subtitles } = setup(t, { jobs: [
    episode(1, undefined, { missing: true }),
    episode(2, undefined, { media: { root: "/media", relative: "../elsewhere.mp4" } }),
  ] });
  await subtitles.tick();
  await subtitles.tick();
  for (const job of library.jobs) {
    assert.equal(job.subtitles.status, "failed");
    assert.match(job.subtitles.error, /could not be found/);
  }
  assert.equal(subtitles.active, null);
});

test("subtitles stop waiting for a download that failed or was cancelled", { skip }, async t => {
  const waiting = { status: "waiting-download", manual: true };
  const { library, subtitles } = setup(t, { jobs: [
    episode(1, { ...waiting }, { status: "failed" }), episode(2, { ...waiting }, { status: "cancelled" }), episode(3, { ...waiting }, { status: "queued" }),
  ] });
  await subtitles.tick();
  assert.deepEqual(library.jobs.map(j => j.subtitles?.status), [undefined, undefined, "waiting-download"]);
});

test("the recognition limit follows the video length", () => {
  assert.equal(recognitionLimit(180), (30 * 60 + 1440) * 1000);
  assert.equal(recognitionLimit(0), 4 * 3600000);
  assert.equal(recognitionLimit(36000), 4 * 3600000);
});

// Answers like Ollama, slowly enough for the next episode to be read meanwhile.
const slowTranslator = (delay = 60) => ({
  lanes: [{}, {}],
  status: () => ({ configured: true }),
  storyContext: async () => "Notes",
  reconcileSubtitle: async () => { await new Promise(resolve => setTimeout(resolve, delay)); return "How are you?"; },
  polishScene: async lines => lines.map(line => ({ id: line.id, translation: line.english })),
});

test("the next episode is read while the current one is translated, and only once", { skip }, async t => {
  const { library, subtitles, runs } = setup(t, { jobs: [episode(1), episode(2), episode(3)], transcribe: speech, translator: slowTranslator(300) });
  const work = subtitles.tick();
  await until(() => runs() === 3);
  assert.equal(library.jobs[0].subtitles.status, "reconciling");
  assert.equal(library.jobs[1].subtitles.status, "queued");
  await work;
  await subtitles.tick();
  await subtitles.tick();
  assert.deepEqual(library.jobs.map(j => j.subtitles.status), ["complete", "complete", "complete"]);
  assert.equal(runs(), 3);
  assert.ok(library.jobs[1].subtitles.steps.some(entry => entry.step === "transcribing" && entry.ms >= 0));
  assert.ok(library.jobs[1].subtitles.steps.every(entry => entry.ms >= 0));
});

test("removing, pausing or releasing an episode that is being read ahead stops the reading", { skip }, async t => {
  const { root, library, subtitles, runs } = setup(t, { jobs: [episode(1), episode(2)],
    transcribe: `if [ -e "${"$"}{0%/*}/slow" ]; then exec sleep 30; fi; ${speech}`, translator: slowTranslator(1500) });
  const work = subtitles.tick();
  await until(() => runs() === 1);
  fs.writeFileSync(path.join(root, "slow"), "");
  await until(() => runs() === 2);
  assert.deepEqual(subtitles.busy(), ["aaaa-1", "aaaa-2"]);
  await subtitles.release("aaaa-2");
  assert.deepEqual(subtitles.busy(), ["aaaa-1"]);
  assert.equal(subtitles.children.size, 0);
  assert.equal(library.jobs[1].subtitles.status, "queued");
  await subtitles.stop();
  await work;
  assert.deepEqual(subtitles.busy(), []);
});

test("an episode whose turn comes while it is still being read waits for that reading", { skip }, async t => {
  const { root, library, subtitles, runs } = setup(t, { jobs: [episode(1), episode(2)],
    transcribe: `if [ -e "${"$"}{0%/*}/slow" ]; then sleep 1; fi; ${speech}`, translator: slowTranslator(100) });
  const work = subtitles.tick();
  await until(() => runs() === 1);
  fs.writeFileSync(path.join(root, "slow"), "");
  await work;
  await subtitles.tick();
  assert.equal(library.jobs[1].subtitles.status, "complete");
  assert.equal(runs(), 2);
});

test("a crash in the graphics libraries falls back to the processor", { skip }, async t => {
  const { library, subtitles, runs } = setup(t, { jobs: [episode(1), episode(2)],
    transcribe: `case "$*" in *"--device cpu"*) ${speech};; *) exit 9;; esac`, translator: slowTranslator(1) });
  await subtitles.tick();
  await subtitles.tick();
  assert.deepEqual(library.jobs.map(j => j.subtitles.status), ["complete", "complete"]);
  assert.equal(runs(), 3);
});
