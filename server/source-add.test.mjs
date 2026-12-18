import test from "node:test";
import assert from "node:assert/strict";
import { apiAddress, parseEntries, buildPackage, adapterBody, addSources, sourceId } from "./source-add.mjs";
import { explain, retryAfter } from "./source-profiles.mjs";

test("addresses become MacCMS API addresses", () => {
  assert.equal(apiAddress("tyyszy.com"), "https://tyyszy.com/api.php/provide/vod");
  assert.equal(apiAddress("http://caiji.x.com/api.php/provide/vod/?ac=list"), "https://caiji.x.com/api.php/provide/vod");
  assert.equal(apiAddress("https://a.com/api.php/provide/vod/at/json"), "https://a.com/api.php/provide/vod/at/json");
  assert.throws(() => apiAddress("ftp://a.com"), /HTTPS/);
  assert.equal(sourceId("https://cj.Example.com/api.php/provide/vod"), "maccms.cj.example.com");
});

test("subscription lists and plain lines are both read", () => {
  const luna = JSON.stringify({ api_site: { a: { name: "甲", api: "https://a.com/api.php/provide/vod" }, b: { name: "乙", api: "https://b.com/api.php/provide/vod" } } });
  assert.deepEqual(parseEntries(luna).map(e => e.name), ["甲", "乙"]);
  const tvbox = JSON.stringify({ sites: [{ type: 1, name: "C", api: "https://c.com/api.php/provide/vod" }, { type: 3, api: "csp_x" }] });
  assert.equal(parseEntries(tvbox).length, 1);
  assert.deepEqual(parseEntries("天涯 https://tyyszy.com\nb.com"), [{ api: "https://tyyszy.com", name: "天涯" }, { api: "b.com", name: "" }]);
});

test("packages match the Windows source manager's shape", () => {
  const adapter = adapterBody();
  assert.match(adapter, /buildUrl|fetchJson/);
  const pkg = buildPackage({ api: "https://a.com/api.php/provide/vod", name: "<b>A</b>", channels: Array.from({ length: 30 }, (_, i) => ({ id: String(i), label: "c" + i })), adapter });
  assert.equal(pkg.manifest.id, "maccms.a.com");
  assert.equal(pkg.manifest.name, "bA/b");
  assert.equal(pkg.manifest.catalog.channels.length, 24);
  assert.deepEqual(pkg.manifest.network.origins, ["https://a.com"]);
  assert.ok(pkg.code.startsWith('// Generic MacCMS v10 JSON adapter\nconst API_URL = "https://a.com/api.php/provide/vod";'));
});

test("adding checks the site first and skips installed ones", async () => {
  const imported = [];
  const fetchJson = async url => {
    if (url.includes("dead.com")) throw Error("Upstream HTTP 500");
    return { total: 1200, class: [{ type_id: 1, type_name: "电影", type_pid: 0 }, { type_id: 2, type_name: "短剧", type_pid: 0 }] };
  };
  const { results } = await addSources("good.com\ndead.com\nhave.com", {
    installed: [{ id: "x", origins: ["https://have.com"] }], fetchJson, adapter: "/*adapter*/",
    importPackage: async input => imported.push(JSON.parse(input)),
  });
  assert.deepEqual(results.map(r => r.status), ["added", "failed", "skipped"]);
  assert.equal(imported.length, 1);
  assert.equal(imported[0].manifest.catalog.channels[0].label, "短剧");
  assert.match(results[1].message, /server is returning errors/);
});

test("check failures get plain reasons and back off", () => {
  assert.match(explain("Local or reserved network target blocked"), /DNS/);
  assert.match(explain("Upstream HTTP 502"), /server/);
  assert.equal(retryAfter({ checkStatus: "unavailable", failCount: 1 }), 1800000);
  assert.equal(retryAfter({ checkStatus: "unavailable", failCount: 20 }), 86400000);
  assert.equal(retryAfter({ checkStatus: "checked" }), 86400000);
});
