import entries from "../server/catalog-glossary.json";

// Mirrors server/glossary.mjs so common catalog labels show in English instantly,
// even before (or without) the translation provider.
const table = entries as Record<string, string>;

export function glossaryTranslate(text: unknown): string | null {
  if (typeof text !== "string") return null;
  const value = text.trim();
  if (!value || value.length > 40 || !/[\u3400-\u9fff]/.test(value)) return null;
  if (Object.prototype.hasOwnProperty.call(table, value)) return table[value];
  const parts = value.split(/\s*[\/、,，|·•]\s*|\s+/).filter(Boolean);
  if (parts.length < 2) return null;
  const out = parts.map((part) => (Object.prototype.hasOwnProperty.call(table, part) ? table[part] : /[\u3400-\u9fff]/.test(part) ? null : part));
  return out.every((part) => part !== null) ? out.join(" / ") : null;
}
