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
