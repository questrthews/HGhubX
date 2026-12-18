import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MaccmsCategories, leafChannels, apiFromCode, listUrl, isMaccms } from "./maccms-categories.mjs";

const classes = [
  { type_id: 1, type_pid: 0, type_name: "电影片" }, { type_id: 2, type_pid: 0, type_name: "连续剧" },
  ...Array.from({ length: 30 }, (_, i) => ({ type_id: 100 + i, type_pid: i % 2 ? 1 : 2, type_name: `类${i}` })),
  { type_id: 46, type_pid: 2, type_name: "短剧" }, { type_id: 52, type_pid: 0, type_name: "AI漫剧" },
  { type_id: 60, type_pid: 0, type_name: "子类12" },
];

test("keeps every leaf category, drama and AI first, junk and parents out", () => {
  const out = leafChannels(classes);
  assert.equal(out.length, 32);
  assert.deepEqual(out.slice(0, 2).map(c => c.label), ["AI漫剧", "短剧"]);
  assert.ok(!out.some(c => c.id === "1" || c.id === "2" || c.label === "子类12"));
});

test("face-swap categories are not treated as AI dramas", () => {
  const out = leafChannels([{ type_id: 1, type_name: "AI换脸" }, { type_id: 2, type_name: "国产" }, { type_id: 3, type_name: "AI短剧" }, { type_id: 4, type_name: "爽文短剧" }]);
  assert.deepEqual(out.map(c => c.label), ["AI短剧", "爽文短剧", "AI换脸", "国产"]);
});

test("flat sites keep all entries", () => {
  const out = leafChannels([{ type_id: 1, type_pid: null, type_name: "电影" }, { type_id: 73, type_pid: null, type_name: "ai短剧" }]);
  assert.deepEqual(out.map(c => c.id), ["73", "1"]);
});

test("reads the API address from package code and builds list URLs", () => {
  assert.equal(apiFromCode('// x\nconst API_URL = "https://a.example/inc/apijson.php";\nconst API_ORIGIN = "x";'), "https://a.example/inc/apijson.php");
  assert.equal(listUrl("https://a.example/api.php/provide/vod"), "https://a.example/api.php/provide/vod?ac=list");
  assert.equal(listUrl("https://p.example/?url=https://a.example/api.php/provide/vod"),
    "https://p.example/?url=" + encodeURIComponent("https://a.example/api.php/provide/vod?ac=list"));
});

test("decorates MacCMS sources once fetched and leaves others alone", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maccms-"));
  const store = path.join(dir, "store");
  fs.mkdirSync(path.join(store, "maccms.a.example", "releases", "1.0.0"), { recursive: true });
  fs.writeFileSync(path.join(store, "maccms.a.example", "releases", "1.0.0", "package.json"),
    JSON.stringify({ code: 'const API_URL = "https://a.example/xapi.php/provide/vod";' }));
  const urls = [];
  const cats = new MaccmsCategories(dir, { storeRoot: store, fetchList: async url => { urls.push(url); return { class: classes }; } });
  const snapshot = { activeSourceId: null, sources: [
    { id: "maccms.a.example", version: "1.0.0", author: "MacCMS Subscription", origins: ["https://a.example"], catalog: { channels: [{ id: "100", label: "类0", kind: "video", labelEn: "x" }] } },
    { id: "local.other", version: "1.0.0", author: "me", catalog: { channels: [{ id: "a", label: "A" }] } },
  ] };
  const first = cats.decorate(snapshot);
  assert.equal(first.sources[0].catalog.channels.length, 1);
  await cats.running;
  assert.deepEqual(urls, ["https://a.example/xapi.php/provide/vod?ac=list"]);
  const second = cats.decorate(snapshot);
  assert.equal(second.sources[0].catalog.channels.length, 32);
  assert.equal(second.sources[0].catalog.channels.find(c => c.id === "100").labelEn, "x");
  assert.equal(second.sources[1], snapshot.sources[1]);
  assert.equal(cats.running, null);
  const reloaded = new MaccmsCategories(dir, { storeRoot: store, fetchList: async () => { throw Error("no network"); } });
  assert.equal(reloaded.decorate(snapshot).sources[0].catalog.channels.length, 32);
  assert.ok(isMaccms({ description: "MacCMS JSON · a.example" }));
});

test("a failed fetch keeps the installed list and retries later", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maccms-"));
  let t = 1000;
  const cats = new MaccmsCategories(dir, { storeRoot: null, now: () => t, fetchList: async () => { throw Error("down"); } });
  const s = { id: "maccms.b", version: "1.0.0", author: "MacCMS Subscription", origins: ["https://b.example"], catalog: { channels: [{ id: "1", label: "电影" }] } };
  cats.decorate({ sources: [s] }); await cats.running;
  assert.equal(cats.records["maccms.b"].error, "down");
  assert.equal(cats.stale(s), false);
  t += 3600001;
  assert.equal(cats.stale(s), true);
});
