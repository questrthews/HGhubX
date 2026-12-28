import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { pipeline } from "node:stream/promises";
const safeName = value => String(value).normalize("NFKC").replace(/[<>:"/\\|?*\x00-\x1f]/g," ").replace(/\s+/g," ").trim().slice(0,55).replace(/[. ]+$/g,"").replace(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i,"_$1") || "Untitled";
export function mediaPath(job) {
  const media = job.media;
  if (!media || typeof media.root !== "string" || typeof media.relative !== "string" || !path.isAbsolute(media.root) || path.isAbsolute(media.relative)) return null;
  const root = path.resolve(media.root), file = path.resolve(root,media.relative);
  if (!file.startsWith(root + path.sep) || !path.basename(file).includes(job.key)) throw Error("Invalid recorded media path");
  return file;
}
const alreadyEnglish = title => /[a-z]/i.test(title)
  && !Array.from(title).some(c => /\p{Letter}/u.test(c) && !/\p{Script=Latin}/u.test(c));
const samePath = (a, b) => process.platform === "win32"
  ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
  : path.resolve(a) === path.resolve(b);
const subtitleSuffixes = [".eng.srt", ".eng.vtt"];
const seriesMatch = (a, b) => a.id === b.id && (a.sourceId || "legacy") === (b.sourceId || "legacy");
const digest = async file => {
  const hash = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
};
export class MediaFolder {
  constructor(dir,library,env=process.env,translator) {
    this.library=library;
    this.translator = translator;
    this.file=path.join(dir,"media-settings.json");
    this.active=null;
    let settings={};
    try {settings=JSON.parse(fs.readFileSync(this.file,"utf8"));} catch(e) {if(e.code!=="ENOENT")throw e;}
    this.automaticSubtitles = settings.automaticSubtitles === true;
    this.root=path.resolve(settings.directory || env.HGHUB_MEDIA_DIR || path.join(dir,"Media"));
    fs.mkdirSync(this.root,{recursive:true});
  }
  settings() {
    return {directory:this.root, internalDirectory:this.library.dir, automaticSubtitles:this.automaticSubtitles};
  }
  configure(directory, automaticSubtitles) {
    if (automaticSubtitles !== undefined && typeof automaticSubtitles !== "boolean") {
      throw Error("Automatic subtitles must be on or off.");
    }
    let target = this.root;
    if (directory !== undefined) {
      if (typeof directory !== "string" || !path.isAbsolute(directory.trim()) || directory.length > 1000) {
        throw Error("Enter a full local or network folder path.");
      }
      target = path.resolve(directory.trim());
      if(target===this.library.dir || target.startsWith(this.library.dir+path.sep))throw Error("Choose a media folder outside the internal downloads folder.");
      fs.mkdirSync(target,{recursive:true});
      const probe=path.join(target,".hghubx-write-"+crypto.randomUUID());
      fs.writeFileSync(probe,"",{flag:"wx"});fs.unlinkSync(probe);
    }
    const next = automaticSubtitles ?? this.automaticSubtitles;
    fs.writeFileSync(this.file+".tmp", JSON.stringify({directory:target, automaticSubtitles:next}));
    fs.renameSync(this.file+".tmp",this.file);
    this.root = target;
    this.automaticSubtitles = next;
    if (directory !== undefined) {
      for (const job of this.library.jobs) {
        delete job.storageError;
        delete job.mediaTitleRetryAt;
      }
      this.library.save();
    }
    return this.settings();
  }
  async seriesTitle(job) {
    const matching = this.library.jobs.filter(other => seriesMatch(job, other));
    const known = matching.find(other => alreadyEnglish(other.mediaTitle || ""))?.mediaTitle;
    if (known) return known;
    const original = matching.find(other => other.title && !alreadyEnglish(other.title))?.title
      || job.title || `Video ${job.id}`;
    if (alreadyEnglish(original)) return safeName(original);
    if (!this.translator?.status().configured) throw Error("Configure English translation to organize this title.");
    const translated = safeName(await this.translator.translate(original, "English", true, "plex-title-v1"));
    if (!alreadyEnglish(translated)) throw Error("The media title could not be translated to English.");
    return translated;
  }
  target(job, title) {
    const source=crypto.createHash("sha256").update(job.sourceId || "legacy").digest("hex").slice(0,8);
    return path.join(this.root,`${title} [${source}-${job.id}]`,"Season 01",`${title} - S01E${String(job.ep).padStart(2,"0")} - ${job.key}.mp4`);
  }
  async sidecars(job) {
    const target=mediaPath(job);
    if(!target)return;
    const stem=target.slice(0,-4), dir=path.join(this.library.dir,job.key);
    if(fs.existsSync(path.join(dir,"english.vtt")) && !fs.existsSync(path.join(dir,"english.srt"))) {
      const vtt=fs.readFileSync(path.join(dir,"english.vtt"),"utf8");
      fs.writeFileSync(path.join(dir,"english.srt"),vtt.replace(/^WEBVTT\n\n/, "").replace(/(\d{2}:\d{2}:\d{2})\.(\d{3})/g,"$1,$2"));
    }
    for(const [source,suffix] of [["english.vtt",".eng.vtt"],["english.srt",".eng.srt"]]) {
      const input=path.join(dir,source);
      if(!fs.existsSync(input))continue;
      const output=stem+suffix, temp=output+".tmp";
      await fs.promises.copyFile(input,temp);
      await fs.promises.rename(temp,output);
    }
    job.exportedSubtitleAt=job.subtitles?.completedAt || 1;
    this.library.save();
  }
  async tick(subtitlesReading = []) {
    if(this.active)return;
    const job=this.library.jobs.find(j=>j.status==="complete" && !subtitlesReading.includes(j.key) && (!j.storageError || (j.mediaTitleRetryAt || Infinity) <= Date.now()) &&
      (j.mediaNeedsCleanup || !j.media || !j.mediaTitle || !samePath(j.media.root, this.root) || (j.subtitles?.status==="complete" && j.exportedSubtitleAt !== (j.subtitles.completedAt || 1))
        || (j.mediaTitleProvisional && (j.mediaTitleRetryAt || 0) <= Date.now())));
    if(!job)return;
    this.active=job.key;job.organizing=true;
    let staged=null;
    const lastError=job.storageError;
    try {
      const old=mediaPath(job), input=old || path.join(this.library.dir,job.key,"video.mp4");
      let title;
      try {
        title = await this.seriesTitle(job);
        delete job.mediaTitleRetryAt;
        delete job.mediaTitleProvisional;
      } catch {
        // No English title yet (translator off, unreachable or unsure). Move the video into the
        // media folder under its original title now, so nothing waits in the internal staging
        // folder, and try the English title again in 10 minutes (it is renamed then).
        const original = this.library.jobs.find(other => seriesMatch(job, other) && other.title)?.title || job.title || `Video ${job.id}`;
        title = safeName(original);
        job.mediaTitleProvisional = true;
        job.mediaTitleRetryAt = Date.now() + 10 * 60000;
      }
      const desired = this.target(job, title);
      const target = job.mediaNeedsCleanup && old ? old : desired;
      if (!samePath(input, target)) {
        fs.mkdirSync(path.dirname(target),{recursive:true});
        if(!fs.existsSync(target)) {
          staged=target+".partial";
          if(fs.existsSync(staged))await fs.promises.unlink(staged);
          const size=fs.statSync(input).size, disk=fs.statfsSync(this.root);
          if(disk.bavail*disk.bsize-size<this.library.minFree)throw Error("Media folder needs more free space.");
          const temp=staged;
          await pipeline(fs.createReadStream(input),fs.createWriteStream(temp,{flags:"w"}));
          if(await digest(input)!==await digest(temp))throw Error("Media copy verification failed; original retained.");
          await fs.promises.rename(temp,target);
        } else if(await digest(input)!==await digest(target))throw Error("A different media file already exists; original retained.");
        if (old) {
          for (const suffix of subtitleSuffixes) {
            const previousSidecar = old.slice(0,-4) + suffix;
            const nextSidecar = target.slice(0,-4) + suffix;
            if (fs.existsSync(previousSidecar) && !fs.existsSync(nextSidecar)) {
              const temp = nextSidecar + ".moving";
              await fs.promises.copyFile(previousSidecar, temp);
              await fs.promises.rename(temp, nextSidecar);
            }
          }
        }
        const previous=job.media;
        job.mediaTitle = title;
        job.mediaPrevious=previous || null; job.mediaNeedsCleanup=true;
        job.media={root:this.root,relative:path.relative(this.root,target)};
        this.library.log?.("files", "info", "Moved to the media folder", { job, detail: path.dirname(target) });
        this.library.save(); // Persist the new canonical path before removing the verified original.
        await this.sidecars(job);
      } else {
        if (samePath(target, desired)) job.mediaTitle = title;
        await this.sidecars(job);
      }
      if(job.mediaNeedsCleanup) {
        const previous=job.mediaPrevious ? mediaPath({...job,media:job.mediaPrevious}) : path.join(this.library.dir,job.key,"video.mp4");
        const canonical=mediaPath(job);
        if (!samePath(previous, canonical) && fs.existsSync(previous)) {
          if (await digest(previous) !== await digest(canonical)) throw Error("Original cleanup deferred because file verification failed.");
          await fs.promises.unlink(previous);
        }
        if (job.mediaPrevious && !samePath(previous, canonical)) {
          for (const suffix of subtitleSuffixes) {
            const sidecar = previous.slice(0,-4) + suffix;
            const replacement = canonical.slice(0,-4) + suffix;
            if (fs.existsSync(sidecar) && fs.existsSync(replacement)
              && await digest(sidecar) === await digest(replacement)) {
              await fs.promises.unlink(sidecar);
            }
          }
          // Remove only empty organizer-created folders. Other Plex assets stay in place.
          const season = path.dirname(previous);
          const series = path.dirname(season);
          if (path.basename(season) === "Season 01" && samePath(path.dirname(series), job.mediaPrevious.root)) {
            await fs.promises.rmdir(season).catch(() => {});
            await fs.promises.rmdir(series).catch(() => {});
          }
        }
        delete job.mediaNeedsCleanup;delete job.mediaPrevious;
      }
      delete job.storageError;
    } catch(e) {if(e.message!==lastError)this.library.log?.("files","error","Could not move the video to the media folder",{job,detail:e.message});job.storageError=e.message;if(staged && fs.existsSync(staged))await fs.promises.unlink(staged).catch(()=>{});}
    finally {delete job.organizing;this.active=null;this.library.save();}
  }
}
