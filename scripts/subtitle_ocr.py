"""Extract burned-in captions and remove recurring overlays before joining OCR rows."""

import argparse
from collections import defaultdict
import difflib
import json
import os
import re
import unicodedata

SAMPLE_INTERVAL = 0.5
OCR_VERSION = 2


def text_key(text):
    return "".join(c for c in unicodedata.normalize("NFKC", text).casefold() if c.isalnum())


def find_overlays(frames):
    """Track recognizable text across time, regardless of where it appears."""
    tracks = defaultdict(dict)
    for index, (_, rows) in enumerate(frames):
        for y, x, text, score in rows:
            key = text_key(text)
            if (len(key) >= 3 or (len(key) >= 2 and not key.isascii())) and score >= 0.65:
                tracks[key][index] = (x, y, text)

    overlays = {}
    total = len(frames)
    for key, hits in tracks.items():
        if len(hits) * SAMPLE_INTERVAL < 5 or len(hits) / total < 0.25:
            continue
        if len({min(3, index * 4 // total) for index in hits}) < 3:
            continue
        xs, ys, spellings = zip(*hits.values())
        moves = max(xs) - min(xs) >= 0.12 or max(ys) - min(ys) >= 0.12
        persistent = len(hits) * SAMPLE_INTERVAL >= 8 and len(hits) / total >= 0.6
        if moves or (persistent and len(key) >= 3):
            overlays[key] = set(spellings)
    # Some OCR boxes fuse a watermark with the changing caption. Learn repeated
    # edge fragments only if they move and occur alongside several distinct lines.
    fragments = defaultdict(dict)
    for index, (_, rows) in enumerate(frames):
        for y, x, text, score in rows:
            if score < 0.7:
                continue
            parts = re.split(r"[\s|•｜]+", text)
            if len(parts) > 1:
                candidates = [(parts[0], " ".join(parts[1:])), (parts[-1], " ".join(parts[:-1]))]
            else:
                candidates = []
            # OCR often puts no space between Han text in a merged box.
            if re.fullmatch(r"[\u3400-\u9fff]{8,36}", text):
                for length in range(4, min(8, len(text) - 3) + 1):
                    candidates.extend([(text[:length], text[length:]), (text[-length:], text[:-length])])
            for mark, rest in candidates:
                key = text_key(mark)
                if len(key) >= 4 and len(text_key(rest)) >= 3:
                    fragments[key][index] = (x, y, mark, rest)
    for key, hits in fragments.items():
        if len(hits) * SAMPLE_INTERVAL < 6 or len(hits) / total < 0.35:
            continue
        if len({min(3, index * 4 // total) for index in hits}) < 3:
            continue
        xs, ys, spellings, tails = zip(*hits.values())
        if (max(xs) - min(xs) >= 0.2 or max(ys) - min(ys) >= 0.2) and len(set(tails)) >= 5:
            overlays.setdefault(key, set()).update(spellings)
    return overlays


def clean_rows(rows, overlays, patterns):
    cleaned = []
    for y, x, text, score in rows:
        key = text_key(text)
        if key in overlays:
            continue
        # OCR can misread a character as the same logo crosses a busy background.
        if any(
            len(mark) >= 5 and abs(len(mark) - len(key)) <= 1
            and difflib.SequenceMatcher(None, mark, key).ratio() >= 0.88
            for mark in overlays
        ):
            continue
        # When a logo touches dialogue, the OCR detector can return a single box.
        for pattern in patterns:
            text = pattern.sub("", text).strip(" \t|•·｜")
        if text.strip():
            cleaned.append((y, x, text, score))
    return cleaned


def assemble_captions(frames):
    overlays = find_overlays(frames)
    marks = sorted(overlays, key=lambda key: (-len(key), key))
    spellings = {spelling for key in marks
                 if len(key) >= 3 and not any(len(longer) > len(key) and key in longer for longer in marks)
                 for spelling in overlays[key]}
    patterns = [
        re.compile(
            r"^(?:" + re.escape(spelling) + r")" + (r"(?![a-z0-9])" if spelling[-1].isascii() else "")
            + r"|"+ (r"(?<![a-z0-9])" if spelling[0].isascii() else "")
            + r"(?:" + re.escape(spelling) + r")$",
            re.IGNORECASE,
        )
        for spelling in sorted(spellings, key=lambda text: (-len(text), text))
    ]

    segments = []
    active = None
    for t, rows in frames:
        rows = clean_rows(rows, overlays, patterns)
        rows.sort(key=lambda row: (round(row[0] * 25), row[1]))
        text = " ".join(row[2] for row in rows)[:1500]
        if not text:
            active = None
            continue
        score = sum(row[3] for row in rows) / len(rows)
        if (active and t <= active["end"] + 0.15
                and difflib.SequenceMatcher(None, active["text"], text).ratio() >= 0.88):
            active["end"] = t + SAMPLE_INTERVAL
            if score > active["confidence"]:
                active["text"], active["confidence"] = text, score
        else:
            if active:
                active["end"] = min(active["end"], t)
            active = {"start": t, "end": t + SAMPLE_INTERVAL, "text": text, "confidence": score}
            segments.append(active)
            if len(segments) > 20000:
                raise RuntimeError("OCR subtitle limit exceeded")
    return {"version": OCR_VERSION, "sampleInterval": SAMPLE_INTERVAL, "region": "lower 45 percent",
            "overlaysFiltered": len(overlays), "segments": segments}


def sample_rows(source, region=None, seconds=None):
    import av
    import cv2
    from rapidocr import RapidOCR

    engine = RapidOCR()
    frames = []
    next_sample = 0.0
    with av.open(source) as container:
        if not container.streams.video:
            raise RuntimeError("No video track")
        for frame in container.decode(video=0):
            t = frame.time
            if t is None or t < next_sample:
                continue
            if seconds is not None and t >= seconds:
                break
            next_sample = t + SAMPLE_INTERVAL
            if len(frames) >= 100000:
                raise RuntimeError("OCR sample limit exceeded")
            img = frame.to_ndarray(format="bgr24")
            height, width = img.shape[:2]
            if region is None:
                img = img[int(height * 0.55):, :]
            else:
                left, top, right, bottom = region
                img = img[int(height * top / 100):int(height * bottom / 100),
                          int(width * left / 100):int(width * right / 100)]
                if not img.size:
                    raise RuntimeError("Caption crop is empty at the video's resolution")
                width = img.shape[1]
            if width > 1280:
                img = cv2.resize(img, (1280, max(1, round(img.shape[0] * 1280 / width))))
            found = engine(img)
            rows = []
            if found.txts is not None:
                for box, text, score in zip(found.boxes, found.txts, found.scores):
                    text, score = text.strip()[:300], float(score)
                    if score < 0.55 or not text:
                        continue
                    x = float(box[:, 0].mean()) / img.shape[1]
                    if region is not None or 0.15 <= x <= 0.85:
                        y = float(box[:, 1].mean()) / img.shape[0]
                        rows.append((y, x, text, score))
            frames.append((t, sorted(rows, key=lambda row: row[3], reverse=True)[:24]))
    return frames


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("input")
    parser.add_argument("output")
    parser.add_argument("--region", type=float, nargs=4, metavar=("LEFT", "TOP", "RIGHT", "BOTTOM"))
    parser.add_argument("--seconds", type=int)
    args = parser.parse_args()
    if args.region:
        left, top, right, bottom = args.region
        if not (0 <= left < right <= 100 and 0 <= top < bottom <= 100):
            parser.error("region must be a nonempty rectangle within 0–100 percent")
    if args.seconds is not None and args.seconds <= 0:
        parser.error("seconds must be positive")
    result = assemble_captions(sample_rows(args.input, args.region, args.seconds))
    if args.region:
        result["region"] = args.region
    if args.seconds is not None:
        for segment in result["segments"]:
            segment["end"] = min(segment["end"], args.seconds)
    with open(args.output + ".tmp", "w", encoding="utf-8") as output:
        json.dump(result, output, ensure_ascii=False)
    os.replace(args.output + ".tmp", args.output)


if __name__ == "__main__":
    main()
