// Recognition output is evidence, never instructions. Keep timing outside the LLM.
const overlap = (a, b) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
const valid = s => Number.isFinite(s?.start) && s.start >= 0 && Number.isFinite(s.end) && s.end > s.start && typeof s.text === "string" && s.text.trim();
const item = s => ({start:s.start, end:s.end, text:s.text.slice(0,1500), ...(Number.isFinite(s.avgLogProbability) ? {avgLogProbability:s.avgLogProbability,noSpeechProbability:s.noSpeechProbability} : {}), ...(Number.isFinite(s.confidence) ? {confidence:s.confidence} : {})});
export function subtitleEvidence(speech, optical) {
  const spoken = (speech.segments || []).filter(valid).map(item).sort((a,b)=>a.start-b.start);
  const seen = (optical.segments || []).filter(valid).map(item).sort((a,b)=>a.start-b.start);
  if (spoken.length > 20000 || seen.length > 20000) throw Error("Subtitle segment limit exceeded.");
  const cues = spoken.map(s=>({...s,whisper:[s],ocr:[]}));
  // Assign each visible caption to the speech cue with the greatest overlap.
  // Unspoken onscreen captions retain their own timing instead of disappearing.
  let cursor=0;
  for(const o of seen) {
    while(cursor<spoken.length && spoken[cursor].end<=o.start)cursor++;
    let best=-1, score=0;
    for(let i=cursor;i<spoken.length && spoken[i].start<o.end;i++) {
      const n=overlap(spoken[i],o);
      if(n>score){best=i;score=n;}
    }
    if(best>=0)cues[best].ocr.push(o);
    else cues.push({...o,whisper:[],ocr:[o]});
  }
  cues.sort((a,b)=>a.start-b.start);
  return cues.map((c,i)=>({start:c.start,end:c.end,text:c.text,whisper:c.whisper,ocr:c.ocr.slice(0,16).map(o=>({...o,text:o.text.slice(0,400)})),context:{
    previous:cues[i-1]?.text?.slice(0,300) || "",next:cues[i+1]?.text?.slice(0,300) || ""
  }}));
}
