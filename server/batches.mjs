import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
const open=b=>["queued","waiting-source"].includes(b.status);
export class Batches {
  constructor(dir,library,catalog) {
    this.file=path.join(dir,"download-batches.json"); this.library=library; this.catalog=catalog; this.busy=false;
    try {this.items=JSON.parse(fs.readFileSync(this.file,"utf8"));} catch {this.items=[];}
  }
  save() {fs.writeFileSync(this.file+".tmp",JSON.stringify(this.items));fs.renameSync(this.file+".tmp",this.file);}
  add(ids,sourceId,convertToHevc) {
    if (!Array.isArray(ids) || !ids.length || ids.length>1000 || ids.some(id=>!Number.isSafeInteger(id)||id<1)) throw Error("Choose between 1 and 1000 saved titles.");
    ids=[...new Set(ids)];
    const existing=this.items.find(b=>b.sourceId===sourceId && ["queued","waiting-source"].includes(b.status) && JSON.stringify(b.ids)===JSON.stringify(ids));
    if(existing)return existing;
    if(this.items.filter(b=>["queued","waiting-source"].includes(b.status)).length>=10)throw Error("Finish or stop an existing batch first.");
    const batch={key:crypto.randomUUID(),sourceId,ids,convertToHevc,cursor:0,episodes:[],next:0,queued:0,skipped:0,errors:[],status:"queued",created:Date.now()};
    this.items=this.items.filter(b=>["queued","waiting-source"].includes(b.status)).concat(this.items.filter(b=>!["queued","waiting-source"].includes(b.status)).slice(-20)).concat(batch);
    this.save();this.log("info",ids.length===1?"Whole series added to the batch queue":`${ids.length} saved titles added to the batch queue`,batch);return batch;
  }
  log(level,text,b,more) {this.library.log?.("batches",level,text,{sourceId:b.sourceId,...more});}
  find(key) {const b=this.items.find(x=>x.key===key);if(!b)throw Error("Batch not found");return b;}
  // These return whether anything changed.
  stop(key) {
    const b=this.find(key);
    if(!open(b))return false;
    b.status="stopped";b.ended=Date.now();this.save();this.log("info","Batch stopped",b);return true;
  }
  stopAll() {for(const b of this.items.filter(open))this.stop(b.key);}
  resume(key) {
    const b=this.find(key);
    if(b.status!=="stopped" || b.cursor>=b.ids.length)return false;
    b.status="queued";delete b.ended;delete b.error;this.save();this.log("info","Batch continued",b);return true;
  }
  next(key) {
    const b=this.find(key);
    if(!open(b))return false;
    this.items=[b,...this.items.filter(x=>x!==b)];this.save();return true;
  }
  // Reads the titles that failed once more, as a new batch.
  retry(key) {
    const b=this.find(key);
    if(open(b) || !b.errors.length)return false;
    this.add(b.errors.map(e=>e.id),b.sourceId,b.convertToHevc);b.errors=[];
    if(b.status==="complete-with-errors")b.status="complete";
    this.save();return true;
  }
  remove(key) {
    const b=this.find(key);
    if(open(b))this.stop(key);
    this.items=this.items.filter(x=>x!==b);this.save();return true;
  }
  // Leaves out a show whose downloads were cancelled, if a batch hasn't finished adding it.
  skip({sourceId,id}) {
    for(const b of this.items) {
      if(b.sourceId!==sourceId || !(open(b) || b.status==="stopped"))continue;
      const i=b.ids.indexOf(id,b.cursor);
      if(i<0)continue;
      b.ids.splice(i,1);
      if(i===b.cursor) {b.episodes=[];b.next=0;delete b.title;}
      if(b.cursor>=b.ids.length)this.finish(b);
    }
    this.save();
  }
  finish(b) {
    b.status=b.errors.length?"complete-with-errors":"complete";b.ended=Date.now();
    this.log(b.errors.length?"error":"done",`Batch finished: ${b.queued} episodes queued${b.skipped?`, ${b.skipped} already there`:""}${b.errors.length?`, ${b.errors.length} titles could not be read`:""}`,b);
  }
  async tick() {
    if(this.busy)return; this.busy=true;
    try {
      const sources=await this.catalog({action:"sources"});
      for(const b of this.items) if(["queued","waiting-source"].includes(b.status)) b.status=sources.backgroundDownloads || b.sourceId===sources.activeSourceId?"queued":"waiting-source";
      const b=this.items.find(b=>b.status==="queued");
      if(!b || this.library.jobs.filter(j=>j.status==="queued").length>=80)return;
      const id=b.ids[b.cursor];
      if(!b.episodes.length) {
        try {
          const d=await this.catalog({action:"detail",id,sourceId:b.sourceId,...(sources.backgroundDownloads && {background:true})});
          if(b.status!=="queued" || b.ids[b.cursor]!==id)return;
          if(!Array.isArray(d.episodes) || !d.episodes.length)throw Error("No episode list available");
          b.episodes=[...new Set(d.episodes.map(e=>e.ep_num))].filter(ep=>Number.isSafeInteger(ep)&&ep>0&&ep<=100000);
          if(!b.episodes.length)throw Error("No valid episodes available");
          b.title=String(d.title||"Video "+id); b.next=0;
        } catch(e) {
          if(b.status!=="queued" || b.ids[b.cursor]!==id)return;
          b.errors.push({id,error:"Could not read episode details. Requeue this title to retry."});b.cursor++;
          this.log("error","Could not read a title's episodes",b,{title:`Video ${id}`,detail:e?.message});
        }
      }
      // An older Windows app reads only the active source. Recheck, so a different source is never attached.
      if(!sources.backgroundDownloads && (await this.catalog({action:"sources"})).activeSourceId!==b.sourceId)return;
      if(b.status!=="queued" || (b.episodes.length && b.ids[b.cursor]!==id))return;
      const before=b.queued,{title}=b;
      const logAdded=()=>{if(b.queued>before)this.log("info",`${b.queued-before} episode${b.queued-before===1?"":"s"} added to the download queue`,b,{title});};
      for(let n=0;n<20 && b.next<b.episodes.length;n++) {
        if(b.status!=="queued")break;
        try {
          const count=this.library.jobs.length;
          this.library.add({id:b.ids[b.cursor],ep:b.episodes[b.next],title:b.title,sourceId:b.sourceId,quality:"auto",convertToHevc:b.convertToHevc});
          if(count===this.library.jobs.length)b.skipped++;else b.queued++;
          b.next++;this.save();
        } catch(e) {logAdded();if(b.error!==e.message)this.log("error","Batch is waiting",b,{title,detail:e.message});b.error=e.message;return;}
      }
      logAdded();
      delete b.error;
      if(b.episodes.length && b.next>=b.episodes.length) {b.cursor++;b.episodes=[];b.next=0;}
      if(b.cursor>=b.ids.length)this.finish(b);
      this.save();
    } finally {this.busy=false;}
  }
}
