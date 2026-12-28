import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EpisodeChecks, countEpisodes, detailUrl, stateFileFor } from "./episode-checks.mjs";
import { adapterBody } from "./source-add.mjs";

const mac = id => ({ id, name: id, author: "MacCMS Subscription", version: "1.0.0" });
const play = n => Array.from({ length: n }, (_, i) => `第${i + 1}集$https://cdn.example/${i + 1}.m3u8`).join("#");

function setup(t, { sources, favs = {}, jobs = [], active = null, sites = {}, detail }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hghub-episodes-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const world = { dir, active, sites, jobs, now: 1e12, urls: [], save: (id, list) => fs.writeFileSync(stateFileFor(dir, id), JSON.stringify({ favs: list })) };
  for (const [id, list] of Object.entries(favs)) world.save(id, list);
  world.make = () => new EpisodeChecks(dir, {
    snapshot: async () => ({ sources, activeSourceId: world.active }),
    jobs: () => world.jobs,
    detail: detail || (async () => { throw Error("not active"); }),
    apiFor: s => `https://${s.id}.example/api.php/provide/vod`,
    fetchJson: async url => {
      world.urls.push(url);
      const u = new URL(url), site = world.sites[u.hostname.split(".")[0]];
      if (typeof site === "string") throw Error(site);
      const ids = u.searchParams.get("ids").split(",").map(Number);
      const list = ids.filter(id => site[id]).map(id => ({ vod_id: String(id), vod_name: `Show ${id}`, vod_play_from: "m3u8", vod_play_url: play(site[id]) }));
      return { code: 1, list: site.single && ids.length > 1 ? list.slice(0, 1) : list };
    },
    now: () => world.now,
  });
  world.checks = world.make();
  return world;
}
const show = (w, key) => w.checks.status().shows.find(s => s.key === key);

test("reports episodes added since the first check, for favorites and downloads on every source", async t => {
  const w = setup(t, {
    sources: [mac("a"), mac("b")], active: "a", favs: { a: [1, 2] }, sites: { a: { 1: 10, 2: 5 }, b: { 7: 20 } },
    jobs: [{ sourceId: "b", id: 7, ep: 18, title: "Seven", status: "complete" }, { sourceId: "b", id: 8, ep: 1, status: "failed" }],
  });
  await w.checks.tick();
  assert.equal(w.checks.status().newShows, 0);
  assert.equal(w.checks.status().shows.length, 3);
  assert.equal(w.urls.length, 2, "shows of one source share a request");
  assert.equal(show(w, "b:7").lastDownloaded, 18);

  w.sites.a[1] = 12; w.sites.b[7] = 21;
  await w.checks.tick();
  assert.equal(w.checks.status().newShows, 0, "not due yet");
  w.now += 6 * 3600000;
  await w.checks.tick();
  assert.deepEqual([show(w, "a:1").newCount, show(w, "a:1").seen, show(w, "a:2").newCount, show(w, "b:7").newCount], [2, 10, 0, 1]);

  // Survives a restart, and stays new until it has been seen.
  w.checks = w.make();
  await w.checks.run();
  assert.equal(show(w, "a:1").newCount, 2);
  w.checks.seen({ sourceId: "a", id: 1, count: 13 });
  assert.equal(show(w, "a:1").newCount, 0);
  w.sites.a[1] = 13;
  await w.checks.run();
  assert.equal(show(w, "a:1").newCount, 0, "the thirteenth was already on screen");
  w.checks.seen({ all: true });
  assert.equal(w.checks.status().newShows, 0);
});

test("a failing site or a short list never loses or invents new episodes", async t => {
  const w = setup(t, { sources: [mac("a")], favs: { a: [1] }, sites: { a: { 1: 10 } } });
  await w.checks.run();
  w.sites.a = "Upstream HTTP 502";
  await w.checks.run();
  assert.match(show(w, "a:1").error, /server is returning errors/);
  assert.equal(show(w, "a:1").count, 10);
  w.sites.a = { 1: 4 };
  await w.checks.run();
  w.sites.a = { 1: 10 };
  await w.checks.run();
  assert.equal(show(w, "a:1").newCount, 0);
  assert.equal(show(w, "a:1").error, "");
  w.sites.a = {};
  await w.checks.run();
  assert.match(show(w, "a:1").error, /no longer lists/);
});

test("handles sites that answer one id at a time", async t => {
  const w = setup(t, { sources: [mac("a")], favs: { a: [1, 2, 3] }, sites: { a: { 1: 1, 2: 2, 3: 3, single: true } } });
  await w.checks.run();
  assert.deepEqual([1, 2, 3].map(id => show(w, `a:${id}`).count), [1, 2, 3]);
  assert.equal(w.checks.status().done, 3);
});

test("other sources wait until they are active, and new saves are checked without a full run", async t => {
  let episodes = 3;
  const w = setup(t, {
    sources: [mac("a"), { id: "plugin", name: "Plugin" }], active: "a", favs: { a: [1], plugin: [5] }, sites: { a: { 1: 1, 2: 2 } },
    detail: async () => ({ title: "Five", episodes: Array.from({ length: episodes }, (_, i) => ({ ep_num: i + 1 })) }),
  });
  await w.checks.tick();
  assert.equal(show(w, "plugin:5").waiting, true);
  w.active = "plugin"; w.save("a", [1, 2]); w.urls.length = 0;
  await w.checks.tick();
  assert.equal(show(w, "plugin:5").count, 3);
  assert.equal(show(w, "a:2").count, 2);
  assert.equal(w.urls.length, 1);
  w.save("a", [2]);
  await w.checks.tick();
  assert.equal(show(w, "a:1"), undefined);
  assert.equal(w.checks.records["a:1"], undefined);
});

test("a source blocked for the server is read through the host while active", async t => {
  const w = setup(t, { sources: [mac("a")], active: "a", favs: { a: [1] }, sites: { a: "Local or reserved network target blocked" }, detail: async () => ({ title: "One", episode_count: 4 }) });
  await w.checks.run();
  assert.equal(show(w, "a:1").count, 4);
});

test("counts episodes exactly like the installed source adapter", () => {
  const parse = new Function("API_ORIGIN", "module", "host", adapterBody() + "\nreturn parseEpisodes;")("https://s.example", {}, {});
  for (const v of [
    { vod_play_from: "a$$$b", vod_play_url: `${play(3)}$$$${play(8)}` },
    { vod_play_from: "web$$$m3u8", vod_play_url: `1$https://x.example/share/1#2$https://x.example/share/2#3$https://x.example/share/3$$$${play(2)}` },
    { vod_play_from: "x", vod_play_url: "1$http://x.example/1.mp4##2$//x.example/2.mp4#3$/3.mp4#bad" },
    { vod_play_from: "x$$$y", vod_play_url: "HD$https://x.example/a.html$$$" },
    { vod_play_url: "" }, {},
  ]) assert.equal(countEpisodes(v, "https://s.example"), parse(v).length, JSON.stringify(v));
});

test("adds ids to every style of API address", () => {
  assert.equal(detailUrl("https://a.example/api.php/provide/vod", [1, 2]), "https://a.example/api.php/provide/vod?ac=detail&ids=1,2");
  assert.equal(detailUrl("https://a.example/?k=1", [3]), "https://a.example/?k=1&ac=detail&ids=3");
  const proxied = new URL(detailUrl("https://p.example/?url=https://a.example/vod", [1, 2]));
  assert.equal(proxied.searchParams.get("url"), "https://a.example/vod?ac=detail&ids=1,2");
});
