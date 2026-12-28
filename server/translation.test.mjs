import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { cleanTranslation, Translator } from "./translation.mjs";

test("cleans model wrappers and markup without losing bracketed title text", () => {
  assert.equal(cleanTranslation("<catalog>\n<Classmate>\n</catalog>"), "Classmate");
  assert.equal(cleanTranslation("&lt;catalog&gt;A &amp; B&lt;/catalog&gt;"), "A & B");
  assert.equal(cleanTranslation("<think>Reasoning</think><p>First paragraph.</p><p>Second.</p>"), "First paragraph.\n\nSecond.");
  assert.equal(cleanTranslation('<think>unfinished reasoning'), "");
  assert.equal(cleanTranslation('{"translation":"<catalog>Moonlight</catalog>"}'), "Moonlight");
  assert.equal(cleanTranslation("```json\n{\"translation\":\"The Journey\"}\n```"), "The Journey");
  assert.equal(cleanTranslation("1 < 2 and 3 > 2; I <3 music."), "1 < 2 and 3 > 2; I <3 music.");
  assert.equal(cleanTranslation('{"translation":'), "");
  assert.equal(cleanTranslation(undefined), "");
});

test("repairs existing cached translations and keeps a backup", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hghub-cache-clean-"));
  try {
    const file = path.join(dir, "translations.json");
    const original = JSON.stringify({ one: "<catalog><The Journey></catalog>", two: "Clean title", bad: "<think>unfinished" });
    fs.writeFileSync(file, original);
    const translator = new Translator(dir, {});
    assert.deepEqual(translator.cache, { one: "The Journey", two: "Clean title" });
    assert.equal(fs.readFileSync(file + ".before-cleanup.json", "utf8"), original);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), translator.cache);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("requests plain-text JSON from Ollama and caches the parsed translation", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hghub-translation-"));
  let calls = 0;
  const server = http.createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    const body = JSON.parse(data);
    assert.equal(body.think, false);
    assert.equal(body.format.required[0], "translation");
    assert.equal(body.prompt.includes("<catalog>"), false);
    calls++;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ response: JSON.stringify({ translation: "<catalog>A peaceful journey</catalog>" }) }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const translator = new Translator(dir, {
      HGHUB_TRANSLATOR: "ollama", HGHUB_TRANSLATION_URL: `http://127.0.0.1:${server.address().port}`,
    });
    assert.equal(await translator.translate("平静的旅程"), "A peaceful journey");
    assert.equal(await translator.translate("平静的旅程"), "A peaceful journey");
    assert.equal(calls, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const ollama = async (t, { models, delay = 20, status = 200 }) => {
  const state = { asked: 0, status };
  const server = http.createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/tags") return res.end(JSON.stringify({ models: models.map(name => ({ name })) }));
    for await (const chunk of req) void chunk;
    state.asked++;
    await new Promise(resolve => setTimeout(resolve, delay));
    res.statusCode = state.status;
    res.end(JSON.stringify({ response: JSON.stringify({ translation: "Hello" }) }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  state.url = `http://127.0.0.1:${server.address().port}`;
  return state;
};
const shared = (t, main, helpers) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hghub-share-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return new Translator(dir, { HGHUB_TRANSLATOR: "ollama", HGHUB_TRANSLATION_MODEL: "m:1", HGHUB_TRANSLATION_URL: main.url,
    HGHUB_TRANSLATION_HELPERS: helpers.map(helper => helper.url).join(", ") });
};
const lines = Array.from({ length: 20 }, (_, i) => `第${i}行`);

test("servers with the same model share the lines, and others are left out", async t => {
  const main = await ollama(t, { models: ["m:1"] }), same = await ollama(t, { models: ["m:1"] }), other = await ollama(t, { models: ["n:1"] });
  const translator = shared(t, main, [same, other, { url: "http://127.0.0.1:9" }]);
  await Promise.all(lines.map(line => translator.translate(line)));
  assert.equal(main.asked + same.asked, 20);
  assert.ok(main.asked > 4 && same.asked > 4);
  assert.equal(other.asked, 0);
  assert.deepEqual(translator.helpers().map(helper => helper.note), ["Helping", "Doesn't have the translation model", "Not reachable"]);
});

test("a helper that fails hands its line back", async t => {
  const main = await ollama(t, { models: ["m:1"] }), broken = await ollama(t, { models: ["m:1"], status: 500 });
  const translator = shared(t, main, [broken]);
  const results = await Promise.all(lines.map(line => translator.translate(line)));
  assert.ok(results.every(text => text === "Hello"));
  assert.equal(main.asked, 20);
  assert.equal(broken.asked, 1);
  assert.equal(translator.helpers()[0].note, "Stopped answering");
});
