import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { request } from "./network.mjs";
import { leafChannels, listUrl } from "./maccms-categories.mjs";
import { explain } from "./source-profiles.mjs";

// Add MacCMS sources from a plain address or a subscription list, from the web page.
// The host's web import only accepts a finished source package, so this builds the same
// package the Windows source manager builds (build_maccms_package in
// src-tauri/src/source/subscription.rs): the shared MacCMS adapter with the API address on top.
// The adapter is read from that Rust file so it always matches the installed app.

const MAX_CHANNELS = 24; // manifest.rs refuses more
const here = path.dirname(fileURLToPath(import.meta.url));

export function adapterBody(file = path.join(here, "..", "src-tauri", "src", "source", "subscription.rs")) {
  const text = fs.readFileSync(file, "utf8");
  const start = text.indexOf('const MACCMS_ADAPTER_BODY_JS: &str = r##"');
  if (start < 0) throw Error("The MacCMS adapter was not found in this copy of HGhubX.");
  const from = text.indexOf('"', text.indexOf("r##", start)) + 1;
  const end = text.indexOf('"##;', from);
  if (end < 0) throw Error("The MacCMS adapter was not found in this copy of HGhubX.");
  return text.slice(from, end);
}

// Accepts "site.com", "https://site.com", or a full API address. Returns the API address.
export function apiAddress(raw) {
  let text = String(raw || "").trim();
  if (!text) throw Error("Paste a site or API address.");
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = "https://" + text;
  let u;
  try { u = new URL(text); } catch { throw Error(`"${String(raw).slice(0, 80)}" is not a web address.`); }
  if (u.protocol === "http:") u.protocol = "https:";
  if (u.protocol !== "https:") throw Error("Only web (HTTPS) addresses can be added.");
  u.hash = "";
  // The site's own page rather than its API: use the standard MacCMS API path.
  if (!u.search && (u.pathname === "/" || u.pathname === "")) u.pathname = "/api.php/provide/vod";
  u.pathname = u.pathname.replace(/\/+$/, "") || "/";
  // ?ac=... belongs to a single request, not to the address.
  for (const key of ["ac", "pg", "t", "wd", "ids", "h"]) u.searchParams.delete(key);
  return u.toString().replace(/\?$/, "");
}

export function sourceId(api) {
  const host = new URL(api).hostname.toLowerCase();
  let slug = "maccms." + host.replace(/[^a-z0-9._-]/g, "-");
  slug = slug.replace(/[._-]+$/, "").slice(0, 80).replace(/[._-]+$/, "");
  if (slug.length < 10) slug = "maccms." + createHash("sha256").update(api).digest("hex").slice(0, 12);
  return slug;
}

// Subscription lists: LunaTV/MoonTV {api_site: {key: {name, api}}} and TVBox {sites: [{type: 1, name, api}]}.
// Anything else is treated as one address per line.
export function parseEntries(input) {
  const text = String(input || "").trim().replace(/^\uFEFF/, "");
  if (!text) throw Error("Paste a site or API address.");
  if (/^[{[]/.test(text)) {
    let data;
    try { data = JSON.parse(text); } catch { throw Error("That looks like JSON but could not be read."); }
    const out = [];
    if (data && typeof data.api_site === "object")
      for (const v of Object.values(data.api_site)) if (v?.api) out.push({ api: String(v.api), name: String(v.name || "") });
    if (Array.isArray(data?.sites))
      for (const v of data.sites) if (v && Number(v.type) === 1 && /^https?:/i.test(String(v.api || ""))) out.push({ api: String(v.api), name: String(v.name || "") });
    if (!out.length) throw Error("No MacCMS sites were found in that list.");
    return out;
  }
  return text.split(/[\r\n,]+/).map(s => s.trim()).filter(Boolean).map(line => {
    // "Name https://..." lines keep the name.
    const m = /^(.*?)\s*((?:https?:\/\/)?[^\s]+\.[^\s]+)$/i.exec(line);
    return m ? { api: m[2], name: m[1].replace(/[:：,\-–]+$/, "").trim() } : { api: line, name: "" };
  });
}

export function buildPackage({ api, name, channels, version = "1.0.0", adapter }) {
  const origin = new URL(api).origin, host = new URL(api).hostname;
  const label = String(name || "").replace(/[<>\r\n\t]/g, "").trim().slice(0, 80) || host;
  const manifest = {
    schemaVersion: 1, id: sourceId(api), name: label, version, apiVersion: "1",
    description: `MacCMS JSON · ${host}`, author: "MacCMS Subscription",
    runtime: { kind: "quickjs", entry: "inline" },
    network: { origins: [origin], mediaOrigins: [], publishOrigins: [] },
    capabilities: {
      home: true, search: true,
      catalog: { categories: true, topics: false, tags: false, rankings: false, authors: false },
      detail: { episodes: true, related: false, comments: false },
      playback: { hls: true, mp4: false, subtitles: false, qualities: false },
      posts: false, account: false, lines: false,
    },
  };
  const chosen = (channels || []).slice(0, MAX_CHANNELS).map(c => ({ id: c.id, label: c.label, kind: "video" }));
  if (chosen.length) manifest.catalog = { channels: chosen };
  const code = `// Generic MacCMS v10 JSON adapter\nconst API_URL = ${JSON.stringify(api)};\nconst API_ORIGIN = ${JSON.stringify(origin)};\n${adapter}`;
  return { schemaVersion: 1, manifest, code, updateUrls: [] };
}

const defaultFetch = async url => {
  const r = await request(url, { headers: { Accept: "application/json" }, max: 4 * 1024 * 1024, timeoutMs: 12000 });
  return JSON.parse(r.bytes.toString("utf8").replace(/^\uFEFF/, ""));
};

// Looks at the site first, so a dead or blocked site is reported before anything is installed.
export async function probe(api, fetchJson = defaultFetch) {
  const data = await fetchJson(listUrl(api));
  const classes = Array.isArray(data?.class) ? data.class : [];
  const total = Number(data?.total) || 0;
  if (!classes.length && !total) throw Error("The site answered, but it does not look like a MacCMS catalog.");
  return { channels: leafChannels(classes), total };
}

export async function addSources(input, { installed = [], importPackage, fetchJson = defaultFetch, adapter = adapterBody() } = {}) {
  const entries = parseEntries(input).slice(0, 60);
  const have = new Set(installed.map(s => s.id));
  const hosts = new Set(installed.flatMap(s => s.origins || []).map(o => { try { return new URL(o).hostname; } catch { return ""; } }));
  const results = [];
  for (const entry of entries) {
    const row = { input: entry.api, name: entry.name };
    try {
      const api = apiAddress(entry.api);
      row.api = api; row.id = sourceId(api);
      if (have.has(row.id) || hosts.has(new URL(api).hostname)) { row.status = "skipped"; row.message = "Already installed."; results.push(row); continue; }
      const site = await probe(api, fetchJson);
      row.total = site.total; row.categories = site.channels.length;
      const pkg = buildPackage({ api, name: entry.name, channels: site.channels, adapter });
      row.name = pkg.manifest.name;
      await importPackage(JSON.stringify(pkg));
      have.add(row.id); hosts.add(new URL(api).hostname);
      row.status = "added";
      row.message = `${site.total ? site.total.toLocaleString("en-US") + " titles, " : ""}${site.channels.length} categories.`;
    } catch (e) {
      row.status = "failed";
      row.message = explain(String(e?.message || e)).slice(0, 300);
    }
    results.push(row);
  }
  return { results };
}
