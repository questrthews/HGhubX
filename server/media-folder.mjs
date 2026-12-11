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
const digest = async file => {
  const hash = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
};
export class MediaFolder {
  constructor(dir,library,env=process.env) {
    this.library=library;
    this.file=path.join(dir,"media-settings.json");
    this.active=null;
    let settings={};
    try {settings=JSON.parse(fs.readFileSync(this.file,"utf8"));} catch(e) {if(e.code!=="ENOENT")throw e;}
    this.root=path.resolve(settings.directory || env.HGHUB_MEDIA_DIR || path.join(dir,"Media"));
    fs.mkdirSync(this.root,{recursive:true});
  }
  settings() {return {directory:this.root,internalDirectory:this.library.dir,automaticSubtitles:true};}
  configure(directory) {
    if(typeof directory!=="string" || !path.isAbsolute(directory.trim()) || directory.length>1000)throw Error("Enter a full local or network folder path.");
    const target=path.resolve(directory.trim());
    if(target===this.library.dir || target.startsWith(this.library.dir+path.sep))throw Error("Choose a media folder outside the internal downloads folder.");
    fs.mkdirSync(target,{recursive:true});
    const probe=path.join(target,".hghubx-write-"+crypto.randomUUID());
    fs.writeFileSync(probe,"",{flag:"wx"});fs.unlinkSync(probe);
    fs.writeFileSync(this.file+".tmp",JSON.stringify({directory:target}));fs.renameSync(this.file+".tmp",this.file);
    this.root=target;
    for(const j of this.library.jobs)delete j.storageError;
    this.library.save();
    return this.settings();
  }
  target(job) {
    const title=safeName(job.title), source=crypto.createHash("sha256").update(job.sourceId || "legacy").digest("hex").slice(0,8);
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
  async tick(subtitleActive) {
    if(this.active)return;
    const job=this.library.jobs.find(j=>j.status==="complete" && j.key!==subtitleActive && !j.storageError &&
      (j.mediaNeedsCleanup || !j.media || path.resolve(j.media.root)!==this.root || (j.subtitles?.status==="complete" && j.exportedSubtitleAt !== (j.subtitles.completedAt || 1))));
    if(!job)return;
    this.active=job.key;job.organizing=true;
    let staged=null;
    try {
      const old=mediaPath(job), input=old || path.join(this.library.dir,job.key,"video.mp4");
      const target=old && path.resolve(job.media.root)===this.root ? old : this.target(job);
      if(input!==target) {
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
        const previous=job.media;
        job.mediaPrevious=previous || null; job.mediaNeedsCleanup=true;
        job.media={root:this.root,relative:path.relative(this.root,target)};
        this.library.save(); // Persist the new canonical path before removing the verified original.
        await this.sidecars(job);
      } else await this.sidecars(job);
      if(job.mediaNeedsCleanup) {
        const previous=job.mediaPrevious ? mediaPath({...job,media:job.mediaPrevious}) : path.join(this.library.dir,job.key,"video.mp4");
        const canonical=mediaPath(job);
        if(previous!==canonical && fs.existsSync(previous)) {
          if(await digest(previous)!==await digest(canonical))throw Error("Original cleanup deferred because file verification failed.");
          await fs.promises.unlink(previous);
          if(job.mediaPrevious)for(const suffix of [".eng.srt",".eng.vtt"]) {
            const sidecar=previous.slice(0,-4)+suffix;
            if(fs.existsSync(sidecar))await fs.promises.unlink(sidecar);
          }
        }
        delete job.mediaNeedsCleanup;delete job.mediaPrevious;
      }
      delete job.storageError;
    } catch(e) {job.storageError=e.message;if(staged && fs.existsSync(staged))await fs.promises.unlink(staged).catch(()=>{});}
    finally {delete job.organizing;this.active=null;this.library.save();}
  }
}
