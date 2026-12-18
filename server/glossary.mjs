import fs from "node:fs";

// Built-in English names for common catalog labels (categories, genres, tags).
// Used before the translation provider so short labels are English even when no
// provider is configured. Keep in sync with web/glossary.ts, which reads the same JSON.
const table = JSON.parse(fs.readFileSync(new URL("./catalog-glossary.json", import.meta.url), "utf8"));

export function glossaryTranslate(text, entries = table) {
  if (typeof text !== "string") return null;
  const value = text.trim();
  if (!value || value.length > 40 || !/[\u3400-\u9fff]/.test(value)) return null;
  if (Object.prototype.hasOwnProperty.call(entries, value)) return entries[value];
  // Compound labels such as "都市/甜宠" or "古装 · 复仇": translate every part or nothing.
  const parts = value.split(/\s*[\/、,，|·•]\s*|\s+/).filter(Boolean);
  if (parts.length < 2) return null;
  const out = parts.map((part) => (Object.prototype.hasOwnProperty.call(entries, part) ? entries[part] : /[\u3400-\u9fff]/.test(part) ? null : part));
  return out.every((part) => part !== null) ? out.join(" / ") : null;
}
