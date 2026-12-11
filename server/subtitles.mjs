import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const stamp = n => { const ms = Math.max(0, Math.round(n * 1000)); return `${String(Math.floor(ms / 3600000)).padStart(2,"0")}:${String(Math.floor(ms / 60000) % 60).padStart(2,"0")}:${String(Math.floor(ms / 1000) % 60).padStart(2,"0")}.${String(ms % 1000).padStart(3,"0")}`; };
export function webvtt(segments) {
  return "WEBVTT\n\n" + segments.map((s, i) => `${i + 1}\n${stamp(s.start)} --> ${stamp(s.end)}\n${String(s.english || s.text).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/\r?\n/g," ")}\n`).join("\n");
}
export class Subtitles {
  constructor(library, translator, env = process.env) {
    this.library = library; this.translator = translator; this.env = env; this.active = null;
    this.python = env.HGHUB_WHISPER_PYTHON || path.join(root,"runtime.local","whisper", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
    for (const j of library.jobs) if (["transcribing","translating"].includes(j.subtitles?.status)) j.subtitles.status = "queued";
  }
  request(job) {
    if (job.status !== "complete") throw Error("Finish downloading this episode before generating subtitles.");
    if (!fs.existsSync(this.python)) throw Error("Whisper is not installed. See the English web setup guide.");
    if (!this.translator.status().configured) throw Error("Configure translation before generating English subtitles.");
    if (!["complete","queued","transcribing","translating"].includes(job.subtitles?.status)) { job.subtitles = {status:"queued",done:0}; this.library.save(); }
    return job;
  }
  async tick() {
    if (this.active) return;
    for(const j of this.library.jobs) if(j.status === "complete" && j.subtitles?.status === "waiting-download") j.subtitles.status = "queued";
    const job = this.library.jobs.find(j => j.status === "complete" && j.subtitles?.status === "queued");
    if (!job) return;
    this.active = job.key;
    const dir = path.join(this.library.dir, job.key), transcript = path.join(dir,"transcript.json");
    const exists = () => this.library.jobs.includes(job) && fs.existsSync(path.join(dir,"video.mp4"));
    try {
      if (!fs.existsSync(transcript)) {
        job.subtitles.status = "transcribing"; this.library.save();
        await new Promise((resolve,reject) => {
          const child = spawn(this.python,[path.join(root,"scripts","transcribe.py"),path.join(dir,"video.mp4"),transcript,"--model",this.env.HGHUB_WHISPER_MODEL || "small","--cache",path.join(root,"runtime.local","whisper-models")],{windowsHide:true,stdio:"ignore"});
          this.process = child;
          const timeout = setTimeout(() => { child.kill(); reject(Error("Speech recognition timed out; retry subtitles.")); },4 * 3600000);
          child.on("error",() => {clearTimeout(timeout);reject(Error("Could not start Whisper."));});
          child.on("exit",code => {clearTimeout(timeout); code === 0 ? resolve() : reject(Error("Whisper could not transcribe this file. Check the local Whisper installation and audio track."));});
        });
      }
      if (!exists()) return;
      const data = JSON.parse(fs.readFileSync(transcript,"utf8"));
      if (!Array.isArray(data.segments) || data.segments.length > 20000) throw Error("Invalid transcription output.");
      if (!data.segments.length) throw Error("No speech was detected in this audio track.");
      job.subtitles.status = "translating"; job.subtitles.total = data.segments.length; this.library.save();
      for (let i=0;i<data.segments.length;i++) {
        if (!exists()) return;
        const s = data.segments[i];
        if (!Number.isFinite(s.start) || !Number.isFinite(s.end) || s.end <= s.start) throw Error("Invalid subtitle timestamps.");
        if (!s.english) s.english = data.language === "en" ? s.text : await this.translator.translate(s.text,"English",true);
        if (!exists()) return;
        fs.writeFileSync(transcript+".tmp",JSON.stringify(data)); fs.renameSync(transcript+".tmp",transcript);
        job.subtitles.done = i+1; this.library.save();
      }
      const target = path.join(dir,"english.vtt");
      this.library.room(Buffer.byteLength(webvtt(data.segments)));
      fs.writeFileSync(target+".tmp",webvtt(data.segments)); fs.renameSync(target+".tmp",target);
      job.subtitles.status = "complete";
    } catch(e) { if (exists()) {job.subtitles.status = "failed"; job.subtitles.error = e.message;} }
    finally {this.active = null; this.process = null; this.library.save();}
  }
}
