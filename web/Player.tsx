import React, { useEffect, useRef, useState } from "react";
import Hls from "hls.js";

const time = (seconds: number) => {
  const value = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  return `${value >= 3600 ? Math.floor(value / 3600) + ":" : ""}${String(Math.floor(value / 60) % 60).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
};
type Drag = {
  id: number; x: number; y: number; lastX: number; width: number;
  origin: number; target: number; playing: boolean; active: boolean; absolute: boolean;
};

export default function Player({ url, subtitles, sourceId = url.startsWith("/offline/") ? "offline" : "stream", onProgress, start = 0,
  autoPlay = false, onPrepareNext, onEnded, onRefreshSource }: {
  subtitles?: string; url: string; sourceId?: string; onProgress?: (t: number, dur: number) => void; start?: number;
  autoPlay?: boolean; onPrepareNext?: () => void; onEnded?: () => void;
  onRefreshSource?: (reason: "network" | "media") => Promise<string>;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const englishTrack = useRef<HTMLTrackElement>(null);
  const wrapper = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const lastSeek = useRef(0);
  const lastProgress = useRef(0);
  const progress = useRef(onProgress);
  progress.current = onProgress;
  const callbacks = useRef({ onPrepareNext, onEnded, onRefreshSource });
  callbacks.current = { onPrepareNext, onEnded, onRefreshSource };
  const intention = useRef(false);
  const recoveryBusy = useRef(false);
  const loadingSource = useRef(false);
  const recover = useRef<(reason: "network" | "media", manual?: boolean) => void>(() => {});
  const hlsRef = useRef<Hls | null>(null);
  const override = useRef<string | null>(null);
  const previousProp = useRef("");
  const budget = useRef({ id: "", refreshes: 0, media: 0 });
  const prepared = useRef(false);
  const transition = useRef<{ id: string; time: number; playing: boolean } | null>(null);
  const restore = useRef({ time: 0, playing: false });
  const events = useRef<{ event: string; at: number; position: number }[]>([]);
  const [revision, setRevision] = useState(0);
  const [recovering, setRecovering] = useState(false);
  const [error, setError] = useState("");
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [captions, setCaptions] = useState(true);
  useEffect(() => {
    const video=ref.current;
    if(!video || !subtitles)return;
    const apply=()=>{
      for(const track of Array.from(video.textTracks))track.mode="disabled";
      if(englishTrack.current?.track)englishTrack.current.track.mode=captions ? "showing" : "disabled";
    };
    const element=englishTrack.current;
    apply();
    video.textTracks.addEventListener("addtrack",apply);
    element?.addEventListener("load",apply);
    return ()=>{video.textTracks.removeEventListener("addtrack",apply);element?.removeEventListener("load",apply);};
  },[subtitles,captions]);
  const [preview, setPreview] = useState<{ target: number; precision: number } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  function bound(value: number) {
    const video = ref.current;
    if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return 0;
    const target = Math.max(0, Math.min(value, Math.max(0, video.duration - 0.05)));
    const ranges = video.seekable;
    if (!ranges.length) return target;
    let nearest = ranges.start(0);
    for (let i = 0; i < ranges.length; i++) {
      const from = ranges.start(i), to = Math.max(from, ranges.end(i) - 0.05);
      if (target >= from && target <= to) return target;
      for (const edge of [from, to]) if (Math.abs(edge - target) < Math.abs(nearest - target)) nearest = edge;
    }
    return nearest;
  }
  function seek(value: number, final = false) {
    const video = ref.current;
    if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return;
    const target = bound(value);
    setPosition(target);
    // Preview locally while limiting remote range/segment requests during a drag.
    if (final || performance.now() - lastSeek.current >= 100) {
      video.currentTime = target;
      lastSeek.current = performance.now();
    }
    if (final) progress.current?.(target, video.duration);
  }
  function resume() {
    intention.current = true;
    ref.current?.play().catch((failure) => {
      // A later pause, seek or source cleanup can intentionally interrupt play().
      if (failure.name !== "AbortError") setError("Tap Play to resume playback.");
    });
  }
  function toggle() {
    const video = ref.current;
    if (!video) return;
    if (intention.current && recoveryBusy.current) { intention.current = false; video.pause(); setPlaying(false); }
    else if (video.paused) resume(); else { intention.current = false; video.pause(); }
  }
  function begin(event: React.PointerEvent<HTMLElement>, absolute = false) {
    const video = ref.current;
    if (drag.current && drag.current.id !== event.pointerId) {
      finish(true);
      return;
    }
    if (!event.isPrimary || event.button !== 0 || !video || !Number.isFinite(video.duration) || video.duration < 1) return;
    const rect = event.currentTarget.getBoundingClientRect();
    drag.current = {
      id: event.pointerId, x: event.clientX, y: event.clientY, lastX: event.clientX,
      width: rect.width, origin: video.currentTime, target: video.currentTime,
      playing: !video.paused, active: absolute, absolute,
    };
    if (absolute) {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      video.pause();
      const target = bound((event.clientX - rect.left) / rect.width * video.duration);
      drag.current.target = target;
      setPreview({ target, precision: 1 });
      seek(target);
    }
  }
  function move(event: React.PointerEvent<HTMLElement>) {
    const value = drag.current, video = ref.current;
    if (!value || value.id !== event.pointerId || !video) return;
    if (!value.active) {
      const dx = Math.abs(event.clientX - value.x), dy = Math.abs(event.clientY - value.y);
      if (dy > 8 && dy > dx) { drag.current = null; return; }
      if (dx < 8) return;
      value.active = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      video.pause();
    }
    event.preventDefault();
    const distance = Math.abs(event.clientY - value.y);
    const precision = distance > 180 ? 0.02 : distance > 110 ? 0.1 : distance > 55 ? 0.25 : 1;
    if (value.absolute) {
      // A direct timeline drag maps to the whole film; moving away enables fine adjustment.
      const rect = event.currentTarget.getBoundingClientRect();
      value.target = precision === 1
        ? bound((event.clientX - rect.left) / rect.width * video.duration)
        : bound(value.target + (event.clientX - value.lastX) / value.width * video.duration * precision);
    } else {
      value.target = bound(value.target + (event.clientX - value.lastX) / value.width * video.duration * precision);
    }
    value.lastX = event.clientX;
    setPreview({ target: value.target, precision });
    seek(value.target);
  }
  function finish(cancelled: boolean) {
    const value = drag.current;
    drag.current = null;
    setPreview(null);
    if (!value?.active) return;
    seek(cancelled ? value.origin : value.target, true);
    if (value.playing) resume();
  }
  function end(event: React.PointerEvent<HTMLElement>, cancelled = false) {
    const value = drag.current;
    if (!value || value.id !== event.pointerId) return;
    const tap = !value.active && !cancelled;
    finish(cancelled);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (tap) toggle();
  }
  async function toggleFullscreen() {
    if (document.fullscreenElement === wrapper.current) { await document.exitFullscreen(); return; }
    if (expanded) { setExpanded(false); return; }
    try {
      if (!wrapper.current?.requestFullscreen) throw Error("Fullscreen unavailable");
      await wrapper.current.requestFullscreen();
    } catch { setExpanded(true); }
  }
  const seekable = Number.isFinite(duration) && duration >= 1;
  function prepareNext() {
    const video = ref.current;
    if (video && document.visibilityState !== "hidden" && !prepared.current && !video.paused && Number.isFinite(video.duration) && video.duration - video.currentTime <= 30) {
      prepared.current = true; callbacks.current.onPrepareNext?.();
    }
  }
  useEffect(() => {
    const video = ref.current!;
    let hls: Hls | undefined;
    let disposed = false;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const saveProgress = progress.current;
    const propKey = `${sourceId}|${url}`;
    if (previousProp.current !== propKey) { override.current = null; previousProp.current = propKey; }
    const source = override.current || url;
    loadingSource.current = true;
    recoveryBusy.current = false;
    setRecovering(false);
    if (budget.current.id !== sourceId) {
      budget.current = { id: sourceId, refreshes: 0, media: 0 };
      prepared.current = false; events.current = [];
      lastProgress.current = 0;
    }
    restore.current = transition.current?.id === sourceId
      ? { time: transition.current.time, playing: transition.current.playing }
      : { time: start, playing: autoPlay };
    intention.current = restore.current.playing;
    const record = (event: string) => {
      events.current = [...events.current.slice(-23), { event, at: Date.now(), position: video.currentTime }];
    };
    const reload = () => {
      record("source-reload");
      setRevision((value) => value + 1);
    };
    const fail = async (reason: "network" | "media", manual = false) => {
      if (disposed || recoveryBusy.current && !manual) return;
      if (manual) budget.current = { id: sourceId, refreshes: 0, media: 1 };
      record(reason === "media" ? "media-error" : "network-error");
      if (source.startsWith("/offline/")) {
        if (manual) { recoveryBusy.current = true; setRecovering(true); reload(); }
        else setError("Playback stopped. Retry to reload this local file without losing your place.");
        return;
      }
      if (reason === "media" && hls && budget.current.media < 1 && !manual) {
        budget.current.media++;
        restore.current = { time: video.currentTime, playing: intention.current };
        recoveryBusy.current = true; setRecovering(true);
        record("decoder-recovery"); hls.recoverMediaError();
        const timer = setTimeout(() => {
          if (!disposed && recoveryBusy.current) { recoveryBusy.current = false; void fail("media"); }
        }, 5000);
        timers.add(timer);
        return;
      }
      if (budget.current.refreshes >= 2 || !callbacks.current.onRefreshSource) {
        recoveryBusy.current = false; setRecovering(false);
        setError("This episode still cannot play. Retry, or try another episode.");
        return;
      }
      budget.current.refreshes++;
      recoveryBusy.current = true; setRecovering(true); setError("");
      try {
        const next = await callbacks.current.onRefreshSource(reason);
        if (disposed) return;
        override.current = next;
        record("source-refreshed"); reload();
      } catch {
        if (!disposed) {
          recoveryBusy.current = false; setRecovering(false);
          setError("Could not reconnect. Your position is saved. Retry when the connection is available.");
        }
      }
    };
    recover.current = (reason, manual) => { void fail(reason, manual); };
    drag.current = null;
    setPreview(null); setError(""); setPosition(0); setDuration(0);
    if (source.startsWith("/offline/")) video.src = source;
    else if (video.canPlayType("application/vnd.apple.mpegurl")) video.src = `/media?u=${encodeURIComponent(source)}`;
    else if (Hls.isSupported()) {
      hls = new Hls({ enableWorker: true, interstitialsController: undefined,
        contentSteeringController: undefined, enableInterstitialPlayback: false });
      hlsRef.current = hls;
      hls.loadSource(`/media?u=${encodeURIComponent(source)}`);
      hls.attachMedia(video);
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (data.fatal) void fail(data.type === Hls.ErrorTypes.MEDIA_ERROR ? "media" : "network");
      });
    } else setError("This browser does not support this stream");
    return () => {
      disposed = true;
      for (const timer of timers) clearTimeout(timer);
      transition.current = { id: sourceId, time: loadingSource.current ? restore.current.time : video.currentTime, playing: intention.current };
      drag.current = null;
      if (Number.isFinite(video.duration) && video.currentTime > 0) saveProgress?.(video.currentTime, video.duration);
      hlsRef.current = null;
      hls?.destroy(); video.removeAttribute("src"); video.load();
    };
  }, [url, sourceId, revision]);
  useEffect(() => {
    const video = ref.current!;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clear = () => { clearTimeout(timer); };
    const waiting = () => {
      clear();
      timer = setTimeout(() => {
        if (document.visibilityState !== "hidden" && intention.current && !drag.current)
          recover.current("network");
      }, 12000);
    };
    video.addEventListener("waiting", waiting);
    video.addEventListener("stalled", waiting);
    video.addEventListener("playing", clear);
    video.addEventListener("pause", clear);
    return () => {
      clear(); video.removeEventListener("waiting", waiting); video.removeEventListener("stalled", waiting);
      video.removeEventListener("playing", clear); video.removeEventListener("pause", clear);
    };
  }, []);
  useEffect(() => {
    const changed = () => setFullscreen(document.fullscreenElement === wrapper.current);
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, []);
  useEffect(() => {
    if (!expanded) return;
    const original = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setExpanded(false); };
    document.addEventListener("keydown", escape);
    return () => { document.body.style.overflow = original; document.removeEventListener("keydown", escape); };
  }, [expanded]);

  return (
    <div ref={wrapper} className={`video-player${expanded ? " expanded" : ""}`}>
      <div className="video-picture">
        <video ref={ref} playsInline preload="metadata" aria-label="Video"
          onLoadedMetadata={() => {
            loadingSource.current = false;
            setDuration(ref.current!.duration);
            if (restore.current.time > 0) seek(restore.current.time, true);
            if (intention.current) resume();
            else { recoveryBusy.current = false; setRecovering(false); }
          }}
          onDurationChange={() => setDuration(ref.current!.duration)}
          onPlay={() => { intention.current = true; setPlaying(true); setError(""); }}
          onPlaying={() => { recoveryBusy.current = false; setRecovering(false); prepareNext(); }}
          onPause={() => {
            setPlaying(false);
            if (!drag.current?.active && !recoveryBusy.current && !loadingSource.current && !ref.current!.error) intention.current = false;
          }}
          onVolumeChange={() => setMuted(ref.current!.muted)}
          onTimeUpdate={() => {
            const video = ref.current!;
            if (drag.current?.active) return;
            setPosition(video.currentTime);
            prepareNext();
            if (Date.now() - lastProgress.current > 5000 && Number.isFinite(video.duration)) {
              lastProgress.current = Date.now(); progress.current?.(video.currentTime, video.duration);
            }
          }}
          onEnded={() => callbacks.current.onEnded?.()}
          onError={() => {
            if (!hlsRef.current) recover.current(ref.current!.error?.code === 2 ? "network" : "media");
          }}
        >{subtitles && <track ref={englishTrack} key={subtitles} kind="subtitles" src={subtitles} srcLang="en" label="English (generated)" default />}</video>
        <div className="video-gesture" aria-label="Drag left or right to scrub video"
          onPointerDown={(event) => begin(event)} onPointerMove={move}
          onPointerUp={(event) => end(event)} onPointerCancel={(event) => end(event, true)}
          onLostPointerCapture={() => { if (drag.current) finish(true); }}
          onContextMenu={(event) => event.preventDefault()} />
        {preview && <div className="scrub-preview" role="status">
          <strong>{time(preview.target)}</strong><span>{preview.precision < 1 ? `Fine scrubbing · ${Math.round(preview.precision * 100)}% speed` : "Scrubbing"}</span>
          <small>Move your finger up or down for finer control</small>
        </div>}
      </div>
      <div className="video-controls">
        <div className="video-timeline" role="slider" tabIndex={seekable ? 0 : -1}
          aria-label="Video timeline" aria-disabled={!seekable} aria-valuemin={0}
          aria-valuemax={seekable ? duration : 0} aria-valuenow={position}
          aria-valuetext={`${time(position)} of ${time(duration)}`}
          onPointerDown={(event) => begin(event, true)} onPointerMove={move}
          onPointerUp={(event) => end(event)} onPointerCancel={(event) => end(event, true)}
          onLostPointerCapture={() => { if (drag.current) finish(true); }}
          onKeyDown={(event) => {
            const target = event.key === "Home" ? 0 : event.key === "End" ? duration
              : event.key === "ArrowRight" || event.key === "ArrowUp" ? position + (event.shiftKey ? 30 : 5)
              : event.key === "ArrowLeft" || event.key === "ArrowDown" ? position - (event.shiftKey ? 30 : 5) : null;
            if (target !== null) { event.preventDefault(); seek(target, true); }
          }}>
          <div className="timeline-track"><div className="timeline-progress" style={{ width: `${seekable ? position / duration * 100 : 0}%` }} /></div>
          <span className="timeline-thumb" style={{ left: `${seekable ? position / duration * 100 : 0}%` }} />
        </div>
        <div className="video-buttons">
          <button onClick={toggle}>{playing ? "Pause" : "Play"}</button>
          {subtitles && <button aria-pressed={captions} onClick={()=>setCaptions(!captions)}>English CC {captions ? "on" : "off"}</button>}
          <button aria-label="Back 10 seconds" disabled={!seekable} onClick={() => seek(ref.current!.currentTime - 10, true)}>−10s</button>
          <button aria-label="Forward 10 seconds" disabled={!seekable} onClick={() => seek(ref.current!.currentTime + 10, true)}>+10s</button>
          <span className="video-time">{time(position)} / {time(duration)}</span>
          <button onClick={() => { ref.current!.muted = !ref.current!.muted; }}>{muted ? "Unmute" : "Mute"}</button>
          <button onClick={() => void toggleFullscreen()}>{fullscreen || expanded ? "Exit fullscreen" : "Fullscreen"}</button>
        </div>
        <small className="scrub-hint">Drag across the video to scrub. Move up or down for precision.</small>
        {recovering && <p role="status">Reconnecting…</p>}
        {error && <div role="alert" className="error">{error}
          <button onClick={() => recover.current("network", true)}>Retry playback</button>
          <button onClick={() => {
            const video = ref.current!, quality = video.getVideoPlaybackQuality?.();
            const report = { version: 1, sourceId, browser: navigator.userAgent,
              engine: url.startsWith("/offline/") ? "local MP4" : hlsRef.current ? "hls.js" : "native HLS",
              position: video.currentTime, duration: Number.isFinite(video.duration) ? video.duration : null,
              width: video.videoWidth, height: video.videoHeight, errorCode: video.error?.code || null,
              droppedFrames: quality?.droppedVideoFrames, totalFrames: quality?.totalVideoFrames, events: events.current };
            const objectURL = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }));
            const link = document.createElement("a"); link.href = objectURL; link.download = "hghubx-playback-report.json"; link.click();
            setTimeout(() => URL.revokeObjectURL(objectURL), 10000);
          }}>Save playback report</button>
        </div>}
      </div>
    </div>
  );
}
