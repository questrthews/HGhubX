import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const compiled = ts.transpileModule(fs.readFileSync(new URL("../web/playback.ts", import.meta.url), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText;
const { PlaybackSources } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`);

test("prepares only manifests, reuses the next source, expires cached links and cancels abandoned loads", async (t) => {
  for (const [name, value] of Object.entries({ document: { visibilityState: "visible" }, navigator: { connection: { saveData: false } } })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name]);
  }
  let now = 1000;
  t.mock.method(Date, "now", () => now);
  const warmed = [];
  t.mock.method(globalThis, "fetch", async (url) => { warmed.push(url); return new Response("#EXTM3U\n#EXT-X-ENDLIST"); });
  const calls = [];
  const cache = new PlaybackSources(async (id, ep) => {
    calls.push(`${id}:${ep}`);
    return { video_url: `https://fixture.example/${ep}.m3u8` };
  });
  t.after(() => cache.clear());
  cache.activate(1, 1);
  await cache.get(1, 1);
  await cache.prepare(1, 2, "standard");
  await cache.prepare(1, 2, "standard");
  assert.deepEqual(calls, ["1:1", "1:2"]);
  assert.equal(warmed.length, 1);
  assert.equal(new URL(new URL(warmed[0], "http://localhost").searchParams.get("u")).pathname, "/2.m3u8");
  cache.activate(1, 2);
  await cache.get(1, 2);
  assert.equal(calls.length, 2);
  now += 31000;
  await cache.get(1, 2);
  await cache.get(1, 2, true);
  assert.equal(calls.length, 4);
  document.visibilityState = "hidden";
  await cache.prepare(1, 3, "standard");
  document.visibilityState = "visible";
  navigator.connection.saveData = true;
  await cache.prepare(1, 3, "standard");
  assert.equal(calls.length, 4);
  const hanging = new PlaybackSources((_id, _ep, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(Error("aborted")), { once: true });
  }));
  const request = hanging.get(1, 1);
  const cancelled = assert.rejects(request, /aborted/);
  hanging.clear();
  await cancelled;
});
