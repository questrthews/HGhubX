import { spawn } from "node:child_process";
const textCodecs = new Set(["subrip","srt","ass","ssa","mov_text","webvtt","text","ttml"]);
export const isTextSubtitle = codec => textCodecs.has(codec);
export function parseSrt(text) {
  const time = raw => {
    const m=/^(\d+):(\d{2}):(\d{2})[,.](\d{3})$/.exec(raw.trim());
    return m ? Number(m[1])*3600 + Number(m[2])*60 + Number(m[3]) + Number(m[4])/1000 : NaN;
  };
  const segments=[];
  for(const block of text.replace(/^\uFEFF/,"").replace(/\r/g,"").split(/\n\s*\n/)) {
    const lines=block.split("\n"), i=lines.findIndex(l=>l.includes(" --> "));
    if(i<0)continue;
    const parts=lines[i].split(/\s+-->\s+/), start=time(parts[0]), end=time(parts[1]?.split(/\s/)[0] || "");
    const value=lines.slice(i+1).join("\n").replace(/<[^>]+>/g,"").replace(/\{\\[^}]*\}/g,"").trim();
    if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start||!value)continue;
    segments.push({start,end,text:value});
    if(segments.length>20000)throw Error("Embedded subtitle cue limit exceeded.");
  }
  return segments;
}
function localTool(executable,args,onProcess,signal) {
  return new Promise((resolve,reject)=>{
    if(signal?.aborted)return reject(Error("Cancelled"));
    const child=spawn(executable,args,{windowsHide:true,stdio:["ignore","pipe","ignore"]});
    onProcess?.(child);
    let size=0,parts=[],failure;
    const cancel=()=>{failure=Error("Cancelled");child.kill();};
    signal?.addEventListener("abort",cancel,{once:true});
    const timer=setTimeout(()=>{failure=Error("Embedded subtitle extraction timed out.");child.kill();},120000);
    child.stdout.on("data",b=>{size+=b.length;if(size>16*1024*1024){failure=Error("Embedded subtitles exceed the size limit.");child.kill();}else parts.push(b);});
    child.on("error",()=>{clearTimeout(timer);signal?.removeEventListener("abort",cancel);reject(Error("FFmpeg/FFprobe could not start for embedded subtitle extraction."));});
    child.on("close",code=>{clearTimeout(timer);signal?.removeEventListener("abort",cancel);failure ? reject(failure) : code===0 ? resolve(Buffer.concat(parts).toString("utf8")) : reject(Error("Could not extract embedded subtitles."));});
  });
}
// Whether there is any sound to transcribe, and the length in seconds (0 when unknown).
export async function probeMedia(input,{ffprobe="ffprobe",onProcess,signal}={}) {
  const raw=await localTool(ffprobe,["-v","error","-protocol_whitelist","file,crypto,data","-show_entries","format=duration:stream=codec_type","-of","json",input],onProcess,signal);
  const data=JSON.parse(raw);
  return {audio:(data.streams || []).some(s=>s.codec_type==="audio"),duration:Number(data.format?.duration) || 0};
}
export async function extractEmbedded(input,{ffmpeg="ffmpeg",ffprobe="ffprobe",onProcess,signal}={}) {
  const raw=await localTool(ffprobe,["-v","error","-protocol_whitelist","file,crypto,data","-select_streams","s","-show_entries","stream=index,codec_name:stream_tags=language,title:stream_disposition=default","-of","json",input],onProcess,signal);
  const streams=JSON.parse(raw).streams || [];
  if(streams.length>32)throw Error("Too many embedded subtitle tracks.");
  const tracks=[];
  for(const stream of streams.filter(s=>isTextSubtitle(s.codec_name))) {
    const text=await localTool(ffmpeg,["-nostdin","-v","error","-protocol_whitelist","file,crypto,data","-i",input,"-map",`0:${stream.index}`,"-f","srt","pipe:1"],onProcess,signal);
    tracks.push({index:stream.index,language:stream.tags?.language || "und",default:!!stream.disposition?.default,segments:parseSrt(text)});
  }
  // Choose the most complete track; prefer the default on a tie. Translate every cue, including mixed-language tracks.
  tracks.sort((a,b)=>b.segments.length-a.segments.length || Number(b.default)-Number(a.default));
  return {version:1,segments:tracks[0]?.segments || [],selectedTrack:tracks[0]?.index,tracks,unsupportedTracks:streams.filter(s=>!isTextSubtitle(s.codec_name)).length};
}
