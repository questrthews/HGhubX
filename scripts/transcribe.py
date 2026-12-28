"""Local speech transcription; writes timestamps and text, never logs speech."""
import argparse, json, os
from graphics_libraries import add_graphics_libraries
p = argparse.ArgumentParser()
p.add_argument("input")
p.add_argument("output")
p.add_argument("--model", default="small")
p.add_argument("--cache", required=True)
p.add_argument("--device", choices=["auto", "cuda", "cpu"], default="auto")
a = p.parse_args()
os.environ.setdefault("HF_HOME", a.cache)
os.environ.setdefault("HF_XET_CACHE", os.path.join(a.cache, "xet"))
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

# cuDNN ends the whole process when its files are missing, so "auto" only tries the card when they are there.
installed = add_graphics_libraries()
from faster_whisper import WhisperModel


def transcribe(device, compute_type):
    model = WhisperModel(a.model, device=device, compute_type=compute_type, cpu_threads=4, download_root=a.cache)
    segments, info = model.transcribe(a.input, vad_filter=True, beam_size=5, condition_on_previous_text=False)
    result = {"language": info.language, "device": device, "segments": []}
    for s in segments:
        if s.text.strip():
            result["segments"].append({"start": s.start, "end": s.end, "text": s.text.strip(), "avgLogProbability": s.avg_logprob, "noSpeechProbability": s.no_speech_prob})
            if len(result["segments"]) > 20000:
                raise RuntimeError("Subtitle segment limit exceeded")
    return result


result = None
if a.device == "cuda" or (a.device == "auto" and installed):
    try:
        result = transcribe("cuda", "float16")
    except Exception as error:
        if a.device == "cuda":
            raise
        print(f"The graphics card could not be used, so the processor is doing the work: {error}")
if result is None:
    result = transcribe("cpu", "int8")
with open(a.output + ".tmp", "w", encoding="utf-8") as f:
    json.dump(result, f, ensure_ascii=False)
os.replace(a.output + ".tmp", a.output)
