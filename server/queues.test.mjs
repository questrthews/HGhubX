import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Activity } from "./activity.mjs";
import { Batches } from "./batches.mjs";
import { Library } from "./library.mjs";
import { Queues } from "./queues.mjs";
import { Subtitles } from "./subtitles.mjs";

const until = async check => {
  for (let i = 0; i < 300; i++) { if (check()) return; await new Promise(r => setTimeout(r, 10)); }
  assert.fail("Timed out");
};
function setup(t, jobs = [], sources = { activeSourceId: "s", backgroundDownloads: true, sources: [{ id: "s" }, { id: "other" }] }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hghub-queues-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "downloads"));
  fs.writeFileSync(path.join(dir, "downloads", "library.json"), JSON.stringify(jobs));
  const activity = new Activity(dir);
  const episodes = { 7: 3, 8: 2 };
  const catalog = async ({ action, id }) => {
    if (action === "sources") return sources;
    if (!episodes[id]) throw Error("Site says no");
    return { title: `Show ${id}`, episodes: Array.from({ length: episodes[id] }, (_, i) => ({ ep_num: i + 1 })) };
  };
  const library = new Library(path.join(dir, "downloads"), { minFreeGB: 0, log: activity.add });
  const subtitles = new Subtitles(library, { status: () => ({ configured: true }) }, { HGHUB_WHISPER_PYTHON: process.execPath });
  const batches = new Batches(dir, library, catalog);
  const make = () => new Queues(dir, { library, subtitles, batches, activity, catalog, pump: () => {} });
  return { dir, activity, library, subtitles, batches, queues: make(), make };
}
const job = (ep, more = {}) => ({ key: `aaaa-${more.id || 1}-${ep}`, id: 1, ep, title: "Show", sourceId: "s", quality: "auto", status: "queued", ...more });
const order = library => library.jobs.filter(j => j.status === "queued").map(j => `${j.id}:${j.ep}`);

test("waiting downloads can be reordered and cancelled by show", async t => {
  const { library, queues } = setup(t, [job(9, { status: "complete" }), job(1), job(2), job(1, { id: 2 }), job(2, { id: 2 })]);
  await queues.apply({ queue: "downloads", action: "next", show: { sourceId: "s", id: 2 } });
  assert.deepEqual(order(library), ["2:1", "2:2", "1:1", "1:2"]);
  await queues.apply({ queue: "downloads", action: "last", keys: ["aaaa-2-1"] });
  assert.deepEqual(order(library), ["2:2", "1:1", "1:2", "2:1"]);
  assert.equal((await queues.apply({ queue: "downloads", action: "cancel", show: { sourceId: "s", id: 1 } })).count, 2);
  assert.deepEqual(order(library), ["2:2", "2:1"]);
  assert.equal(library.jobs.find(j => j.ep === 9).status, "complete");
  await assert.rejects(queues.apply({ queue: "downloads", action: "cancel" }), /Choose what/);
});

test("pausing holds the next download and is remembered", async t => {
  const { library, queues, make } = setup(t, [job(1)]);
  await queues.apply({ queue: "downloads", action: "pause" });
  await library.pump(async () => assert.fail("Started while paused"));
  assert.equal(library.jobs[0].status, "queued");
  library.paused = false;
  make();
  assert.equal(library.paused, true);
  await queues.apply({ queue: "downloads", action: "resume" });
  await library.pump(async () => { throw Error("No stream"); });
  assert.equal(library.jobs[0].status, "failed");
  assert.ok(library.jobs[0].started && library.jobs[0].ended);
});

test("failed downloads are retried in place, without copies", async t => {
  const { library, queues, activity } = setup(t, [
    job(1, { status: "failed", error: "x" }), job(2, { status: "cancelled" }),
    job(2, { key: "bbbb", status: "complete" }), job(3, { status: "failed", sourceId: "gone" }),
  ]);
  const result = await queues.apply({ queue: "downloads", action: "retry", all: true });
  assert.equal(result.count, 2);
  assert.match(result.note, /1 not retried/);
  assert.deepEqual(library.jobs.map(j => [j.ep, j.status]), [[2, "complete"], [3, "failed"], [1, "queued"]]);
  assert.equal(library.jobs[2].error, undefined);
  assert.equal((await queues.apply({ queue: "downloads", action: "remove", all: true })).count, 1);
  assert.equal(activity.list().entries[0].text, "Download queued again");
});

