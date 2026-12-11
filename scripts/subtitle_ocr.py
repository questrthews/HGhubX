"""Extract burned-in subtitle evidence locally without writing video frames."""
import argparse
import difflib
import json
import os
import av
import cv2
from rapidocr import RapidOCR

p = argparse.ArgumentParser()
p.add_argument("input")
p.add_argument("output")
a = p.parse_args()
engine = RapidOCR()
result = {"version": 1, "sampleInterval": 0.5, "region": "lower 45 percent", "segments": []}
active = None
next_sample = 0.0
samples = 0
with av.open(a.input) as container:
    if not container.streams.video:
        raise RuntimeError("No video track")
    for frame in container.decode(video=0):
        t = frame.time
        if t is None or t < next_sample:
            continue
        next_sample = t + 0.5
        samples += 1
        if samples > 100000:
            raise RuntimeError("OCR sample limit exceeded")
        img = frame.to_ndarray(format="bgr24")
        height, width = img.shape[:2]
        img = img[int(height * 0.55):, :]
        if width > 1280:
            img = cv2.resize(img, (1280, max(1, round(img.shape[0] * 1280 / width))))
        found = engine(img)
        rows = []
        if found.txts is not None:
            for box, text, score in zip(found.boxes, found.txts, found.scores):
                if float(score) < 0.55 or not text.strip():
                    continue
                # Ignore marginal logos; subtitles normally span the center.
                center = float(box[:, 0].mean()) / img.shape[1]
                if not 0.15 <= center <= 0.85:
                    continue
                rows.append((float(box[:, 1].mean()), float(box[:, 0].mean()), text.strip(), float(score)))
        rows.sort(key=lambda row: (round(row[0] / 15), row[1]))
        text = " ".join(row[2] for row in rows)[:1500]
        score = sum(row[3] for row in rows) / len(rows) if rows else 0.0
        if not text:
            active = None
            continue
        if active and difflib.SequenceMatcher(None, active["text"], text).ratio() >= 0.88:
            active["end"] = t + 0.5
            if score > active["confidence"]:
                active["text"], active["confidence"] = text, score
        else:
            if active:
                active["end"] = min(active["end"], t)
            active = {"start": t, "end": t + 0.5, "text": text, "confidence": score}
            result["segments"].append(active)
            if len(result["segments"]) > 20000:
                raise RuntimeError("OCR subtitle limit exceeded")
with open(a.output + ".tmp", "w", encoding="utf-8") as f:
    json.dump(result, f, ensure_ascii=False)
os.replace(a.output + ".tmp", a.output)
