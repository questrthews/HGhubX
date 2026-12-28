import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, what) {
  for (let i = 0; i < 150; i++) { const value = await check(); if (value) return value; await sleep(100); }
  throw Error(`Timed out: ${what}`);
}

// A stand-in for the Windows app: like the real one, it refuses anything that isn't from the
// active source unless the request says it's for a download.
async function setup(t, backgroundDownloads) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hghub-switch-"));
  const made = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=160x120:r=10", "-t", "2",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "10", "-f", "hls", "-hls_time", "1", "-hls_list_size", "0", path.join(dir, "index.m3u8")]);
  assert.equal(made.status, 0, made.stderr?.toString());
  const host = { active: "source-a", log: [], hold: null, failPlay: 0 };
  const bridge = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const reply = (code, value) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(value)); };
    if (url.pathname === "/catalog") {
      let raw = ""; for await (const chunk of req) raw += chunk;
      const input = JSON.parse(raw);
      const state = () => ({ activeSourceId: host.active, sources: ["source-a", "source-b"].map(id => ({ id, name: id, active: id === host.active })),
        ...(backgroundDownloads && { backgroundDownloads: true }) });
      if (input.action === "sources") return reply(200, state());
      if (input.action === "sourceActivate") { host.active = input.id; return reply(200, state()); }
      if (input.action === "sourceOverview") return reply(200, { ok: true, titles: ["x"], categories: [] });
      if (input.sourceId !== host.active && !(backgroundDownloads && input.background)) return reply(502, { error: "error.accountOrLineChanged" });
      if (input.action === "play") {
        host.log.push({ play: input.sourceId, ep: input.ep });
        if (host.failPlay-- > 0) return reply(502, { error: "SRC_CANCELLED" });
        return reply(200, { video_url: `https://${input.sourceId}.example/index.m3u8` });
      }
      if (input.action === "detail") return reply(200, { title: "Show", episodes: [{ ep_num: 1 }, { ep_num: 2 }] });
      return reply(502, { error: "unsupported" });
    }
    const target = new URL(url.searchParams.get("u"));
    host.log.push({ media: path.basename(target.pathname), from: target.hostname, dl: url.searchParams.get("dl") });
    if (target.pathname.endsWith(".ts") && host.hold) await host.hold;
    res.writeHead(200, { "Content-Type": "application/octet-stream" });
    const bytes = fs.readFileSync(path.join(dir, path.basename(target.pathname)));
    // The real app rewrites playlist lines to its own media route.
    res.end(target.pathname.endsWith(".m3u8")
      ? bytes.toString().replace(/^[^#\s].*$/gm, line => `/upstream/seg?u=${encodeURIComponent(new URL(line, target).href)}`) : bytes);
  });
  await new Promise((resolve, reject) => { bridge.once("error", reject); bridge.listen(17652, "127.0.0.1", resolve); });
  const child = spawn(process.execPath, ["server/index.mjs"], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env,
    HGHUB_DATA: path.join(dir, "data"), HGHUB_PORT: "0", HGHUB_HOST: "127.0.0.1", HGHUB_MIN_FREE_GB: "0.001", HGHUB_BRIDGE_TOKEN: "a".repeat(64) } });
  let log = "";
  child.stdout.on("data", b => (log += b)); child.stderr.on("data", b => (log += b));
  t.after(async () => {
    const exited = new Promise(resolve => child.once("exit", resolve));
    child.kill(); await exited;
    bridge.closeAllConnections(); await new Promise(resolve => bridge.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const base = await until(() => /http:\/\/127\.0\.0\.1:\d+/.exec(log)?.[0], `server start\n${log}`);
  const api = async (url, body) => {
    const r = await fetch(base + url, body ? { method: "POST", headers: { "Content-Type": "application/json", "X-HGhub-Source": host.active }, body: JSON.stringify(body) } : {});
    const value = await r.json();
    if (!r.ok) throw Error(value.error);
    return value;
  };
  return { host, api };
}
const skip = spawnSync("ffmpeg", ["-version"]).status !== 0 && "FFmpeg is required";

test("downloads, retries and batches finish from their own source after the user picks another", { skip }, async (t) => {
  const { host, api } = await setup(t, true);
  let release; host.hold = new Promise(resolve => (release = resolve));
  const running = await api("/api/downloads", { id: 7, ep: 1, title: "Running" });
  const queued = await api("/api/downloads", { id: 7, ep: 2, title: "Queued" });
  const batch = await api("/api/download-batches", { id: 9 });
  await until(() => host.log.some(x => x.media?.endsWith(".ts")), "first segment");
  await api("/api/sources", { action: "sourceActivate", id: "source-b" });
  assert.equal(host.active, "source-b");
  host.failPlay = 1; // the switch can interrupt the next lookup once
  release(); host.hold = null;
  const mine = await api("/api/downloads", { id: 7, ep: 1, title: "Same number, other source" });
  assert.notEqual(mine.key, running.key);
  const jobs = await until(async () => {
    const list = await api("/api/downloads");
    return list.length === 5 && list.every(j => ["complete", "failed"].includes(j.status)) && list;
  }, "all downloads");
  assert.deepEqual(jobs.filter(j => j.status !== "complete"), []);
  for (const key of [running.key, queued.key]) assert.equal(jobs.find(j => j.key === key).sourceId, "source-a");
  assert.equal(jobs.find(j => j.key === mine.key).sourceId, "source-b");
  assert.equal(jobs.filter(j => j.id === 9 && j.sourceId === "source-a").length, 2);
  assert.equal((await api("/api/download-batches")).find(b => b.key === batch.key).status, "complete");
  // Every media request names the source its download belongs to.
  for (const x of host.log.filter(x => x.media)) assert.equal(`${x.dl}.example`, x.from);
  const again = await api("/api/downloads", { id: 7, ep: 1, sourceId: "source-a", redownload: true });
  assert.equal(again.sourceId, "source-a");
  await assert.rejects(api("/api/downloads", { id: 7, ep: 1, sourceId: "removed" }), /no longer installed/);
});

test("an older Windows app still asks for downloads to finish first", { skip }, async (t) => {
  const { host, api } = await setup(t, false);
  let release; host.hold = new Promise(resolve => (release = resolve));
  await api("/api/downloads", { id: 7, ep: 1, title: "Running" });
  await assert.rejects(api("/api/sources", { action: "sourceActivate", id: "source-b" }), /before changing sources/);
  release(); host.hold = null;
  await until(async () => (await api("/api/downloads")).every(j => j.status === "complete"), "download");
  await api("/api/sources", { action: "sourceActivate", id: "source-b" });
  await assert.rejects(api("/api/downloads", { id: 7, ep: 1, sourceId: "source-a" }), /original source/);
});