test("a batch does not bring back a show that was cancelled", async t => {
  const { library, queues, batches, activity } = setup(t);
  batches.add([7, 8], "s", false);
  await batches.tick();
  assert.equal(library.jobs.length, 3);
  await queues.apply({ queue: "downloads", action: "cancel", show: { sourceId: "s", id: 8 } });
  assert.equal(batches.items[0].status, "complete");
  await batches.tick();
  assert.equal(library.jobs.length, 3);
  assert.ok(activity.list({ area: "batches" }).entries.some(e => e.text === "3 episodes added to the download queue" && e.title === "Show 7"));
});

test("batches can be stopped, continued, retried and removed", async t => {
  const { library, queues, batches, activity } = setup(t);
  const batch = batches.add([9, 7], "s", false);
  await batches.tick();
  assert.equal(activity.list({ errors: true }).entries[0].detail, "Site says no");
  const act = action => queues.apply({ queue: "batches", action, keys: [batch.key] });
  assert.equal((await act("stop")).count, 1);
  await batches.tick();
  assert.equal(library.jobs.length, 0);
  assert.equal((await act("resume")).count, 1);
  await batches.tick();
  assert.equal(library.jobs.length, 3);
  assert.equal(batches.items[0].status, "complete-with-errors");
  assert.equal((await act("retry")).count, 1);
  assert.deepEqual(batches.items.at(-1).ids, [9]);
  await queues.apply({ queue: "batches", action: "remove", all: true });
  assert.equal(batches.items.length, 0);
});

test("subtitles can be reordered, and pausing returns the current episode to the front", async t => {
  const waiting = { subtitles: { status: "queued", manual: true }, status: "complete" };
  const { library, subtitles, queues } = setup(t, [job(2, waiting), job(1, waiting), job(1, { ...waiting, id: 2 })]);
  const upcoming = () => queues.status().subtitles.order;
  assert.deepEqual(upcoming(), ["aaaa-1-1", "aaaa-1-2", "aaaa-2-1"]);
  await queues.apply({ queue: "subtitles", action: "next", keys: ["aaaa-2-1"] });
  assert.deepEqual(upcoming(), ["aaaa-2-1", "aaaa-1-1", "aaaa-1-2"]);
  await queues.apply({ queue: "subtitles", action: "last", keys: ["aaaa-1-1"] });
  assert.deepEqual(upcoming(), ["aaaa-2-1", "aaaa-1-2", "aaaa-1-1"]);
  let stopped = false;
  subtitles.generate = (job, signal) => {
    subtitles.step(job.subtitles, "transcribing");
    return new Promise(resolve => signal.addEventListener("abort", () => { stopped = true; subtitles.active = null; resolve(); }));
  };
  void subtitles.tick();
  await until(() => library.jobs[2].subtitles.status === "transcribing");
  await queues.apply({ queue: "subtitles", action: "pause" });
  assert.ok(stopped);
  assert.equal(upcoming()[0], "aaaa-2-1");
  await subtitles.tick();
  assert.equal(subtitles.active, null);
  await queues.apply({ queue: "subtitles", action: "remove", all: true });
  assert.ok(library.jobs.every(j => !j.subtitles));
});

test("the history survives a restart, a cut-off line and its size limit", t => {
  const { dir } = setup(t);
  const log = new Activity(dir, { keep: 10 });
  for (let i = 1; i <= 30; i++) log.add("downloads", i % 2 ? "done" : "error", `Event ${i}`, { ms: i });
  fs.appendFileSync(log.file, '{"at":1,"te');
  const again = new Activity(dir, { keep: 10 });
  assert.equal(again.entries.at(-1).text, "Event 30");
  assert.ok(again.entries.length <= 12);
  again.add("app", "info", "After");
  assert.equal(new Activity(dir, { keep: 10 }).entries.at(-1).text, "After");
  const first = again.list({ area: "downloads", errors: true, limit: 2 });
  assert.deepEqual(first.entries.map(e => e.text), ["Event 30", "Event 28"]);
  assert.equal(first.more, true);
  assert.equal(again.list({ errors: true, limit: 2, before: first.entries[1].n }).entries[0].text, "Event 26");
  assert.equal(again.average("downloads", 2), 28);
  again.clear();
  assert.equal(new Activity(dir).entries.length, 0);
});
