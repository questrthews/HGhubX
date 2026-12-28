import { TikLockExport } from "./tiklock-export.mjs";
import { CategoryLabels } from "./category-labels.mjs";
import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { catalog as sourceCatalog, downloadPlayback, resource, bridge, isHLS, segmentPath, streamSegment, saveMP4 } from "./catalog.mjs";
import { request } from "./network.mjs";
import { Library } from "./library.mjs";
import { Translator } from "./translation.mjs";
import { MediaFolder } from "./media-folder.mjs";
import { Subtitles } from "./subtitles.mjs";
import { Batches } from "./batches.mjs";
import { CatalogTags } from "./catalog-tags.mjs";
import { SourceProfiles } from "./source-profiles.mjs";
import { MaccmsCategories, isMaccms, listUrl } from "./maccms-categories.mjs";
import { addSources } from "./source-add.mjs";
import { EpisodeChecks, stateFileFor } from "./episode-checks.mjs";
import { Activity } from "./activity.mjs";
import { Queues } from "./queues.mjs";
import { WebSourceGroups } from "./web-source-groups.mjs";
import { seriesList, thumbnail } from "./library-view.mjs";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = path.resolve(
  process.env.HGHUB_DATA || path.join(os.homedir(), "HGhubX-Library"),
);
fs.mkdirSync(dir, { recursive: true });
const host = process.env.HGHUB_HOST || "127.0.0.1",
  port = Number(process.env.HGHUB_PORT || 17651);
const tls = process.env.HGHUB_TLS_CERT && process.env.HGHUB_TLS_KEY;
if (!Number.isInteger(port) || port < 0 || port > 65535)
  throw Error("Invalid HGHUB_PORT");
if (process.env.HGHUB_QUOTA_GB && !(Number(process.env.HGHUB_QUOTA_GB) > 0))
  throw Error("HGHUB_QUOTA_GB must be positive");
const authFile = path.join(dir, "access.json");
const requirePassword = process.env.HGHUB_REQUIRE_PASSWORD === "1";
let auth;
if (requirePassword) {
  try {
    auth = JSON.parse(fs.readFileSync(authFile, "utf8"));
  } catch {
    const password = crypto.randomBytes(18).toString("base64url");
    const salt = crypto.randomBytes(16).toString("hex");
    auth = { salt, hash: crypto.scryptSync(password, salt, 32).toString("hex") };
    fs.writeFileSync(authFile, JSON.stringify(auth), { mode: 0o600 });
    console.log(`First-run access password (save it): ${password}`);
  }
}
const sessions = new Map(),
  failures = new Map();
const mediaTokens = new Map();
let upstreamToken = "",
  upstreamUser = null;
