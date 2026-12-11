// Keep every primary subtitle cue and its timing. Recognition supplies correction evidence.
const overlap = (a,b) => Math.max(0,Math.min(a.end,b.end)-Math.max(a.start,b.start));
const valid = s => Number.isFinite(s?.start) && s.start>=0 && Number.isFinite(s.end) && s.end>s.start && typeof s.text==="string" && s.text.trim();
const items = data => {
  const raw=data.segments || [];
  if(!Array.isArray(raw)||raw.length>20000)throw Error("Invalid subtitle evidence.");
  return raw.filter(valid).map(s=>({start:s.start,end:s.end,text:s.text,...(Number.isFinite(s.confidence)?{confidence:s.confidence}:{})})).sort((a,b)=>a.start-b.start);
};
export function subtitleEvidence(speech,optical,embedded={segments:[]}) {
  const spoken=items(speech), seen=items(optical), existing=items(embedded);
  const primary=existing.length?"embedded":seen.length?"ocr":"whisper";
  const groups={embedded:existing,ocr:seen,whisper:spoken};
  const anchors=groups[primary];
  const cues=anchors.map(s=>({...s,source:primary,embedded:[],ocr:[],whisper:[],[primary]:[s]}));
  for(const kind of ["embedded","ocr","whisper"].filter(k=>k!==primary)) {
    let cursor=0;
    for(const s of groups[kind]) {
      while(cursor<anchors.length && anchors[cursor].end<=s.start)cursor++;
      let matched=false;
      for(let i=cursor;i<anchors.length && anchors[i].start<s.end;i++) {
        if(overlap(anchors[i],s)>0){cues[i][kind].push(s);matched=true;}
      }
      if(!matched)cues.push({...s,source:kind,embedded:[],ocr:[],whisper:[],[kind]:[s]});
    }
  }
  cues.sort((a,b)=>a.start-b.start);
  if(cues.length>40000)throw Error("Combined subtitle cue limit exceeded.");
  return cues.map((c,i)=>({...c,context:{previous:cues[i-1]?.text?.slice(0,300)||"",next:cues[i+1]?.text?.slice(0,300)||""}}));
}
