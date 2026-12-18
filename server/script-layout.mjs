// Keep cue IDs/timing stable. Flag suspect recognition without deleting real short dialogue.
export function prepareScript(cues) {
  const knownLetters=new Set(["I","A"]);
  for(const cue of cues)if(cue.text.trim().length>1 && (cue.source !== "ocr" || cue.whisper?.length || cue.embedded?.length)) {
    for(const match of cue.text.matchAll(/\b([A-Za-z])\b/g))knownLetters.add(match[1].toUpperCase());
  }
  return cues.map((cue,index)=>{
    const text=cue.text.trim();
    const reasons=[];
    const urlOnly=/^(?:(?:https?:\/\/|www\.)\S+|(?:[a-z0-9-]+\.)+[a-z]{2,24}(?:\/\S*)?)$/i.test(text);
    if(urlOnly)reasons.push("URL or overlay address");
    else if(/https?:\/\/|www\.|t\.me\/|[a-z0-9-]+\.(?:com|net|org|cn|cc|tv)\b/i.test(text))reasons.push("contains a possible overlay URL; retain if actual dialogue");
    if(/^[a-z]$/i.test(text))reasons.push("isolated letter; may still be a legitimate response or name");
    if(/^(\w+)(?:\s+\1){3,}$/i.test(text) || /^(.)\1{5,}$/u.test(text) || /^[\p{P}\p{S}\s]+$/u.test(text))reasons.push("repeated characters or punctuation fragment");
    if(/^(?:subscribe|follow us|telegram|t\.me\/|www\.|https?:\/\/)/i.test(text))reasons.push("possible branding or overlay");
    const alternate = cue.source === "whisper" ? cue.embedded : cue.whisper;
    const corroborated = Boolean(cue.ocrVerified || alternate?.length || cue.ocr?.length || (cue.source === "ocr" && cue.embedded?.length));
    const fragment=/^[a-z]$/i.test(text) || /^(.)\1{5,}$/u.test(text) || /^[\p{P}\p{S}\s]+$/u.test(text);
    const branding=/^(?:subscribe|follow us|telegram|t\.me\/)/i.test(text);
    const lowConfidenceFragment=cue.source === "ocr" && !corroborated && /^[a-z]$/i.test(text) && Number.isFinite(cue.confidence) && cue.confidence<0.55 && !knownLetters.has(text.toUpperCase());
    if(lowConfidenceFragment)reasons.push("low-confidence isolated OCR letter absent from corroborated script");
    return {...cue,id:index+1,noise:{reasons,source:cue.source,corroborated,allowOmit:!( /^[a-z]$/i.test(text) && knownLetters.has(text.toUpperCase()) ) && !corroborated && (urlOnly || fragment || branding),forceOmit:lowConfidenceFragment || (cue.source === "ocr" && urlOnly && !corroborated && cue.end-cue.start>=8)}};
  });
}
export function scriptGroups(items,{maxItems=12,maxCharacters=4800}={}) {
  const groups=[];let group=[],characters=0;
  for(const item of items) {
    const size=JSON.stringify(item).length;
    if(group.length && (group.length>=maxItems || characters+size>maxCharacters)) {groups.push(group);group=[];characters=0;}
    group.push(item);characters+=size;
  }
  if(group.length)groups.push(group);
  return groups;
}
