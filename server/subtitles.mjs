import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { extractEmbedded } from "./embedded-subtitles.mjs";
import { isEnglishSubtitle } from "./translation.mjs";
import { subtitleEvidence } from "./subtitle-evidence.mjs";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const running = ["queued", "transcribing", "reading-subtitles", "reconciling", "translating", "reading-embedded"];
const stamp = n => {
  const ms = Math.max(0, Math.round(n * 1000));
  return `${String(Math.floor(ms / 3600000)).padStart(2,"0")}:${String(Math.floor(ms / 60000) % 60).padStart(2,"0")}:${String(Math.floor(ms / 1000) % 60).padStart(2,"0")}.${String(ms % 1000).padStart(3,"0")}`;
};
export function webvtt(segments) {
  if(segments.some(s=>!isEnglishSubtitle(s.english)))throw Error("English subtitles are incomplete or still contain untranslated characters.");
  return "WEBVTT\n\n" + segments.filter(s=>s.english !== "[no dialogue]").map((s, i) => `${i + 1}\n${stamp(s.start)} --> ${stamp(s.end)}\n${String(s.english).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/\r?\n/g," ")}\n`).join("\n");
}
export function srt(segments) {return webvtt(segments).replace(/^WEBVTT\n\n/, "").replace(/(\d{2}:\d{2}:\d{2})\.(\d{3})/g,"$1,$2");}
function readJson(file) {
  if (fs.statSync(file).size > 32 * 1024 * 1024) throw Error("Subtitle evidence exceeds the size limit.");
  return JSON.parse(fs.readFileSync(file,"utf8"));
}
function saveJson(file, data) {
  fs.writeFileSync(file + ".tmp", JSON.stringify(data));
  fs.renameSync(file + ".tmp", file);
}
export class Subtitles {
  constructor(library, translator, env = process.env) {
    this.library = library;
    this.translator = translator;
    this.env = env;
    this.active = null;
    this.python = env.HGHUB_WHISPER_PYTHON || path.join(root,"runtime.local","whisper", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
    for (const j of library.jobs) {
      if (j.status === "complete" && (!j.subtitles || (j.subtitles.status === "complete" && j.subtitles.version !== 3))) j.subtitles = {status:"queued",done:0};
      if (running.includes(j.subtitles?.status)) j.subtitles.status = "queued";
    }
  }
  request(job, regenerate = false) {
    if (job.status !== "complete") throw Error("Finish downloading this episode before generating subtitles.");
    if (!fs.existsSync(this.python)) throw Error("Whisper and OCR are not installed. See the English web setup guide.");
    if (!this.translator.status().configured) throw Error("Configure translation before generating English subtitles.");
    if (!running.includes(job.subtitles?.status) && (regenerate || job.subtitles?.status !== "complete")) {
      job.subtitles = {status:"queued",done:0};
      this.library.save();
    }
    return job;
  }
  run(script, args) {
    return new Promise((resolve, reject) => {
      const child = spawn(this.python,[path.join(root,"scripts",script),...args],{windowsHide:true,stdio:"ignore"});
      this.process = child;
      const timeout = setTimeout(() => {
        child.kill(); reject(Error("Recognition timed out; retry subtitles."));
      },4 * 3600000);
      child.on("error",() => {clearTimeout(timeout);reject(Error("Could not start local recognition."));});
      child.on("exit",code => {
        clearTimeout(timeout);
        code === 0 ? resolve() : reject(Error("Local recognition failed. Check installed speech/OCR dependencies and the media tracks."));
      });
    });
  }
  async tick() {
    if (this.active) return;
    for(const j of this.library.jobs) {
      if(j.status === "complete" && j.subtitles?.status === "waiting-download") j.subtitles.status = "queued";
    }
    const job = this.library.jobs.find(j => j.status === "complete" && !j.organizing && j.subtitles?.status === "queued");
    if (!job) return;
    this.active = job.key;
    const dir = path.join(this.library.dir, job.key);
    const transcript = path.join(dir,"transcript.json"), optical = path.join(dir,"ocr.json");
    const embeddedFile=path.join(dir,"embedded.json");
    const checkpoint = path.join(dir,"reconciled.json"), input = this.library.videoFile ? this.library.videoFile(job) : path.join(dir,"video.mp4");
    const exists = () => this.library.jobs.includes(job) && fs.existsSync(input);
    try {
      if (!fs.existsSync(this.python)) throw Error("Install the local OCR and Whisper dependencies, then retry subtitles.");
      if (!this.translator.status().configured) throw Error("Configure Ollama translation, then retry subtitles.");
      const warnings = [];
      let speech = {segments:[]}, ocr = {segments:[]};
      job.subtitles.status="reading-embedded";this.library.save();
      if(!fs.existsSync(embeddedFile))saveJson(embeddedFile,await extractEmbedded(input,{ffmpeg:this.library.ffmpeg,ffprobe:this.library.ffprobe,onProcess:child=>{this.process=child;}}));
      const embedded=readJson(embeddedFile);
      if(embedded.unsupportedTracks)warnings.push("Some embedded subtitle tracks are images and cannot be extracted as text.");
      job.subtitles.status = "transcribing"; this.library.save();
      try {
        if (!fs.existsSync(transcript)) await this.run("transcribe.py",[input,transcript,"--model",this.env.HGHUB_WHISPER_MODEL || "small","--cache",path.join(root,"runtime.local","whisper-models")]);
        speech = readJson(transcript);
      } catch {warnings.push("Speech recognition failed; using the available embedded/OCR subtitle evidence.");}
      if (!exists()) return;
      job.subtitles.status = "reading-subtitles"; this.library.save();
      try {
        if (!fs.existsSync(optical)) await this.run("subtitle_ocr.py",[input,optical]);
        ocr = readJson(optical);
      } catch {warnings.push("OCR failed; using the available embedded/speech evidence. Reprocess after checking the OCR installation.");}
      if (!exists()) return;
      if (!Array.isArray(speech.segments) || !Array.isArray(ocr.segments)) throw Error("Invalid recognition output.");
      const cues = subtitleEvidence(speech,ocr,embedded);
      if (!cues.length) throw Error("Neither speech nor readable subtitle text was detected.");
      const fingerprint = crypto.createHash("sha256").update(JSON.stringify({cues,translator:this.translator.status(),policy:"embedded-complete-english-v3"})).digest("hex");
      let data = {version:3,fingerprint,cues};
      if(fs.existsSync(checkpoint)) {
        const old = readJson(checkpoint);
        if(old.version === 3 && old.fingerprint === fingerprint && old.cues?.length === cues.length) data = old;
      }
      job.subtitles.status = "reconciling";
      job.subtitles.total = data.cues.length;
      job.subtitles.warnings = warnings;
      job.subtitles.evidence = {speech:speech.segments.length,ocr:ocr.segments.length,embedded:embedded.segments.length};
      this.library.save();
      for (let i=0;i<data.cues.length;i++) {
        if (!exists()) return;
        const cue = data.cues[i];
        if (!isEnglishSubtitle(cue.english)) {
          const {english, ...evidence} = cue;
          cue.english = await this.translator.reconcileSubtitle(evidence);
          if(!isEnglishSubtitle(cue.english))throw Error("A subtitle cue was not translated into English. Generation stopped before publishing incomplete output.");
        }
        if (!exists()) return;
        saveJson(checkpoint,data);
        job.subtitles.done = i+1; this.library.save();
      }
      const embeddedCount=data.cues.filter(c=>c.source === "embedded").length;
      if(embeddedCount!==embedded.segments.length)throw Error("Embedded subtitle coverage is incomplete; output was not published.");
      job.subtitles.coverage={embedded:embeddedCount,translated:data.cues.filter(c=>isEnglishSubtitle(c.english)).length,total:data.cues.length};
      const target = path.join(dir,"english.vtt"), text = webvtt(data.cues);
      this.library.room(Buffer.byteLength(text));
      fs.writeFileSync(target+".tmp",text); fs.renameSync(target+".tmp",target);
      fs.writeFileSync(path.join(dir,"english.srt.tmp"),srt(data.cues));
      fs.renameSync(path.join(dir,"english.srt.tmp"),path.join(dir,"english.srt"));
      job.subtitles.status = "complete";
      job.subtitles.completedAt = Date.now();
      job.subtitles.version = 3;
    } catch(e) {
      if (exists()) {job.subtitles.status = "failed"; job.subtitles.error = e.message;}
    } finally {
      this.active = null; this.process = null; this.library.save();
    }
  }
}
