import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { Subtitles } from "../server/subtitles.mjs";
import { Translator } from "../server/translation.mjs";

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { region: { type: "string" }, "preview-seconds": { type: "string" }, help: { type: "boolean" } },
  });
  const usage = 'subtitle-local.cmd "E:\\path\\video.mp4" --region 10,72,90,94 [--preview-seconds 60]';
  if (values.help) { console.log(usage); return; }
  if (positionals.length !== 1 || !values.region) throw Error(usage);
  const captionRegion = values.region.split(",").map(value => value.trim() ? Number(value) : NaN);
  const [left, top, right, bottom] = captionRegion;
  if (captionRegion.length !== 4 || !(left >= 0 && left < right && right <= 100 && top >= 0 && top < bottom && bottom <= 100)) {
    throw Error("Region must be left,top,right,bottom in percentages within 0–100.");
  }
  const previewSeconds = values["preview-seconds"] === undefined ? undefined : Number(values["preview-seconds"]);
  if (previewSeconds !== undefined && (!Number.isSafeInteger(previewSeconds) || previewSeconds <= 0)) {
    throw Error("Preview seconds must be a positive integer.");
  }
  const input = fs.realpathSync(positionals[0]);
  const info = fs.statSync(input);
  if (!info.isFile() || path.extname(input).toLowerCase() !== ".mp4") throw Error("Choose a local MP4 file.");
  const parsed = path.parse(input);
  const output = path.join(parsed.dir, parsed.name + (previewSeconds ? `.preview-${previewSeconds}s` : "") + ".eng.srt");
  if (fs.existsSync(output)) throw Error(`Subtitle file already exists. Rename it to run again. ${output}`);
  const dir = path.join(os.tmpdir(), "HGhubX-local-subtitles");
  const key = createHash("sha256").update(JSON.stringify({ input, bytes: info.size, modified: info.mtimeMs, captionRegion, previewSeconds })).digest("hex");
  const work = path.join(dir, key);
  fs.mkdirSync(work, { recursive: true });
  const lock = path.join(work, "running");
  const handle = fs.openSync(lock, "wx");
  let worker;
  const release = () => {
    fs.closeSync(handle);
    fs.unlinkSync(lock);
  };
  const interrupt = () => {
    worker?.process?.kill();
    process.exit(130);
  };
  process.once("exit", release);
  process.once("SIGINT", interrupt);
  try {
    const job = { key, id: 1, ep: 1, status: "complete", subtitles: { status: "queued", manual: true } };
    let progress;
    worker = new Subtitles({
      dir, jobs: [job], videoFile: () => input, room() {},
      save() {
        const { status, done, total } = job.subtitles;
        const next = [status, total && done !== undefined ? `${done}/${total}` : ""].filter(Boolean).join(" ");
        if (progress !== next) console.log(next);
        progress = next;
      },
    }, new Translator(work));
    worker.checkConfiguration();
    await worker.tick({ captionRegion, previewSeconds });
    if (job.subtitles.status !== "complete") throw Error(job.subtitles.error || "Subtitle generation did not complete.");
    fs.copyFileSync(path.join(work, "english.srt"), output, fs.constants.COPYFILE_EXCL);
    for (const warning of job.subtitles.warnings || []) console.warn(warning);
    console.log(`Saved ${output}`);
  } finally {
    process.off("SIGINT", interrupt);
    process.off("exit", release);
    release();
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
