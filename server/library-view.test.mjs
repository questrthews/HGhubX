import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { seriesList, thumbnail } from "./library-view.mjs";
import { Library } from "./library.mjs";

const job = (o) => ({ status: "complete", sourceId: "a", id: 1, ep: 1, title: "剧", key: crypto.randomUUID(), created: 1, ...o });

test("groups completed downloads into series across sources", () => {
  const list = seriesList([
    job({ ep: 2, mediaTitle: "The CEO's Secret", position: 10, duration: 100 }),
    job({ ep: 1, position: 95, duration: 100, watchedAt: 50 }),
    job({ ep: 3, status: "queued" }),
    job({ sourceId: "b", id: 1, ep: 1, title: "Other", created: 5 }),
    job({ ep: 2, created: 9, key: "newer" }),
  ]);
  assert.equal(list.length, 2);
  const first = list.find((s) => s.sourceId === "a");
  assert.equal(first.englishTitle, "The CEO's Secret");
  assert.deepEqual(first.episodes.map((e) => e.ep), [1, 2]);
  assert.equal(first.episodes[1].key, "newer"); // newest copy of a duplicate episode wins
  assert.equal(first.watched, 1);
  assert.equal(first.nextKey, "newer");
  assert.equal(list[0].sourceId, "a"); // recently watched first
});

test("creates and caches a poster frame from the downloaded video", async (t) => {
  if (spawnSync("ffmpeg", ["-version"]).status !== 0) return t.skip("FFmpeg is not installed");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hghub-thumb-"));
  try {
    const library = new Library(dir, { minFreeGB: 0 });
    const j = job({ duration: 2 });
    fs.mkdirSync(path.join(dir, j.key));
    const made = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=320x568:rate=10:duration=2", "-pix_fmt", "yuv420p", path.join(dir, j.key, "video.mp4")]);
    assert.equal(made.status, 0, made.stderr.toString());
    library.jobs.push(j);
    const file = await thumbnail(library, j);
    assert.ok(fs.statSync(file).size > 500);
    assert.equal(await thumbnail(library, j), file);
    library.remove(j.key);
    assert.equal(fs.existsSync(file), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
