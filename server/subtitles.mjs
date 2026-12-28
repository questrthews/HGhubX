import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { extractEmbedded, probeMedia } from "./embedded-subtitles.mjs";
import { inParallel, isEnglishSubtitle } from "./translation.mjs";
import { prepareScript, scriptGroups } from "./script-layout.mjs";
import { subtitleEvidence } from "./subtitle-evidence.mjs";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const subtitleVersion = 7;
const ocrVersion = 2;
const running = ["queued", "transcribing", "reading-subtitles", "reconciling", "translating", "reading-embedded", "polishing", "reading-story"];
// Finished without subtitles because there is nothing to subtitle. Not an error, and not part of the queue.
const noSpeech = "no-speech";
const noSpeechFailure = /^No (speech or selectable subtitles were|usable speech or selectable subtitle cues were) detected/;
const maxRecognitionMs = 4 * 3600000;
// One stuck file must not hold the queue for hours, so the limit follows the length of the video.
export const recognitionLimit = seconds => seconds > 0 ? Math.min(maxRecognitionMs, (30 * 60 + seconds * 8) * 1000) : maxRecognitionMs;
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
    this.work = null;
    this.controller = null;
    this.children = new Set();
    // The next episode's speech and on-screen text are read while the current one is translated.
    this.ahead = null;
    this.translating = false;
    this.prepared = new WeakSet();
    this.readTimes = new WeakMap();
    this.paused = false;
    this.contextFile = path.join(path.dirname(library.dir), "subtitle-context.json");
    this.contextResets = {};
    try { this.contextResets = readJson(this.contextFile) || {}; }
    catch (error) {
      if (error.code !== "ENOENT") console.warn("Could not read saved subtitle context resets.");
    }
    this.python = env.HGHUB_WHISPER_PYTHON || path.join(root,"runtime.local","whisper", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
    for (const job of library.jobs) {
      if (running.includes(job.subtitles?.status)) job.subtitles.status = "queued";
      // Older versions recorded a video without speech as a failure that no retry could fix.
      if (job.subtitles?.status === "failed" && noSpeechFailure.test(job.subtitles.error || "")) {
        job.subtitles = { status: noSpeech, completedAt: Date.now() };
      }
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
      this.log("info", "Subtitles requested", job);
    }
    this.library.save();
    return jobs;
  }

  request(job, regenerate = false) {
    if (["failed", "cancelled"].includes(job.status)) throw Error("Retry the episode download first.");
    this.checkConfiguration();
    this.queue(job, regenerate);
    this.log("info", "Subtitles requested", job);
    this.library.save();
    return job;
  }

  checkConfiguration() {
    if (!fs.existsSync(this.python)) throw Error("Whisper and OCR are not installed. See the English web setup guide.");
    if (!this.translator.status().configured) throw Error("Configure translation before generating English subtitles.");
  }

  queue(job, regenerate) {
    const current = job.subtitles;
    if (current?.status === "complete" && !regenerate) return job;
    const stopping = job.key === this.active && this.controller?.signal.aborted;
    if (current && !stopping && (job.key === this.active || running.includes(current.status))) {
      current.manual = true;
    } else {
      job.subtitles = this.queued(job, job.status === "complete" ? "queued" : "waiting-download");
    }
  }

  // Finished subtitles stay on disk until a rebuild replaces them, so remember them in case it is removed.
  queued(job, status) {
    const old = job.subtitles;
    const previous = old?.status === "complete" ? old : old?.previous;
    return { status, done: 0, manual: true, ...(old?.status === noSpeech && { recheck: true }), ...(previous && { previous }) };
  }

  // Takes episodes out of the queue, stopping the one in progress. The videos are not touched.
  async remove(jobs) {
    let stopped = false;
    for (const job of jobs) {
      if (!job.subtitles || job.subtitles.status === "complete") continue;
      if (job.key === this.active) stopped = true;
      this.log("info", "Removed from the subtitle queue", job);
      const previous = job.subtitles.previous;
      if (previous) job.subtitles = previous;
      else delete job.subtitles;
    }
    this.library.save();
    if (stopped) await this.stopCurrent();
    if (jobs.some(job => job.key === this.ahead?.key)) await this.stopAhead();
  }

  log(level, text, job, more) {
    this.library.log?.("subtitles", level, text, { job, ...more });
  }

  // Episodes ready for subtitles, in the order they will be done: moved ones first, then show by
  // show, each show in episode order.
  waiting() {
    const ready = this.library.jobs.filter(j => j.status === "complete" && !j.organizing && j.subtitles?.status === "queued");
    const shows = new Map();
    for (const job of ready) {
      const key = this.contextKey(job.id, job.sourceId);
      if (!shows.has(key)) shows.set(key, shows.size);
    }
    const show = job => shows.get(this.contextKey(job.id, job.sourceId));
    return ready.sort((a, b) => (b.subtitles.priority || 0) - (a.subtitles.priority || 0) || show(a) - show(b) || a.ep - b.ep);
  }

  move(jobs, where) {
    const others = this.library.jobs.filter(j => j.subtitles && !jobs.includes(j)).map(j => j.subtitles.priority || 0);
    const priority = where === "next" ? Math.max(0, ...others) + 1 : Math.min(0, ...others) - 1;
    for (const job of jobs) job.subtitles.priority = priority;
    this.library.save();
  }

  // Stops the work in progress and returns it to the queue, ahead of the rest. Finished steps are kept on disk.
  async putBack() {
    const working = this.library.jobs.filter(j => running.includes(j.subtitles?.status) && j.subtitles.status !== "queued");
    if (working.length) this.move(working, "next");
    for (const job of working) {
      job.subtitles = { ...job.subtitles, status: "queued" };
      delete job.subtitles.steps;
      delete job.subtitles.startedAt;
    }
    this.library.save();
    await this.stop();
  }

  removeQueued(onlyFailed = false) {
    return this.remove(this.library.jobs.filter(job => job.subtitles && job.subtitles.status !== noSpeech &&
      (!onlyFailed || job.subtitles.status === "failed")));
  }

  // For when the whole app closes.
  kill() {
    for (const child of this.children) child.kill();
  }

  // These resolve once the worker has let go of the files.
  async stopCurrent() {
    this.controller?.abort();
    await this.work;
  }
  async stopAhead() {
    const ahead = this.ahead;
    ahead?.controller.abort();
    await ahead?.work;
  }
  async stop() {
    await Promise.all([this.stopCurrent(), this.stopAhead()]);
  }
  // Videos being read right now, which must not be moved or deleted.
  busy() {
    return [this.active, this.ahead?.key].filter(Boolean);
  }
  async release(key) {
    if (this.active === key) await this.stopCurrent();
    if (this.ahead?.key === key) await this.stopAhead();
  }

  track(child) {
    this.children.add(child);
    child.on("exit", () => this.children.delete(child));
    child.on("error", () => this.children.delete(child));
  }

  run(script, args, { signal, limit = maxRecognitionMs } = {}) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(Error("Cancelled"));
      const child = spawn(this.python,[path.join(root,"scripts",script),...args],{windowsHide:true,stdio:"ignore"});
      this.children.add(child);
      let timedOut = false;
      const kill = () => child.kill();
      const timeout = setTimeout(() => { timedOut = true; kill(); }, limit);
      const settle = () => {this.children.delete(child);clearTimeout(timeout);signal?.removeEventListener("abort",kill);};
      signal?.addEventListener("abort",kill,{once:true});
      child.on("error",() => {settle();reject(Error("Could not start local recognition."));});
      child.on("exit",code => {
        settle();
        if (timedOut) reject(Object.assign(Error("Recognition took too long and was stopped. Retry subtitles, or remove this episode from the queue."), {code:"RECOGNITION_TIMEOUT"}));
        else if (code === 0) resolve();
        else reject(Object.assign(Error("Local recognition failed. Check installed speech/OCR dependencies and the media tracks."), {exitCode:code}));
      });
    });
  }
  async tick(options) {
    this.syncAutomatic();
    let dropped = false;
    for(const j of this.library.jobs) {
      if (j.subtitles?.status !== "waiting-download") continue;
      if (j.status === "complete") j.subtitles.status = "queued";
      // Retrying a download creates a new entry, so this one would wait forever.
      else if (["failed", "cancelled"].includes(j.status)) { delete j.subtitles; dropped = true; }
    }
    if (dropped) this.library.save();
    if (this.paused) return;
    if (this.active) return this.readAhead();
    const job = this.waiting()[0];
    if (!job) return;
    this.active = job.key;
    this.controller = new AbortController();
    this.work = this.generate(job, this.controller.signal, options);
    await this.work;
  }

  // Times each step on the job's own record: steps = [{ step, at, ms }], with no ms while it runs.
  // startStep and endStep may overlap. step() is for work done one step at a time.
  startStep(state, name) {
    (state.steps ||= []).push({ step: name, at: Date.now() });
  }
  // Without a name, ends every step that is still running.
  endStep(state, name) {
    for (const entry of state.steps || [])
      if (entry.ms === undefined && (!name || entry.step === name)) entry.ms = Date.now() - entry.at;
  }
  step(state, status) {
    if (!state.steps?.some(entry => entry.step === status && entry.ms === undefined)) {
      this.endStep(state);
      this.startStep(state, status);
    }
    state.status = status;
    this.library.save();
  }

  // Reads the subtitle tracks, speech and on-screen text of one video. Speech and on-screen text are read at
  // the same time. Results are kept on disk, so a second call only reads the files. Times go to `timing`.
  async recognize(job, state, input, signal, timing) {
    const file = name => path.join(this.library.dir, job.key, name);
    const transcript = file("transcript.json"), optical = file("ocr.json"), embeddedFile = file("embedded.json");
    const onProcess = child => this.track(child);
    const step = async (name, work) => {
      this.startStep(timing, name);
      if (timing === state) { state.status = name; this.library.save(); }
      try { return await work(); } finally { this.endStep(timing, name); }
    };
    if (!fs.existsSync(embeddedFile)) {
      await step("reading-embedded", async () => saveJson(embeddedFile, await extractEmbedded(input, { ffmpeg: this.library.ffmpeg, ffprobe: this.library.ffprobe, signal, onProcess })));
    }
    const embedded = readJson(embeddedFile);
    const media = await probeMedia(input, { ffprobe: this.library.ffprobe, signal, onProcess });
    signal.throwIfAborted();
    const limit = recognitionLimit(media.duration);
    if (state.recheck) { fs.rmSync(transcript, { force: true }); delete state.recheck; }
    const screen = new AbortController();
    const readScreen = async () => {
      const saved = () => { try { const ocr = readJson(optical); return ocr.version === ocrVersion ? ocr : null; } catch { return null; } };
      if (!saved()) await step("reading-subtitles", () => this.run("subtitle_ocr.py", [input, optical], { signal: AbortSignal.any([signal, screen.signal]), limit }));
      const ocr = saved();
      if (!ocr) throw Error("Outdated OCR evidence.");
      return { ocr };
    };
    const readSpeech = async () => {
      // Whisper reports an error for a file with no sound, which is really a video without speech.
      if (!media.audio) saveJson(transcript, { segments: [] });
      else if (!fs.existsSync(transcript)) await step("transcribing", () => this.transcribe(input, transcript, { signal, limit }));
      return { speech: readJson(transcript) };
    };
    const [seen, heard] = await Promise.all([
      media.audio || embedded.segments.length
        ? readScreen().catch(ocrError => ({ ocr: { segments: [] }, ocrError })) : { ocr: { segments: [] } },
      readSpeech().catch(speechError => ({ speech: { segments: [] }, speechError })).then(result => {
        // Without any lines there is nothing for the on-screen text to confirm.
        if (!result.speech.segments?.length && !embedded.segments.length) screen.abort();
        return result;
      }),
    ]);
    return { embedded, ...heard, ...seen };
  }

  async transcribe(input, transcript, options) {
    const args = [input, transcript, "--model", this.env.HGHUB_WHISPER_MODEL || "small", "--cache", path.join(root, "runtime.local", "whisper-models")];
    const device = this.graphicsFailed ? "cpu" : this.env.HGHUB_WHISPER_DEVICE || "auto";
    try {
      await this.run("transcribe.py", [...args, "--device", device], options);
    } catch (error) {
      // The script handles ordinary graphics card errors itself and exits with 1 for anything else. Another
      // code means the graphics libraries took the whole process down, so use the processor from now on.
      if (options.signal?.aborted || device === "cpu" || !Number.isInteger(error.exitCode) || error.exitCode === 1) throw error;
      this.graphicsFailed = true;
      await this.run("transcribe.py", [...args, "--device", "cpu"], options);
    }
  }

  // Translation mostly waits for another computer, so use that time to read the next few videos.
  readAhead() {
    if (this.ahead || this.paused || !this.translating) return;
    const job = this.waiting().filter(j => j.key !== this.active).slice(0, 3).find(j => !this.prepared.has(j.subtitles));
    if (!job) return;
    const state = job.subtitles, controller = new AbortController();
    this.prepared.add(state);
    const ahead = this.ahead = { key: job.key, state, controller, timing: { steps: [] } };
    ahead.work = (async () => {
      try {
        const input = this.library.videoFile ? this.library.videoFile(job) : path.join(this.library.dir, job.key, "video.mp4");
        if (fs.existsSync(input)) await this.recognize(job, state, input, controller.signal, ahead.timing);
      } catch { /* The episode's own turn repeats the failed step and reports it. */ }
      this.endStep(ahead.timing);
      this.readTimes.set(state, ahead.timing.steps);
      this.ahead = null;
      this.readAhead();
    })();
  }

  // The episode's turn came while it was still being read. Show those steps, and wait for them.
  async joinAhead(state, signal) {
    const { controller, timing, work } = this.ahead;
    const abort = () => controller.abort();
    if (signal.aborted) abort();
    signal.addEventListener("abort", abort, { once: true });
    state.steps = timing.steps;
    state.status = "transcribing";
    this.library.save();
    await work;
    signal.removeEventListener("abort", abort);
  }

  async generate(job, signal, { captionRegion, previewSeconds } = {}) {
    // Removing the job from the queue replaces job.subtitles; this worker then only holds the old record.
    const state = job.subtitles;
    delete state.rebuildContext;
    state.startedAt = Date.now();
    state.steps = this.readTimes.get(state) || [];
    this.translating = false;
    const contextReset = this.contextResets[this.contextKey(job.id, job.sourceId)];
    state.pipelineVersion = subtitleVersion;
    state.retryRevision = 1;
    const dir = path.join(this.library.dir, job.key);
    const optical = path.join(dir,"ocr.json");
    const checkpoint = path.join(dir,"reconciled.json");
    let input = "";
    const exists = () => !signal.aborted && this.library.jobs.includes(job) && fs.existsSync(input);
    const finishWithoutSpeech = () => {
      for (const key of ["error", "previous", "recheck", "total"]) delete state[key];
      state.status = noSpeech;
      state.completedAt = Date.now();
    };
    try {
      input = this.library.videoFile ? this.library.videoFile(job) : path.join(dir,"video.mp4");
      if (!fs.existsSync(this.python)) throw Error("Install the local OCR and Whisper dependencies, then retry subtitles.");
      if (!this.translator.status().configured) throw Error("Configure Ollama translation, then retry subtitles.");
      const warnings = [];
      let speech = {segments:[]}, ocr = {segments:[]};
      let embedded = {segments:[]};
      if (captionRegion) {
        this.step(state, "reading-subtitles");
        if (!fs.existsSync(optical)) {
          const args = [input, optical, "--region", ...captionRegion.map(String)];
          if (previewSeconds) args.push("--seconds", String(previewSeconds));
          await this.run("subtitle_ocr.py", args, { signal });
        }
        ocr = readJson(optical);
      } else {
        if (this.ahead?.state === state) await this.joinAhead(state, signal);
        const found = await this.recognize(job, state, input, signal, state);
        if (!exists()) return;
        ({ speech, ocr, embedded } = found);
        if (found.speechError) {
          if (!embedded.segments.length && found.speechError.code === "RECOGNITION_TIMEOUT") throw found.speechError;
          if (!embedded.segments.length) throw Error("Speech recognition failed. Check the local Whisper installation and retry subtitles.");
          warnings.push("Speech recognition failed; using the selectable subtitle track.");
        }
        if(embedded.unsupportedTracks)warnings.push("Some embedded subtitle tracks are images and cannot be extracted as text.");
        if (!Array.isArray(speech.segments)) throw Error("Invalid speech recognition output.");
        if (speech.device) state.speechDevice = speech.device;
        if (!speech.segments.length && !embedded.segments.length) return finishWithoutSpeech();
        if (found.ocrError) warnings.push("OCR failed; using the available embedded/speech evidence. Reprocess after checking the OCR installation.");
      }
      this.translating = true;
      this.readAhead();
      if (!exists()) return;
      if (!Array.isArray(ocr.segments)) throw Error("Invalid recognition output.");
      const cues = prepareScript(captionRegion
        ? ocr.segments.filter(cue => Number.isFinite(cue.start) && cue.start >= 0 && Number.isFinite(cue.end)
            && cue.end > cue.start && typeof cue.text === "string" && cue.text.trim())
          .map(cue => ({...cue, source: "ocr"}))
        : subtitleEvidence(speech,ocr,embedded));
      if (!cues.length && captionRegion) throw Error("No captions found in the selected region.");
      if (!cues.length) return finishWithoutSpeech();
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
      state.total = data.cues.length * 2;
      state.warnings = warnings;
      state.evidence = {speech:speech.segments.length,ocr:ocr.segments.length,embedded:embedded.segments.length};
      if(typeof data.storyContext !== "string") {
        this.step(state, "reading-story");
        data.storyContext=await this.translator.storyContext(data.cues,priorContinuity,signal);
        if(!exists())return;
        saveJson(checkpoint,data);
      }
      if (!data.storyContext) warnings.push("Story notes could not be generated. Translation used nearby dialogue.");
      const scenes=scriptGroups(data.cues.map(c=>({id:c.id,sourceText:c.text,noise:c.noise})),{maxItems:12,maxCharacters:3600});
      const sceneFor=new Map();
      for(const scene of scenes)for(const line of scene)sceneFor.set(line.id,scene);
      // One request per translation server at a time. Lines and scenes don't depend on each other's results.
      const parallel = this.translator.lanes?.length || 1;
      this.step(state, "reconciling");
      state.done = 0;
      await inParallel(data.cues, parallel, async cue => {
        if (!exists()) return;
        if(!isEnglishSubtitle(cue.draft)) {
          let translated;
          if(cue.noise.forceOmit)translated="[no dialogue]";
          else {
            const {english,draft,polished,...evidence}=cue;
            try {
              translated = await this.translator.reconcileSubtitle({...evidence, storyContext:data.storyContext, sceneContext:sceneFor.get(cue.id)}, signal);
            } catch (error) {
              if (!["SUBTITLE_NOT_ENGLISH", "TRANSLATION_INVALID_OUTPUT"].includes(error.code)) throw error;
              translated = "[unclear]";
            }
          }
          if (translated === "[no dialogue]" && !cue.noise.allowOmit) translated = "[unclear]";
          if(!isEnglishSubtitle(translated))throw Error("A script cue was not translated into English; output was not published.");
          if(!exists())return;
          cue.draft = translated;
          saveJson(checkpoint,data);
        }
        state.done++;this.library.save();
      });
      if (!exists()) return;
      const polishedScenes=scriptGroups(data.cues.map(c=>({id:c.id,english:c.draft,sourceText:c.draft === "[unclear]" ? "" : c.text,noise:c.noise})),{maxItems:12,maxCharacters:4800});
      let completed=0;
      const byId=new Map(data.cues.map(c=>[c.id,c]));
      await inParallel(polishedScenes, parallel, async (scene, i) => {
        if(!exists())return;
        if(!scene.every(l=>byId.get(l.id).polished && isEnglishSubtitle(byId.get(l.id).english))) {
          this.step(state, "polishing");
          const previous=polishedScenes[i-1]?.slice(-2).map(l=>l.english).join(" ") || "";
          const next=polishedScenes[i+1]?.slice(0,2).map(l=>l.english).join(" ") || "";
          let output;
          try {
            output = await this.translator.polishScene(scene, data.storyContext, previous, next, signal);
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
        state.done=data.cues.length+completed;this.library.save();
      });
      if (!exists()) return;
      const embeddedCount=data.cues.filter(c=>c.source === "embedded").length;
      if(embeddedCount!==embedded.segments.length)throw Error("Embedded subtitle coverage is incomplete; output was not published.");
      state.coverage={embedded:embeddedCount,translated:data.cues.filter(c=>isEnglishSubtitle(c.english)).length,total:data.cues.length,omitted:data.cues.filter(c=>c.omitted).length};
      const unclear = data.cues.filter(c => c.english === "[unclear]").length;
      if (unclear) warnings.push(`${unclear} subtitle ${unclear === 1 ? "line is" : "lines are"} marked [unclear] because a translation could not be recovered.`);
      if (data.cues.some(c => c.usedDraft)) warnings.push("Some scenes kept their English translation because the wording pass returned invalid output.");
      const target = path.join(dir,"english.vtt"), text = webvtt(data.cues);
      this.library.room(Buffer.byteLength(text));
      fs.writeFileSync(target+".tmp",text); fs.renameSync(target+".tmp",target);
      fs.writeFileSync(path.join(dir,"english.srt.tmp"),srt(data.cues));
      fs.renameSync(path.join(dir,"english.srt.tmp"),path.join(dir,"english.srt"));
      state.status = "complete";
      state.completedAt = Date.now();
      state.version = subtitleVersion;
      state.contextReset = contextReset;
      delete state.previous;
      delete state.recheck;
    } catch(e) {
      if (exists()) {state.status = "failed"; state.error = e.message;}
    } finally {
      this.endStep(state);
      state.endedAt = Date.now();
      this.active = null;
      this.controller = null;
      this.translating = false;
      if (!signal.aborted && this.library.jobs.includes(job)) {
        if (running.includes(state.status)) {
          state.status = "failed";
          state.error = fs.existsSync(input) ? "Subtitle generation stopped unexpectedly. Retry subtitles."
            : "The video file could not be found. Reconnect its drive and retry, or remove this episode from the queue.";
        }
        const outcome = state.status === "complete" ? ["done", "English subtitles ready"]
          : state.status === noSpeech ? ["info", "No speech found, so no subtitles were made"]
          : ["error", "Subtitles failed"];
        this.log(...outcome, job, {
          startedAt: state.startedAt, ms: state.endedAt - state.startedAt, steps: state.steps,
          ...(state.status === "failed" && { detail: state.error }),
          ...(state.status === "complete" && { lines: state.coverage?.total }),
        });
        delete state.priority;
        if (state.rebuildContext) job.subtitles = this.queued(job, "queued");
      }
      this.library.save();
    }
  }
}
