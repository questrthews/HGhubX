// Moves the HGhubX English data folder (library state, download staging, thumbnails,
// subtitle work, translation cache) to another drive, then points start-web.cmd at it.
// Run with HGhubX stopped:  move-data-folder.cmd E:\HgHubX-Data
// The old folder is left in place; delete it yourself once HGhubX works from the new one.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const settingsFile = path.join(root, "runtime.local", "settings.cmd");
const source = path.resolve(process.env.HGHUB_DATA || path.join(os.homedir(), "HGhubX-Library"));
const targetArg = process.argv[2];
const fail = (message) => { console.error(message); process.exit(1); };

if (!targetArg || !path.isAbsolute(targetArg)) fail("Give the full path of the new data folder, for example: move-data-folder.cmd E:\\HgHubX-Data");
const target = path.resolve(targetArg);
const inside = (a, b) => a.toLowerCase() === b.toLowerCase() || a.toLowerCase().startsWith(b.toLowerCase() + path.sep);
if (inside(target, source) || inside(source, target)) fail("The new folder can't be inside the current one, or the other way round.");
if (!fs.existsSync(source)) fail(`The current data folder ${source} doesn't exist; there is nothing to move.`);
if (fs.existsSync(target) && fs.readdirSync(target).length) fail(`${target} already has files in it. Choose an empty or new folder.`);
try {
  const port = process.env.HGHUB_PORT || 17651;
  await fetch(`http://127.0.0.1:${port}/api/status`, { signal: AbortSignal.timeout(1500) });
  fail("HGhubX is still running. Close the start-web window first, then run this again.");
} catch {}

function walk(dir, base = dir, out = new Map()) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, base, out);
    else if (entry.isFile()) out.set(path.relative(base, full), fs.statSync(full).size);
  }
  return out;
}

const before = walk(source);
const total = [...before.values()].reduce((a, b) => a + b, 0);
console.log(`Copying ${before.size} files (${(total / 1024 ** 3).toFixed(2)} GB) from ${source} to ${target}...`);
fs.mkdirSync(target, { recursive: true });
fs.cpSync(source, target, { recursive: true, preserveTimestamps: true, errorOnExist: true, force: false });
const after = walk(target);
const bad = [...before].filter(([file, size]) => after.get(file) !== size);
if (bad.length) fail(`The copy doesn't match for ${bad.length} files (first: ${bad[0][0]}). Nothing was switched; the old folder is still in use.`);

let text = fs.existsSync(settingsFile) ? fs.readFileSync(settingsFile, "utf8") : "@echo off\r\n";
const line = `set "HGHUB_DATA=${target}"`;
text = /^set "HGHUB_DATA=.*"\s*$/im.test(text) ? text.replace(/^set "HGHUB_DATA=.*"[ \t]*$/im, line) : text.replace(/\s*$/, "") + "\r\n" + line + "\r\n";
fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
fs.writeFileSync(settingsFile, text);
console.log(`Done. HGhubX now uses ${target}.`);
console.log(`Start HGhubX, check your library and downloads, then delete the old folder: ${source}`);
