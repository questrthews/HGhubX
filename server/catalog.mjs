import http from "node:http";
import fs from "node:fs";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
// Fixed loopback host: source code only executes in the native QuickJS sandbox.
const token = process.env.HGHUB_BRIDGE_TOKEN;
const messages = JSON.parse(fs.readFileSync(new URL("../i18n/packs/en.json", import.meta.url), "utf8")).messages;
const hls = new Set();
export function bridge(path, { method = "GET", body, range, signal, max = 64 * 1024 * 1024, onChunk } = {}) {
  if (!token || !/^[a-f0-9]{48,}$/i.test(token)) throw Error("Start the Windows app with Start-HGhubX.cmd to connect its source plugins.");
  if (!/^\/(?:catalog|img|hls|seg)(?:\?|$)/.test(path)) throw Error("Unsupported media route");
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: 17652, path, method, signal, headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }),
      ...(range ? { Range: range } : {}),
    } }, res => {
      const parts = []; let size = 0;
      res.on("data", chunk => {
        size += chunk.length;
        if (size > max) req.destroy(Error("Media response exceeds the supported size"));
        else { parts.push(chunk); onChunk?.(chunk); }
      });
      res.on("error", reject);
      res.on("end", () => {
        const bytes = Buffer.concat(parts);
        if (res.statusCode >= 400 && !range) {
          let error;
          try { error = JSON.parse(bytes.toString()).error; } catch {}
          return reject(Error(friendly(error, res.statusCode)));
        }
        resolve({ bytes, type: res.headers["content-type"] || "application/octet-stream", status: res.statusCode, headers: res.headers, url: `http://library.invalid/upstream${path}` });
      });
    });
    const timer = setTimeout(() => req.destroy(Error("The Windows source host did not respond. Check its window for site verification.")), 115000);
    req.on("close", () => clearTimeout(timer));
    req.on("error", e => reject(Error(e.code === "ECONNREFUSED" ? "The Windows app is not running. Start it with Start-HGhubX.cmd." : e.message)));
    req.end(body);
  });
}
function friendly(error, status) {
  if (typeof error === "string" && error.startsWith("@@i18n:")) {
    try {
      const [key, ...args] = JSON.parse(error.slice(7));
      if (messages[key]) return messages[key].replace(/\{(\d+)\}/g, (_, n) => String(args[Number(n)] ?? ""));
    } catch {}
  }
  if (messages[error]) return messages[error];
  if (/SRC_UNSUPPORTED/.test(error || "")) return "This source does not support this feature.";
  if (/accountOrLineChanged/.test(error || "")) return "The active source changed. Reload this page.";
  if (/SRC_SITE_VERIFY|SRC_COOKIE_REQUIRED|Verification/.test(error || "")) return "This site needs verification. Complete it in the Windows app, then retry.";
  if (/noSource|NoSource|notImported/i.test(error || "")) return "Import and activate a source in Settings or the Windows app.";
  return error && !/@@i18n|^error\./.test(error) ? error : `The source request failed (HTTP ${status}). Check the Windows app for details.`;
}
export async function catalog(input) {
  const r = await bridge("/catalog", { method: "POST", body: JSON.stringify(input), max: 8 * 1024 * 1024 });
  const value = JSON.parse(r.bytes.toString());
  if (input.action === "play") {
    for (const url of [value.video_url, value.video_url_hevc, ...(value.qualities || []).map(q => q.url)]) if (url && value.type !== "mp4" && !/\.mp4(?:[?#]|$)/i.test(url)) hls.add(url);
    while (hls.size > 2000) hls.delete(hls.values().next().value);
  }
  return value;
}
// `background` reads a download's own source, whether or not it is the active one.
export async function downloadPlayback(id, ep, sourceId) {
  const input = { action: "play", id, ep, sourceId, background: true };
  try { return await catalog(input); }
  // Changing sources closes the browser session some sites are read through. One more try starts a new one.
  catch { await new Promise(resolve => setTimeout(resolve, 1000)); return catalog(input); }
}
// Names the source a download belongs to, so its requests don't follow the active source.
const forDownload = (path, sourceId) => sourceId ? `${path}&dl=${encodeURIComponent(sourceId)}` : path;
export async function resource(url, { sourceId, ...options } = {}) {
  let path;
  if (url.startsWith("/upstream/")) path = url.slice("/upstream".length);
  else {
    const u = new URL(url);
    if (u.origin === "http://library.invalid" && u.pathname.startsWith("/upstream/")) path = u.pathname.slice("/upstream".length) + u.search;
    else path = `/${hls.has(url) || /\.m3u8(?:[?#]|$)/i.test(url) ? "hls" : "seg"}?u=${encodeURIComponent(url)}`;
  }
  return bridge(forDownload(path, sourceId), options);
}
export function segmentPath(url) {
  if (url.startsWith("/upstream/seg?")) return url.slice("/upstream".length);
  const u = new URL(url);
  if (u.origin === "http://library.invalid" && u.pathname === "/upstream/seg") return "/seg" + u.search;
  return `/seg?u=${encodeURIComponent(url)}`;
}
export function streamSegment(path, { range, signal, method = "GET" } = {}) {
  if (!token || !path.startsWith("/seg?")) throw Error("Unsupported media route");
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: 17652, path, method, signal, headers: {
      Authorization: `Bearer ${token}`, ...(range ? { Range: range } : {}),
    } }, resolve);
    req.setTimeout(60000, () => req.destroy(Error("Media transfer timed out")));
    req.on("error", reject);
    req.end();
  });
}
export async function saveMP4(url, file, { signal, onChunk, sourceId } = {}) {
  const response = await streamSegment(forDownload(segmentPath(url), sourceId), { signal });
  if (response.statusCode !== 200) { response.destroy(); throw Error("The source could not provide a complete video file"); }
  const monitor = new Transform({ transform(chunk, encoding, callback) {
    try { onChunk?.(chunk); callback(null, chunk); } catch (e) { callback(e); }
  } });
  await pipeline(response, monitor, fs.createWriteStream(file, { flags: "wx" }), { signal });
}
export const isHLS = url => hls.has(url) || /\.m3u8(?:[?#]|$)/i.test(url);
