import { pinyin } from "pinyin-pro";

export type SourceProfile = {
  original: string;
  englishName?: string;
  summary?: string;
  sampleText?: string;
  checkedAt?: number;
  checkStatus?: string;
};
let profiles: Record<string, SourceProfile> = {};
let fingerprint = "";
let subscribers = 0;
let timer: ReturnType<typeof setInterval> | undefined;
let pending = false;
export const sourceProfile = (source: { id: string; name: string }) =>
  profiles[source.id]?.original === source.name ? profiles[source.id] : undefined;

export function englishSourceName(source: { id: string; name: string; englishName?: string }) {
  const normalized = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
  const knownName = Object.values(profiles).find(profile => normalized(profile.original) === normalized(source.name));
  const translated = source.englishName || sourceProfile(source)?.englishName || knownName?.englishName;
  if (translated) return translated;
  if (!/[\u3400-\u9fff]/.test(source.name)) return source.name;
  const name = source.name.replace(/资源/g, " Videos ").replace(/影视/g, " Video ")
    .replace(/动漫/g, " Animation ").replace(/点播/g, " On Demand ");
  return pinyin(name, { toneType: "none" }).replace(/\s+/g, " ").trim();
}

export function watchSourceProfiles(load: () => Promise<Record<string, SourceProfile>>) {
  const refresh = async () => {
    if (pending || document.visibilityState === "hidden") return;
    pending = true;
    try {
      const next = await load();
      const serialized = JSON.stringify(next);
      if (serialized !== fingerprint) {
        fingerprint = serialized; profiles = next;
        window.dispatchEvent(new Event("hg:source-org-changed"));
      }
    } catch { /* Older hosts can still show romanized names. */ }
    finally { pending = false; }
  };
  if (++subscribers === 1) {
    void refresh(); timer = setInterval(() => void refresh(), 10000);
  }
  return () => { if (--subscribers === 0) { clearInterval(timer); timer = undefined; } };
}
