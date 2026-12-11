"""Local speech transcription; writes timestamps and text, never logs speech."""
import argparse, json, os
p = argparse.ArgumentParser()
p.add_argument("input")
p.add_argument("output")
p.add_argument("--model", default="small")
p.add_argument("--cache", required=True)
a = p.parse_args()
os.environ.setdefault("HF_HOME", a.cache)
os.environ.setdefault("HF_XET_CACHE", os.path.join(a.cache, "xet"))
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
from faster_whisper import WhisperModel
model = WhisperModel(a.model, device="cpu", compute_type="int8", cpu_threads=4, download_root=a.cache)
segments, info = model.transcribe(a.input, vad_filter=True, beam_size=5, condition_on_previous_text=False)
result = {"language": info.language, "segments": []}
for s in segments:
    if s.text.strip():
        result["segments"].append({"start": s.start, "end": s.end, "text": s.text.strip(), "avgLogProbability": s.avg_logprob, "noSpeechProbability": s.no_speech_prob})
        if len(result["segments"]) > 20000:
            raise RuntimeError("Subtitle segment limit exceeded")
with open(a.output + ".tmp", "w", encoding="utf-8") as f:
    json.dump(result, f, ensure_ascii=False)
os.replace(a.output + ".tmp", a.output)
