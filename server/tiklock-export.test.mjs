import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TikLockExport } from "./tiklock-export.mjs";

test("TikLock export links downloads into a TikLock extension index and removes deleted ones", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hghub-tiklock-"));
  const archive = path.join(dir, "archive");
  fs.mkdirSync(path.join(archive, "data"), { recursive: true });
  const media = path.join(dir, "media");
  fs.mkdirSync(media);
  const jobs = [[1, 2, 2000], [1, 1, 3000], [7, 1, 1000]].map(([id, ep, completed]) => {
    const key = `k${id}-${ep}`;
    fs.writeFileSync(path.join(media, `${key}.mp4`), key);
    return { key, id, ep, title: id === 1 ? "甜宠" : "复仇", mediaTitle: id === 1 ? "Sweet Love" : "", sourceId: "s", status: "complete", completed };
  });
  const library = { jobs, videoFile: (j) => path.join(media, `${j.key}.mp4`) };
  const translator = { status: () => ({ configured: true }), translate: async () => "Revenge" };
  const exporter = new TikLockExport(dir, library, translator);
  assert.throws(() => exporter.configure({ archive: media }), /TikLock archive/);
  exporter.configure({ archive });
  const first = await exporter.run();
  assert.deepEqual([first.series, first.episodes, first.linked, first.skipped], [2, 3, 3, 0]);

  const index = JSON.parse(fs.readFileSync(path.join(archive, "data/Extensions/hghubx/index.json"), "utf8"));
  assert.equal(index.format, "TikLock-Extension");
  assert.equal(index.version, 1);
  const files = Object.values(index.files).sort((a, b) => a.savedAt.localeCompare(b.savedAt));
  const sweet = files.filter((f) => f.title.startsWith("Sweet Love"));
  assert.deepEqual(sweet.map((f) => f.title), ["Sweet Love · Episode 1", "Sweet Love · Episode 2"]);
  assert.ok(files.some((f) => f.title === "Revenge · Episode 1"));
  assert.deepEqual(Object.values(index.watch).map((w) => w.name).sort(), ["Revenge", "Sweet Love"]);
  for (const f of files) {
    assert.match(f.file, /^data\/Extensions\/hghubx\/files\/[0-9a-f]{40}\.mp4$/);
    assert.equal(fs.statSync(path.join(archive, f.file)).nlink, 2);
  }

  library.jobs = jobs.slice(0, 2);
  const second = await exporter.run();
  assert.equal(second.removed, 1);
  assert.equal(fs.readdirSync(path.join(archive, "data/Extensions/hghubx/files")).length, 2);
});
