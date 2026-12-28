import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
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
    const batch={key:crypto.randomUUID(),sourceId,ids,convertToHevc,cursor:0,episodes:[],next:0,queued:0,skipped:0,errors:[],status:"queued"};
    this.items=this.items.filter(b=>["queued","waiting-source"].includes(b.status)).concat(this.items.filter(b=>!["queued","waiting-source"].includes(b.status)).slice(-20)).concat(batch);
    this.save();return batch;
  }
  stop(key) {const b=this.items.find(x=>x.key===key);if(!b)throw Error("Batch not found");b.status="stopped";this.save();}
  async tick() {
    if(this.busy)return; this.busy=true;
    try {
      const sources=await this.catalog({action:"sources"});
      for(const b of this.items) if(["queued","waiting-source"].includes(b.status)) b.status=sources.backgroundDownloads || b.sourceId===sources.activeSourceId?"queued":"waiting-source";
      const b=this.items.find(b=>b.status==="queued");
      if(!b || this.library.jobs.filter(j=>j.status==="queued").length>=80)return;
      if(!b.episodes.length) {
        try {
          const d=await this.catalog({action:"detail",id:b.ids[b.cursor],sourceId:b.sourceId,...(sources.backgroundDownloads && {background:true})});
          if(b.status!=="queued")return;
          if(!Array.isArray(d.episodes) || !d.episodes.length)throw Error("No episode list available");
          b.episodes=[...new Set(d.episodes.map(e=>e.ep_num))].filter(ep=>Number.isSafeInteger(ep)&&ep>0&&ep<=100000);
          if(!b.episodes.length)throw Error("No valid episodes available");
          b.title=String(d.title||"Video "+b.ids[b.cursor]); b.next=0;
        } catch {b.errors.push({id:b.ids[b.cursor],error:"Could not read episode details. Requeue this title to retry."});b.cursor++;}
      }
      // An older Windows app reads only the active source. Recheck, so a different source is never attached.
      if(!sources.backgroundDownloads && (await this.catalog({action:"sources"})).activeSourceId!==b.sourceId)return;
      for(let n=0;n<20 && b.next<b.episodes.length;n++) {
        if(b.status!=="queued")break;
        try {
          const count=this.library.jobs.length;
          this.library.add({id:b.ids[b.cursor],ep:b.episodes[b.next],title:b.title,sourceId:b.sourceId,quality:"auto",convertToHevc:b.convertToHevc});
          if(count===this.library.jobs.length)b.skipped++;else b.queued++;
          b.next++;this.save();
        } catch(e) {b.error=e.message;return;}
      }
      delete b.error;
      if(b.episodes.length && b.next>=b.episodes.length) {b.cursor++;b.episodes=[];b.next=0;}
      if(b.cursor>=b.ids.length)b.status=b.errors.length?"complete-with-errors":"complete";
      this.save();
    } finally {this.busy=false;}
  }
}
