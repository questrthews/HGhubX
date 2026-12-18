import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { extractEmbedded } from "./embedded-subtitles.mjs";
import { isEnglishSubtitle } from "./translation.mjs";
import { prepareScript, scriptGroups } from "./script-layout.mjs";
import { subtitleEvidence } from "./subtitle-evidence.mjs";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const subtitleVersion = 7;
const ocrVersion = 2;
const running = ["queued", "transcribing", "reading-subtitles", "reconciling", "translating", "reading-embedded", "polishing", "reading-story"];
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
    this.contextFile = path.join(path.dirname(library.dir), "subtitle-context.json");
    this.contextResets = {};
    try { this.contextResets = readJson(this.contextFile) || {}; }
    catch (error) {
      if (error.code !== "ENOENT") console.warn("Could not read saved subtitle context resets.");
    }
    this.python = env.HGHUB_WHISPER_PYTHON || path.join(root,"runtime.local","whisper", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
    for (const job of library.jobs) {
      if (running.includes(job.subtitles?.status)) job.subtitles.status = "queued";
    }
    this.syncAutomatic();
  }
  syncAutomatic() {
    const enabled = this.library.automaticSubtitles?.() === true;
    let changed = false;
    for (const job of this.library.jobs) {
      const subtitles = job.subtitles;
      if (!subtitles || subtitles.manual || job.key === this.active) continue;
      if (enabled && subtitles.status === "paused" && !["failed", "cancelled"].includes(job.status)) {
        subtitles.status = job.status === "complete" ? "queued" : "waiting-download";
        changed = true;
      } else if (!enabled && ["queued", "waiting-download"].includes(subtitles.status)) {
        subtitles.status = "paused";
        changed = true;
      }
    }
    if (changed) this.library.save();
  }
  contextKey(id, sourceId) {
    return JSON.stringify([sourceId || "legacy", id]);
  }

  requestSeries(id, sourceId, resetContext = false) {
    const jobs = this.library.jobs.filter(job => job.id === id && job.sourceId === sourceId &&
      ["complete", "queued", "downloading", "converting"].includes(job.status));
    if (!jobs.length) throw Error("Download or queue an episode of this show first.");
    this.checkConfiguration();
    if (resetContext) {
      const key = this.contextKey(id, sourceId);
      const next = { ...this.contextResets, [key]: crypto.randomUUID() };
      saveJson(this.contextFile, next);
      this.contextResets = next;
    }
    for (const job of jobs) {
      this.queue(job, true);
      if (resetContext && job.key === this.active) job.subtitles.rebuildContext = true;
    }
    this.library.save();
    return jobs;
  }

  request(job, regenerate = false) {
    if (["failed", "cancelled"].includes(job.status)) throw Error("Retry the episode download first.");
    this.checkConfiguration();
    this.queue(job, regenerate);
    this.library.save();
    return job;
  }

  checkConfiguration() {
    if (!fs.existsSync(this.python)) throw Error("Whisper and OCR are not installed. See the English web setup guide.");
    if (!this.translator.status().configured) throw Error("Configure translation before generating English subtitles.");
  }

  queue(job, regenerate) {
    if (job.subtitles?.status === "complete" && !regenerate) return job;
    if (job.key === this.active || running.includes(job.subtitles?.status)) {
      job.subtitles.manual = true;
    } else {
      job.subtitles = {status:job.status === "complete" ? "queued" : "waiting-download", done:0, manual:true};
    }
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
  async tick({ captionRegion, previewSeconds } = {}) {
    this.syncAutomatic();
    if (this.active) return;
    for(const j of this.library.jobs) {
      if(j.status === "complete" && j.subtitles?.status === "waiting-download") j.subtitles.status = "queued";
    }
    const ready = this.library.jobs.filter(j => j.status === "complete" && !j.organizing && j.subtitles?.status === "queued");
    const first = ready[0];
    if (!first) return;
    const key = this.contextKey(first.id, first.sourceId);
    const job = ready.reduce((next, candidate) =>
      this.contextKey(candidate.id, candidate.sourceId) === key && candidate.ep < next.ep ? candidate : next,
      first,
    );
    this.active = job.key;
    delete job.subtitles.rebuildContext;
    const contextReset = this.contextResets[this.contextKey(job.id, job.sourceId)];
    job.subtitles.pipelineVersion = subtitleVersion;
    job.subtitles.retryRevision = 1;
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
      let embedded = {segments:[]};
      if (captionRegion) {
        job.subtitles.status = "reading-subtitles"; this.library.save();
        if (!fs.existsSync(optical)) {
          const args = [input, optical, "--region", ...captionRegion.map(String)];
          if (previewSeconds) args.push("--seconds", String(previewSeconds));
          await this.run("subtitle_ocr.py", args);
        }
        ocr = readJson(optical);
      } else {
        job.subtitles.status="reading-embedded";this.library.save();
        if(!fs.existsSync(embeddedFile))saveJson(embeddedFile,await extractEmbedded(input,{ffmpeg:this.library.ffmpeg,ffprobe:this.library.ffprobe,onProcess:child=>{this.process=child;}}));
        embedded=readJson(embeddedFile);
        if(embedded.unsupportedTracks)warnings.push("Some embedded subtitle tracks are images and cannot be extracted as text.");
        job.subtitles.status = "transcribing"; this.library.save();
        try {
          if (!fs.existsSync(transcript)) await this.run("transcribe.py",[input,transcript,"--model",this.env.HGHUB_WHISPER_MODEL || "small","--cache",path.join(root,"runtime.local","whisper-models")]);
          speech = readJson(transcript);
        } catch {
          if (!exists()) return;
          if (!embedded.segments.length) throw Error("Speech recognition failed. Check the local Whisper installation and retry subtitles.");
          warnings.push("Speech recognition failed; using the selectable subtitle track.");
        }
        if (!exists()) return;
        if (!Array.isArray(speech.segments)) throw Error("Invalid speech recognition output.");
        if (!speech.segments.length && !embedded.segments.length) {
          throw Error("No speech or selectable subtitles were detected. OCR only verifies existing cues.");
        }
        job.subtitles.status = "reading-subtitles"; this.library.save();
        try {
          if (fs.existsSync(optical)) {
            try { ocr = readJson(optical); } catch { /* Rebuild an unreadable OCR cache. */ }
          }
          if (ocr.version !== ocrVersion) {
            ocr = {segments:[]};
            await this.run("subtitle_ocr.py",[input,optical]);
            ocr = readJson(optical);
            if (ocr.version !== ocrVersion) {
              ocr = {segments:[]};
              throw Error("Outdated OCR evidence.");
            }
          }
        } catch {
          ocr = {segments:[]};
          warnings.push("OCR failed; using the available embedded/speech evidence. Reprocess after checking the OCR installation.");
        }
      }
      if (!exists()) return;
      if (!Array.isArray(ocr.segments)) throw Error("Invalid recognition output.");
      const cues = prepareScript(captionRegion
        ? ocr.segments.filter(cue => Number.isFinite(cue.start) && cue.start >= 0 && Number.isFinite(cue.end)
            && cue.end > cue.start && typeof cue.text === "string" && cue.text.trim())
          .map(cue => ({...cue, source: "ocr"}))
        : subtitleEvidence(speech,ocr,embedded));
      if (!cues.length) throw Error(captionRegion ? "No captions found in the selected region." : "No usable speech or selectable subtitle cues were detected.");
      let priorContinuity="";
      const prior=this.library.jobs.filter(j=>j.key!==job.key && j.id===job.id && (j.sourceId || "legacy")===(job.sourceId || "legacy") && j.ep<job.ep && j.subtitles?.status==="complete" && j.subtitles.version===subtitleVersion && j.subtitles.contextReset===contextReset).sort((a,b)=>b.ep-a.ep)[0];
      if(prior) {
        try {priorContinuity=readJson(path.join(this.library.dir,prior.key,"reconciled.json")).storyContext?.slice(0, 800) || "";}
        catch {warnings.push("Earlier episode notes were unavailable; using this episode's complete script.");}
      }
      const fingerprint = crypto.createHash("sha256").update(JSON.stringify({cues,priorContinuity,contextReset,translator:this.translator.status(),policy:"whisper-primary-verified-ocr-v7"})).digest("hex");
      let data = {version:subtitleVersion,fingerprint,cues};
      if(fs.existsSync(checkpoint)) {
        const old = readJson(checkpoint);
        if(old.version === subtitleVersion && old.fingerprint === fingerprint && old.cues?.length === cues.length) data = old;
      }
      job.subtitles.total = data.cues.length * 2;
      job.subtitles.warnings = warnings;
      job.subtitles.evidence = {speech:speech.segments.length,ocr:ocr.segments.length,embedded:embedded.segments.length};
      if(typeof data.storyContext !== "string") {
        job.subtitles.status="reading-story";this.library.save();
        data.storyContext=await this.translator.storyContext(data.cues,priorContinuity);
        if(!exists())return;
        saveJson(checkpoint,data);
      }
      if (!data.storyContext) warnings.push("Story notes could not be generated. Translation used nearby dialogue.");
      const scenes=scriptGroups(data.cues.map(c=>({id:c.id,sourceText:c.text,noise:c.noise})),{maxItems:12,maxCharacters:3600});
      const sceneFor=new Map();
      for(const scene of scenes)for(const line of scene)sceneFor.set(line.id,scene);
      for (let i=0;i<data.cues.length;i++) {
        if (!exists()) return;
        const cue=data.cues[i];
        job.subtitles.status="reconciling";this.library.save();
        if(!isEnglishSubtitle(cue.draft)) {
          if(cue.noise.forceOmit)cue.draft="[no dialogue]";
          else {
            const {english,draft,polished,...evidence}=cue;
            try {
              cue.draft = await this.translator.reconcileSubtitle({...evidence, storyContext:data.storyContext, sceneContext:sceneFor.get(cue.id)});
            } catch (error) {
              if (!["SUBTITLE_NOT_ENGLISH", "TRANSLATION_INVALID_OUTPUT"].includes(error.code)) throw error;
              cue.draft = "[unclear]";
            }
          }
          if (cue.draft === "[no dialogue]" && !cue.noise.allowOmit) cue.draft = "[unclear]";
          if(!isEnglishSubtitle(cue.draft))throw Error("A script cue was not translated into English; output was not published.");
          if(!exists())return;
          saveJson(checkpoint,data);
        }
        job.subtitles.done=i+1;this.library.save();
      }
      const polishedScenes=scriptGroups(data.cues.map(c=>({id:c.id,english:c.draft,sourceText:c.draft === "[unclear]" ? "" : c.text,noise:c.noise})),{maxItems:12,maxCharacters:4800});
      let completed=0;
      const byId=new Map(data.cues.map(c=>[c.id,c]));
      for(let i=0;i<polishedScenes.length;i++) {
        if(!exists())return;
        const scene=polishedScenes[i];
        if(!scene.every(l=>byId.get(l.id).polished && isEnglishSubtitle(byId.get(l.id).english))) {
          job.subtitles.status="polishing";this.library.save();
          const previous=polishedScenes[i-1]?.slice(-2).map(l=>l.english).join(" ") || "";
          const next=polishedScenes[i+1]?.slice(0,2).map(l=>l.english).join(" ") || "";
          let output;
          try {
            output = await this.translator.polishScene(scene, data.storyContext, previous, next);
          } catch (error) {
            if (!["SUBTITLE_NOT_ENGLISH", "TRANSLATION_INVALID_OUTPUT"].includes(error.code)) throw error;
            output = scene.map(line => ({id: line.id, translation: line.english}));
            for (const line of scene) byId.get(line.id).usedDraft = true;
          }
          if(!exists())return;
          for(const line of output) {
            const cue=byId.get(line.id);
            cue.english = cue.draft === "[unclear]" ? "[unclear]" : line.translation;
            cue.polished = true;
            cue.omitted = cue.english === "[no dialogue]";
          }
          saveJson(checkpoint,data);
        }
        completed+=scene.length;
        job.subtitles.done=data.cues.length+completed;this.library.save();
      }
      const embeddedCount=data.cues.filter(c=>c.source === "embedded").length;
      if(embeddedCount!==embedded.segments.length)throw Error("Embedded subtitle coverage is incomplete; output was not published.");
      job.subtitles.coverage={embedded:embeddedCount,translated:data.cues.filter(c=>isEnglishSubtitle(c.english)).length,total:data.cues.length,omitted:data.cues.filter(c=>c.omitted).length};
      const unclear = data.cues.filter(c => c.english === "[unclear]").length;
      if (unclear) warnings.push(`${unclear} subtitle ${unclear === 1 ? "line is" : "lines are"} marked [unclear] because a translation could not be recovered.`);
      if (data.cues.some(c => c.usedDraft)) warnings.push("Some scenes kept their English translation because the wording pass returned invalid output.");
      const target = path.join(dir,"english.vtt"), text = webvtt(data.cues);
      this.library.room(Buffer.byteLength(text));
      fs.writeFileSync(target+".tmp",text); fs.renameSync(target+".tmp",target);
      fs.writeFileSync(path.join(dir,"english.srt.tmp"),srt(data.cues));
      fs.renameSync(path.join(dir,"english.srt.tmp"),path.join(dir,"english.srt"));
      job.subtitles.status = "complete";
      job.subtitles.completedAt = Date.now();
      job.subtitles.version = subtitleVersion;
      job.subtitles.contextReset = contextReset;
    } catch(e) {
      if (exists()) {job.subtitles.status = "failed"; job.subtitles.error = e.message;}
    } finally {
      this.active = null;
      this.process = null;
      if (exists() && job.subtitles.rebuildContext) {
        job.subtitles = { status: "queued", done: 0, manual: true };
      }
      this.library.save();
    }
  }
}