let stateFile = path.join(dir, "state.json");
const defaults = {
  likes: [],
  favs: [],
  history: [],
  follows: [],
  searchHist: [],
  blockedTags: [],
  blockedCreators: [],
  hideWatched: false,
  convertToHevc: false,
};
let state = { ...defaults };
let scopeId = "legacy";
async function syncScope() {
  const sources = profiles.decorate(maccmsCategories.decorate(await sourceCatalog({ action: "sources" })));
  const id = sources.activeSourceId || "no-source";
  if (id !== scopeId) {
    // The first one is only the source that was already active when the server started.
    if (scopeId !== "legacy") {
      const source = sources.sources?.find(s => s.id === id);
      activity.add("sources", "info", source ? `Source changed to ${source.englishName || source.name || id}` : "No source is active");
    }
    scopeId = id;
    stateFile = stateFileFor(dir, id);
    state = { ...defaults };
    try { state = { ...defaults, ...JSON.parse(fs.readFileSync(stateFile, "utf8")) }; } catch {}
  }
  return sources;
}
try {
  state = { ...state, ...JSON.parse(fs.readFileSync(stateFile, "utf8")) };
} catch {}
const activity = new Activity(dir);
activity.add("app", "info", "HGhubX started");
const translator = new Translator(dir);
const categoryLabels = new CategoryLabels(dir, translator);
const maccmsCategories = new MaccmsCategories(dir);
// MacCMS sources also get a direct look at the site's API, so a failed check can say why.
const probeSource = async source => {
  if (!isMaccms(source)) return null;
  const api = maccmsCategories.apiFor(source);
  if (!api) return null;
  const r = await request(listUrl(api), { headers: { Accept: "application/json" }, max: 4 * 1024 * 1024, timeoutMs: 10000 });
  const data = JSON.parse(r.bytes.toString("utf8").replace(/^\uFEFF/, ""));
  return { ok: Array.isArray(data?.class) && data.class.length > 0 || Number(data?.total) > 0 };
};
const profiles = new SourceProfiles(dir, translator, id => sourceCatalog({ action: "sourceOverview", id }), probeSource);
const library = new Library(path.join(dir, "downloads"), {
  quotaGB: Number(process.env.HGHUB_QUOTA_GB || 0),
  minFreeGB: Number(process.env.HGHUB_MIN_FREE_GB || 2),
  storageDirs: () => { try { return [mediaFolder.root]; } catch { return []; } },
  ffmpeg: process.env.HGHUB_FFMPEG || "ffmpeg",
  ffprobe: process.env.HGHUB_FFPROBE || "ffprobe",
  fetchResource: resource,
  fetchToFile: saveMP4,
  automaticSubtitles: () => mediaFolder.automaticSubtitles,
  log: activity.add,
});
const mediaFolder = new MediaFolder(dir, library, process.env, translator);
const subtitles = new Subtitles(library, translator);
const tiklock = new TikLockExport(dir, library, translator);
process.once("exit", () => subtitles.kill());
const batches = new Batches(dir, library, sourceCatalog);
const queues = new Queues(dir, {
  library, subtitles, batches, activity, catalog: sourceCatalog, pump: () => void library.pump(downloadPlayback),
});
const catalogTags = new CatalogTags(dir, sourceCatalog);
const webSourceGroups = new WebSourceGroups(dir);
const episodeChecks = new EpisodeChecks(dir, {
  snapshot: async () => profiles.decorate(await sourceCatalog({ action: "sources" })),
  jobs: () => library.jobs,
  detail: (sourceId, id) => sourceCatalog({ action: "detail", id, sourceId }),
  apiFor: source => maccmsCategories.apiFor(source),
  log: activity.add,
});
setInterval(() => void episodeChecks.tick(), 60000).unref();
setInterval(() => {
  void batches.tick().catch(() => {});
  void library.pump(downloadPlayback).catch(() => {});
  void mediaFolder.tick(subtitles.busy()).catch(() => {});
  void subtitles.tick().catch(() => {});
  void tiklock.tick();
}, 2000).unref();
const mediaKey = () => {
  for (const [key, expiry] of mediaTokens)
    if (expiry < Date.now()) mediaTokens.delete(key);
  if (mediaTokens.size >= 2000)
    mediaTokens.delete(mediaTokens.keys().next().value);
  const k = crypto.randomBytes(24).toString("hex");
  mediaTokens.set(k, Date.now() + 24 * 3600000);
  return k;
};
function json(res, code, data) {
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(data));
}
async function body(req, max = 128 * 1024) {
  let n = 0,
    parts = [];
  for await (const c of req) {
    n += c.length;
    if (n > max) throw Error("Request too large");
    parts.push(c);
  }
  return JSON.parse(Buffer.concat(parts).toString() || "{}");
}
function authorized(req) {
  if (!requirePassword) return true;
  const id = /\bhghub=([a-f0-9]+)/.exec(req.headers.cookie || "")?.[1];
  return id && sessions.get(id) > Date.now();
}
function sameOrigin(req) {
  return (
    !req.headers.origin ||
    req.headers.origin === `${tls ? "https" : "http"}://${req.headers.host}`
  );
}
function number(v, def = 1, max = 100000000) {
  const n = Number(v ?? def);
  if (!Number.isSafeInteger(n) || n < 1 || n > max)
    throw Error("Invalid numeric argument");
  return n;
}
async function catalog(a) {
  const sources = await syncScope();
  if (!sources.activeSourceId) throw Error("Import and activate a source in Settings or the Windows app.");
  return sourceCatalog({ ...a, sourceId: sources.activeSourceId });
}
async function serveFile(req, res, file, type, cache = "private, no-store") {
  const st = fs.statSync(file);
  const range = req.headers.range;
  res.setHeader("Content-Type", type);
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Cache-Control", cache);
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    let start, end;
    if (!m || (!m[1] && !m[2])) {
      res.writeHead(416, { "Content-Range": `bytes */${st.size}` });
      res.end();
      return;
    }
    if (!m[1]) {
      start = Math.max(0, st.size - Number(m[2]));
      end = st.size - 1;
    } else {
      start = Number(m[1]);
      end = m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
    }
    if (!Number.isSafeInteger(start) || start > end || start >= st.size) {
      res.writeHead(416, { "Content-Range": `bytes */${st.size}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      "Content-Range": `bytes ${start}-${end}/${st.size}`,
      "Content-Length": end - start + 1,
    });
    if (req.method === "HEAD") res.end();
    else fs.createReadStream(file, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { "Content-Length": st.size });
    if (req.method === "HEAD") res.end();
    else fs.createReadStream(file).pipe(res);
  }
}
function proxyURL(raw, key, base) {
  return `/media?key=${key}&u=${encodeURIComponent(new URL(raw, base).href)}`;
}
async function handler(req, res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  const u = new URL(req.url, "http://localhost");
  try {
    if (!["GET", "HEAD", "POST", "DELETE"].includes(req.method))
      return json(res, 405, { error: "Method not allowed" });
    if (!sameOrigin(req))
      return json(res, 403, { error: "Cross-origin request blocked" });
    if (u.pathname === "/auth" && req.method === "POST") {
      if (!requirePassword) return json(res, 200, { ok: true });
      const ip = req.socket.remoteAddress;
      const now = Date.now();
      for (const [k, v] of failures)
        if (now - v.at > 600000) failures.delete(k);
      const f = failures.get(ip) || { n: 0, at: now };
      if (f.n >= 10)
        return json(res, 429, { error: "Too many attempts; wait ten minutes" });
      const a = await body(req, 4096);
      const h = crypto.scryptSync(
        String(a.password || "").slice(0, 500),
        auth.salt,
        32,
      );
      if (!crypto.timingSafeEqual(h, Buffer.from(auth.hash, "hex"))) {
        f.n++;
        failures.set(ip, f);
        return json(res, 401, { error: "Incorrect access password" });
      }
      failures.delete(ip);
      for (const [k, v] of sessions) if (v < now) sessions.delete(k);
      const key = crypto.randomBytes(32).toString("hex");
      sessions.set(key, now + 24 * 3600000);
      res.setHeader(
        "Set-Cookie",
        `hghub=${key}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400${tls ? "; Secure" : ""}`,
      );
      return json(res, 200, { ok: true });
    }
    if (
      u.pathname.startsWith("/api/") ||
      u.pathname.startsWith("/upstream/") ||
      u.pathname === "/media" ||
      u.pathname.startsWith("/offline/")
    ) {
      const token = u.searchParams.get("key");
      const mediaAuth = token && mediaTokens.get(token) > Date.now();
      if (!authorized(req) && !(["/media", "/upstream/hls", "/upstream/seg", "/upstream/img"].includes(u.pathname) && mediaAuth))
        return json(res, 401, {
          error: "Sign in with the access password shown on the Windows server",
        });
      if (u.pathname === "/api/status" && req.method === "GET")
        return json(res, 200, {
          translation: { ...translator.status(), helpers: translator.helpers() },
          requirePassword,
          storage: mediaFolder.settings(),
          quotaGB: library.quota === Infinity ? null : library.quota / 1024 ** 3,
          minFreeGB: library.minFree / 1024 ** 3,
          drives: library.drives().map(d => ({ root: d.root, freeGB: d.free / 1024 ** 3, totalGB: d.total / 1024 ** 3 })),
          used: library.used(),
          user: upstreamUser,
          sources: await categoryLabels.decorateSources(await syncScope().catch(e => ({ sources: [], activeSourceId: null, unavailable: e.message }))),
        });
      if (u.pathname === "/api/tiklock") {
        if (req.method === "GET") return json(res, 200, tiklock.status());
        if (req.method === "POST") {
          const a = await body(req);
          if (a.action === "export") { await tiklock.run(); return json(res, 200, tiklock.status()); }
          return json(res, 200, tiklock.configure(a));
        }
        return json(res, 405, { error: "Method not allowed" });
      }
      if(u.pathname === "/api/storage") {
        if(req.method === "GET")return json(res,200,mediaFolder.settings());
        if(req.method === "POST") {
          const a = await body(req);
          if (a.directory !== undefined && mediaFolder.active) throw Error("Wait for the current file to finish moving before changing the media folder.");
          const before = mediaFolder.settings();
          const settings = mediaFolder.configure(a.directory, a.automaticSubtitles);
          if (settings.directory !== before.directory) activity.add("files", "info", `Media folder changed to ${settings.directory}`);
          if (settings.automaticSubtitles !== before.automaticSubtitles)
            activity.add("subtitles", "info", `Automatic subtitles turned ${settings.automaticSubtitles ? "on" : "off"}`);
          subtitles.syncAutomatic();
          return json(res, 200, settings);
        }
        return json(res,405,{error:"Method not allowed"});
      }
      if (u.pathname === "/api/source-groups") {
        if (req.method === "GET") return json(res, 200, webSourceGroups.read());
        if (req.method === "POST") {
          const a = await body(req);
          const sources = ["assign", "assignMany"].includes(a.action) ? (await sourceCatalog({ action: "sources" })).sources : [];
          return json(res, 200, webSourceGroups.update(a, sources));
        }
        return json(res, 405, { error: "Method not allowed" });
      }
      if (u.pathname === "/api/episode-checks") {
        if (req.method === "POST") {
          const a = await body(req);
          if (a.action === "check") void episodeChecks.run();
          else if (a.action === "seen") episodeChecks.seen(a);
          else throw Error("Unsupported episode check action");
        } else if (req.method !== "GET") return json(res, 405, { error: "Method not allowed" });
        // With the Windows app closed, the last known list is still worth showing.
        if (!episodeChecks.running) await episodeChecks.collect().catch(() => {});
        return json(res, 200, episodeChecks.status());
      }
      if (u.pathname === "/api/source-profiles" && req.method === "POST") {
        const a = await body(req);
        if (a.action === "recheck") return json(res, 200, profiles.recheck(await sourceCatalog({ action: "sources" }), a.id));
        return json(res, 200, profiles.customize(a.id, { name: a.name, description: a.description }));
      }
      if (u.pathname === "/api/sources") {
        if (req.method === "GET") {
          const snapshot = maccmsCategories.decorate(await sourceCatalog({ action: "sources" }));
          profiles.inspectMissing(snapshot);
          return json(res, 200, await categoryLabels.decorateSources(profiles.decorate(snapshot)));
        }
        if (req.method === "POST") {
          const a = await body(req, 8 * 1024 * 1024);
          if (!["sourceImport", "sourceActivate", "sourceAdd"].includes(a.action)) throw Error("Unsupported source action");
          if (a.action === "sourceAdd") {
            // Adding a new source does not change the active one, so downloads can keep running.
            const installed = (await sourceCatalog({ action: "sources" })).sources || [];
            const result = await addSources(a.input, { installed, importPackage: input => sourceCatalog({ action: "sourceImport", input }) });
            const added = result.results.filter(r => r.status === "added").length;
            if (added) activity.add("sources", "done", `${added} source${added === 1 ? "" : "s"} added`);
            if (added) profiles.inspectMissing(await sourceCatalog({ action: "sources" }));
            return json(res, 200, result);
          }
          // Downloads name their own source, so they keep running. An older Windows app can't do that.
          if ((library.active || library.jobs.some(j=>j.status === "queued") || batches.items.some(b=>b.status === "queued"))
            && !(await sourceCatalog({ action: "sources" })).backgroundDownloads)
            throw Error("Finish or cancel queued downloads and stop the batch before changing sources");
          return json(res, 200, await sourceCatalog(a));
        }
        return json(res, 405, { error: "Method not allowed" });
      }
      // The download list is local and covers every source, so polling it does not need the native bridge.
      if (u.pathname === "/api/state" || u.pathname === "/api/catalog" || (u.pathname === "/api/downloads" && req.method !== "GET")) {
        let sources;
        try { sources = await syncScope(); } catch (e) {
          if (u.pathname !== "/api/state") throw e;
        }
        const expected = req.headers["x-hghub-source"];
        if (expected && sources && expected !== (sources.activeSourceId || "no-source"))
          return json(res, 409, { error: "The active source changed in the Windows app. Reload this page." });
      }
      if (u.pathname === "/api/catalog-tags" && ["GET", "POST"].includes(req.method)) {
        const sourceId = req.headers["x-hghub-source"];
        if (typeof sourceId !== "string" || !sourceId || sourceId === "no-source")
          throw Error("Activate a source to browse its tags.");
        if (req.method === "GET") return json(res, 200, catalogTags.status(sourceId));
        const input = await body(req);
        const sources = await syncScope();
        if (sources.activeSourceId !== sourceId) throw Error("The active source changed. Reload this page.");
        return json(res, 200, catalogTags.start(sourceId, input.refresh === true));
      }
      if (u.pathname === "/api/catalog" && req.method === "POST") {
        const input = await body(req);
        if (input.action === "indexedTag") {
          if (typeof input.tag !== "string" || !input.tag.trim()) throw Error("Choose a tag.");
          return json(res, 200, catalogTags.find(scopeId, input.tag.trim(), number(input.page), number(input.size, 20, 100)));
        }
        const result = await catalog(input);
        if (input.action === "categories" && Array.isArray(result?.items)) result.items = await categoryLabels.decorate(result.items);
        return json(res, 200, result);
      }
      if (u.pathname === "/api/translate" && req.method === "POST") {
        const a = await body(req);
        return json(res, 200, {
          text: await translator.translate(
            a.text,
            a.language === "Chinese" ? "Chinese" : "English",
          ),
        });
      }
      if (u.pathname === "/api/state") {
        if (req.method === "POST") {
          const requestScope = scopeId;
          const a = await body(req);
          if (requestScope !== scopeId) throw Error("The active source changed. Reload this page.");
          // Patch individual preferences, merge watch progress by video and timestamp.
          for (const key of [
            "likes",
            "favs",
            "follows",
            "searchHist",
            "blockedTags",
            "blockedCreators",
          ])
            if (Array.isArray(a[key]))
              state[key] = a[key]
                .filter((x) => typeof x === "string" || typeof x === "number")
                .slice(0, 1000);
          if (typeof a.hideWatched === "boolean")
            state.hideWatched = a.hideWatched;
          if (typeof a.convertToHevc === "boolean")
            state.convertToHevc = a.convertToHevc;
          if (Array.isArray(a.history)) {
            const map = new Map(state.history.map((h) => [h.id, h]));
            for (const h of a.history)
              if (
                Number.isSafeInteger(h.id) &&
                h.id > 0 &&
                Number.isFinite(h.t) &&
                h.t >= 0 &&
                Number.isSafeInteger(h.ep) &&
                h.ep > 0
              ) {
                const old = map.get(h.id);
                if (!old || Number(h.at) > old.at)
                  map.set(h.id, {
                    id: h.id,
                    ep: h.ep,
                    t: h.t,
                    dur: Number(h.dur) || 0,
                    at: Math.min(Number(h.at) || 0, Date.now()),
                  });
              }
            state.history = [...map.values()]
              .sort((a, b) => b.at - a.at)
              .slice(0, 1000);
          }
          fs.writeFileSync(stateFile + ".tmp", JSON.stringify(state));
          fs.renameSync(stateFile + ".tmp", stateFile);
        } else if (req.method !== "GET")
          return json(res, 405, { error: "Method not allowed" });
        return json(res, 200, state);
      }
      if (u.pathname === "/api/queue") {
        if (req.method === "GET") return json(res, 200, queues.status());
        if (req.method === "POST") return json(res, 200, await queues.apply(await body(req)));
        return json(res, 405, { error: "Method not allowed" });
      }
      if (u.pathname === "/api/activity") {
        if (req.method === "DELETE") { activity.clear(); return json(res, 200, { ok: true }); }
        if (req.method !== "GET") return json(res, 405, { error: "Method not allowed" });
        const q = u.searchParams;
        return json(res, 200, activity.list({
          area: q.get("area") || "", errors: q.get("errors") === "1",
          before: q.get("before") ? number(q.get("before"), 1, Number.MAX_SAFE_INTEGER) : Infinity,
          limit: number(q.get("limit"), 200, 6000),
        }));
      }
      if (u.pathname === "/api/download-batches") {
        if (req.method === "GET") return json(res,200,batches.items);
        if (req.method === "POST") {
          const a=await body(req);
          if (a.stop) {batches.stop(a.stop);return json(res,200,{ok:true});}
          const sources=await syncScope();
          if (!sources.activeSourceId || req.headers["x-hghub-source"] !== sources.activeSourceId) throw Error("The active source changed. Reload before starting a batch.");
          return json(res,200,batches.add(a.saved ? [...state.favs] : [a.id],sources.activeSourceId,state.convertToHevc));
        }
        return json(res,405,{error:"Method not allowed"});
      }
      if (u.pathname === "/api/subtitle-series" && req.method === "POST") {
        const { id, resetContext } = await body(req);
        const sourceId = req.headers["x-hghub-source"];
        if (!Number.isSafeInteger(id) || id < 1 || typeof sourceId !== "string" || !sourceId)
          throw Error("Choose a show before rebuilding its subtitles.");
        return json(res, 200, subtitles.requestSeries(id, sourceId, resetContext === true));
      }
      if (u.pathname === "/api/subtitle-queue" && req.method === "DELETE") {
        await subtitles.removeQueued(u.searchParams.get("only") === "failed");
        return json(res, 200, library.jobs);
      }
      const subtitleRequest = /^\/api\/subtitle-requests\/([a-f0-9-]+)$/.exec(u.pathname);
      if(subtitleRequest && req.method === "POST") {
        const job=library.jobs.find(j=>j.key===subtitleRequest[1]);
        if(!job)throw Error("Download not found");
        subtitles.request(job);
        return json(res,200,{ok:true});
      }
      const subtitle = /^\/api\/subtitles\/([a-f0-9-]+)$/.exec(u.pathname);
      if (subtitle) {
        const job=library.jobs.find(j=>j.key===subtitle[1]);
        if(!job)throw Error("Download not found");
        if(req.method==="POST") {
          if (job.status !== "complete") throw Error("Finish downloading this episode before generating subtitles.");
          const a=await body(req);return json(res,200,subtitles.request(job,a.regenerate === true));
        }
        if(req.method==="DELETE") {
          if(job.subtitles?.status==="complete")throw Error("These subtitles are finished and no longer in the queue.");
          await subtitles.remove([job]);
          return json(res,200,job);
        }
        if(req.method==="GET" && job.subtitles?.status==="complete")return serveFile(req,res,path.join(library.dir,job.key,"english.vtt"),"text/vtt; charset=utf-8");
        return json(res,404,{error:"Subtitles are not ready"});
      }
      if (u.pathname === "/api/downloads") {
        if (req.method === "POST") {
          const a = await body(req);
          const sources = await sourceCatalog({ action: "sources" });
          const sourceId = a.sourceId || sources.activeSourceId;
          if (!sourceId) throw Error("Activate a source before downloading");
          if (sourceId !== sources.activeSourceId) {
            if (!sources.backgroundDownloads) throw Error("Activate this download’s original source before retrying it.");
            if (!sources.sources?.some(s => s.id === sourceId)) throw Error("This download’s source is no longer installed. Add it again to retry.");
          }
          const known = new Set(library.jobs);
          const j = library.add({ ...a, sourceId, convertToHevc: state.convertToHevc });
          if (!known.has(j)) activity.add("downloads", "info", "Added to the download queue", { job: j });
          void library.pump(downloadPlayback);
          return json(res, 200, j);
        }
        if (req.method === "GET") return json(res, 200, library.jobs);
      }
      if (u.pathname === "/api/library" && req.method === "GET")
        return json(res, 200, { series: seriesList(library.jobs) });
      const thumb = /^\/api\/thumbs\/([a-f0-9-]+)\.jpg$/.exec(u.pathname);
      if (thumb && ["GET", "HEAD"].includes(req.method)) {
        const j = library.jobs.find((x) => x.key === thumb[1] && x.status === "complete");
        if (!j) return json(res, 404, { error: "Download not found" });
        const file = await thumbnail(library, j);
        return serveFile(req, res, file, "image/jpeg", "private, max-age=86400");
      }
      const job = /^\/api\/downloads\/([a-f0-9-]+)(\/(?:cancel|progress))?$/.exec(
        u.pathname,
      );
      if (job) {
        if (job[2] === "/progress" && req.method === "POST") {
          const a = await body(req);
          const j = library.jobs.find(j => j.key === job[1]);
          if (!j || j.status !== "complete") throw Error("Download not found");
          if (!Number.isFinite(a.position) || a.position < 0 || !Number.isFinite(a.duration) || a.duration < 0) throw Error("Invalid playback position");
          j.position = a.position; j.duration = a.duration; j.watchedAt = Date.now(); library.save();
        } else if (job[2] === "/cancel" && req.method === "POST") library.cancel(job[1]);
        else if (!job[2] && req.method === "DELETE") {
          if (mediaFolder.active !== job[1]) await subtitles.release(job[1]);
          if (mediaFolder.active === job[1]) throw Error("This file is being moved to the media folder. Try again in a moment.");
          library.remove(job[1]);
        }
        else return json(res, 405, { error: "Method not allowed" });
        return json(res, 200, { ok: true });
      }
      const offline = /^\/offline\/([a-f0-9-]+)$/.exec(u.pathname);
      if (offline && ["GET", "HEAD"].includes(req.method)) {
        if (
          !library.jobs.some(
            (j) => j.key === offline[1] && j.status === "complete",
          )
        )
          throw Error("Download not found");
        return serveFile(
          req,
          res,
          library.videoFile(library.jobs.find(j=>j.key===offline[1])),
          "video/mp4",
        );
      }
      if (u.pathname === "/api/media-key" && req.method === "POST")
        return json(res, 200, { key: mediaKey() });
      if ((u.pathname === "/media" || u.pathname.startsWith("/upstream/")) && ["GET", "HEAD"].includes(req.method)) {
        const options = { range: req.headers.range, method: req.method };
        const raw = u.searchParams.get("u");
        if (u.pathname === "/upstream/seg" || (u.pathname === "/media" && u.searchParams.get("image") !== "1" && raw && !isHLS(raw))) {
          const controller = new AbortController();
          res.on("close", () => controller.abort());
          const upstream = await streamSegment(u.pathname === "/upstream/seg" ? "/seg" + u.search : segmentPath(raw), { ...options, signal: controller.signal });
          const headers = { "Cache-Control": "private, no-store" };
          for (const key of ["content-type", "content-length", "content-range", "accept-ranges"]) if (upstream.headers[key]) headers[key] = upstream.headers[key];
          res.writeHead(upstream.statusCode, headers);
          await pipeline(upstream, res, { signal: controller.signal });
          return;
        }

        const r = u.pathname.startsWith("/upstream/")
          ? await bridge(u.pathname.slice("/upstream".length) + u.search, options)
          : u.searchParams.get("image") === "1"
            ? await bridge(`/img?u=${encodeURIComponent(u.searchParams.get("u"))}`, options)
            : await resource(u.searchParams.get("u"), options);
        res.writeHead(r.status, {
          "Content-Type": r.type, "Content-Length": req.method === "HEAD" ? (r.headers["content-length"] || 0) : r.bytes.length,
          "Cache-Control": "private, no-store",
          ...(r.headers["content-range"] ? { "Content-Range": r.headers["content-range"] } : {}),
          ...(r.headers["accept-ranges"] ? { "Accept-Ranges": r.headers["accept-ranges"] } : {}),
        });
        res.end(req.method === "HEAD" ? undefined : r.bytes);
        return;
      }
      return json(res, 404, { error: "Not found" });
    }
    if (req.method !== "GET" && req.method !== "HEAD")
      return json(res, 405, { error: "Method not allowed" });
    const file = path.resolve(
      root,
      "dist-web",
      "." + decodeURIComponent(u.pathname === "/" ? "/index.html" : u.pathname),
    );
    if (
      !file.startsWith(path.join(root, "dist-web") + path.sep) ||
      !fs.existsSync(file) ||
      !fs.statSync(file).isFile()
    )
      return json(res, 404, {
        error: "Build the web interface with npm run web:build",
      });
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; worker-src 'self' blob:; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
    );
    const mime = {
      ".html": "text/html; charset=utf-8",
      ".js": "text/javascript",
      ".css": "text/css",
      ".svg": "image/svg+xml",
      ".png": "image/png",
    };
    return serveFile(
      req,
      res,
      file,
      mime[path.extname(file)] || "application/octet-stream",
    );
  } catch (e) {
    if (!res.headersSent)
      json(res, ["ECONNRESET", "EPIPE", "ETIMEDOUT", "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"].includes(e.code) ? 502 : 400, { error: e.message || "Request failed" });
    else res.destroy();
  }
}
const server = tls
  ? https.createServer(
      {
        cert: fs.readFileSync(process.env.HGHUB_TLS_CERT),
        key: fs.readFileSync(process.env.HGHUB_TLS_KEY),
      },
      handler,
    )
  : http.createServer(handler);
server.requestTimeout = 120000;
server.headersTimeout = 10000;
server.maxHeadersCount = 50;
server.listen(port, host, () =>
  console.log(
    `HGhubX English: ${tls ? "https" : "http"}://${host}:${server.address().port}\nData: ${dir}\nFor iPad: set HGHUB_HOST=0.0.0.0 and open this PC's LAN IP. Prefer HTTPS on shared networks.`,
  ),
);
