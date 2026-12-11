import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const executable = process.env.HGHUB_NATIVE_EXE || ["release", "debug"]
  .map(profile => path.join(root, "src-tauri", "target", profile, "hghubx.exe"))
  .find(file => fs.existsSync(file));
if (!executable) throw Error("Build the Windows application before starting the combined edition.");
const env = { ...process.env, HGHUB_BRIDGE_TOKEN: randomBytes(32).toString("hex") };
const native = spawn(executable, [], { cwd: root, env, windowsHide: true, stdio: ["ignore", "inherit", "inherit"] });
let server;
const stop = () => { server?.kill(); native.kill(); };
process.on("SIGINT", () => { stop(); process.exit(); });
process.on("SIGTERM", () => { stop(); process.exit(); });
process.on("exit", stop);
native.on("error", e => { console.error(e.message); process.exitCode = 1; });
native.on("exit", code => { server?.kill(); process.exitCode = code || 0; });
// The adapter reads this process's environment when imported.
process.env.HGHUB_BRIDGE_TOKEN = env.HGHUB_BRIDGE_TOKEN;
const { catalog: ready } = await import(`../server/catalog.mjs?ready=${Date.now()}`);
let connected = false;
for (let attempt = 0; attempt < 60; attempt++) {
  if (native.exitCode !== null) break;
  try { await ready({ action: "sources" }); connected = true; break; } catch {}
  await new Promise(resolve => setTimeout(resolve, 500));
}
if (!connected) { stop(); throw Error("The Windows source host could not start. Check that another HGhubX window is not already running."); }
server = spawn(process.execPath, ["server/index.mjs"], { cwd: root, env, windowsHide: true, stdio: ["ignore", "inherit", "inherit"] });
server.on("error", e => { console.error(e.message); stop(); process.exitCode = 1; });
server.on("exit", code => { native.kill(); process.exitCode = code || 0; });
for (let attempt = 0; attempt < 40; attempt++) {
  try {
    const response = await fetch(`http://127.0.0.1:${env.HGHUB_PORT || 17651}/api/status`);
    if (response.ok) { await ready({ action: "openLibrary" }); break; }
  } catch {}
  await new Promise(resolve => setTimeout(resolve, 250));
}
