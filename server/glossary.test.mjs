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

import { CategoryLabels, composeLabel } from "./category-labels.mjs";

test("composeLabel builds English names for region and genre categories", () => {
  assert.equal(composeLabel("新加坡剧"), null);
  assert.equal(composeLabel("韩国剧"), "Korean dramas");
  assert.equal(composeLabel("港台综艺"), "HK and Taiwan variety");
  assert.equal(composeLabel("悬疑片"), "Mystery");
  assert.equal(composeLabel("Action"), null);
});

test("CategoryLabels decorates every source and caches provider names on disk", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hghub-labels-"));
  let calls = 0;
  const translator = { status: () => ({ configured: true }), translate: async () => { calls++; return "Wuxia classics"; } };
  const labels = new CategoryLabels(dir, translator, { wait: 1000 });
  const items = await labels.decorate([{ id: "1", name: "动作片" }, { id: "2", name: "武侠经典" }, { id: "3", name: "Live" }]);
  assert.deepEqual(items.map((c) => c.labelEn), ["Action", "Wuxia classics", undefined]);
  assert.equal(calls, 1);
  const again = new CategoryLabels(dir, { status: () => ({ configured: false }) });
  const snap = await again.decorateSources({ sources: [{ id: "s", catalog: { channels: [{ id: "x", label: "武侠经典" }] } }] });
  assert.equal(snap.sources[0].catalog.channels[0].labelEn, "Wuxia classics");
});
