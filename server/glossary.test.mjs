import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { glossaryTranslate } from "./glossary.mjs";
import { Translator } from "./translation.mjs";

test("common catalog labels translate without a provider", async () => {
  assert.equal(glossaryTranslate("甜宠"), "Sweet romance");
  assert.equal(glossaryTranslate(" 都市 "), "Urban");
  assert.equal(glossaryTranslate("都市/甜宠"), "Urban / Sweet romance");
  assert.equal(glossaryTranslate("古装 · 复仇"), "Period drama / Revenge");
  assert.equal(glossaryTranslate("都市 未知词"), null);
  assert.equal(glossaryTranslate("霸道总裁爱上我的漫长故事"), null);
  assert.equal(glossaryTranslate("Stream test fixture"), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hghub-glossary-"));
  try {
    const t = new Translator(dir, {});
    assert.equal(await t.translate("悬疑"), "Mystery");
    await assert.rejects(t.translate("一个完整的标题"));
    // Chinese search terms must still go to the provider, not the glossary.
    await assert.rejects(t.translate("Romance", "Chinese"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
