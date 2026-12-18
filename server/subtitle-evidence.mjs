// Keep selectable subtitle timing when available. Otherwise Whisper owns the cue timeline.
const overlap = (a,b) => Math.max(0,Math.min(a.end,b.end)-Math.max(a.start,b.start));
const valid = s => Number.isFinite(s?.start) && s.start>=0 && Number.isFinite(s.end) && s.end>s.start && typeof s.text==="string" && s.text.trim();
const items = data => {
  const raw=data.segments || [];
  if(!Array.isArray(raw)||raw.length>20000)throw Error("Invalid subtitle evidence.");
  return raw.filter(valid).map(s=>({start:s.start,end:s.end,text:s.text,...(Number.isFinite(s.confidence)?{confidence:s.confidence}:{})})).sort((a,b)=>a.start-b.start);
};
const comparable = text => text.normalize("NFKC").toLowerCase().replace(/[\p{P}\s]+/gu, "");

export function subtitleEvidence(speech, optical, embedded = { segments: [] }) {
  const spoken = items(speech);
  const existing = items(embedded);
  const anchors = existing.length ? existing : spoken;
  if (!anchors.length) return [];

  // Compare complete text and require substantial overlap. Never hand raw OCR
  // to the translator, since a caption box may contain an unrelated watermark.
  const captionIntervals = new Map();
  for (const caption of items(optical)) {
    const key = comparable(caption.text);
    if (!key) continue;
    const intervals = captionIntervals.get(key) || [];
    intervals.push(caption);
    captionIntervals.set(key, intervals);
  }

  let speechCursor = 0;
  return anchors.map((anchor, index) => {
    const matches = captionIntervals.get(comparable(anchor.text)) || [];
    const ocrVerified = matches.some(caption =>
      overlap(anchor, caption) * 2 >= Math.min(anchor.end - anchor.start, caption.end - caption.start)
    );
    const whisper = [];
    if (existing.length) {
      while (speechCursor < spoken.length && spoken[speechCursor].end <= anchor.start) speechCursor++;
      for (let i = speechCursor; i < spoken.length && spoken[i].start < anchor.end && whisper.length < 8; i++) {
        if (overlap(anchor, spoken[i]) > 0) whisper.push(spoken[i]);
      }
    }
    return {
      ...anchor,
      source: existing.length ? "embedded" : "whisper",
      whisper,
      ocrVerified,
      context: {
        previous: anchors[index - 1]?.text.slice(0, 300) || "",
        next: anchors[index + 1]?.text.slice(0, 300) || "",
      },
    };
  });
}
