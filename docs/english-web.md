# English household edition: Windows and iPad

This edition is based on HGhubX 3.10.0, with the English household library carried over from the earlier fork. The launcher starts the native Windows application and the local web service together. The native application keeps its source manager, subscriptions, site verification, account support, and current media engine. The English library is a tab in that application's window (**English** / **Original app** in the title bar); iPad Safari opens the same interface over your LAN.

## Start

Run `start-web.cmd` or the supplied `Start-HGhubX.cmd`. Keep the launcher and Windows app running while using Safari. Open `http://WINDOWS-LAN-IP:17651` on the iPad. No custom service password is required by default. Optional password protection remains available with `HGHUB_REQUIRE_PASSWORD=1`.

Machine settings are loaded from ignored `runtime.local/settings.cmd`. They select the local library folder, Ollama server and model, listening address, and optional FFmpeg paths. Downloads remain local on the Windows PC. The default folder is `%USERPROFILE%\HGhubX-Library`; set `HGHUB_DATA` to change it. A checkout move does not move that folder.

The combined edition requires Node 22+, FFmpeg/FFprobe, and a built native executable (`src-tauri/target/release/hghubx.exe` or `debug/hghubx.exe`). `HGHUB_NATIVE_EXE` can select a different built executable. The supervisor creates an ephemeral private bridge credential automatically; users never enter it. It stops the paired processes when either exits. Only one combined instance can run at a time.

## Sources

The newer upstream no longer includes its former catalog. Import a compatible HGhubX v1 package, share code or URL in Settings → Sources. The Windows source manager also handles compatible MacCMS/MoonTV/LunaTV/TVBox subscriptions and site verification. Imported packages use the existing native validation and QuickJS sandbox. No source scripts execute in Node or Safari. Source sign-in and interactive site verification happen in the Windows app and are shared by its plugin host.

Stock app checks and desktop installation are disabled by the default Rust `household-build` feature. Update the household executable by integrating upstream changes and rebuilding it with the bridge. Source package update checks remain available. There is no bundled official directory of working online sources. The public playback sample used during verification is a diagnostic clip, not a replacement catalog.

New web favorites and watch history are separated by source ID. The previous `state.json` remains intact; it is not attached to an unrelated source with potentially colliding numeric video IDs. Existing downloaded files remain visible and playable regardless of the active source. Offline positions belong to the downloaded file, and automatic next-episode playback only selects files from the same source. Retrying an old job requires its original source; legacy jobs cannot silently fetch the same numeric ID from a different plugin.

## New episodes

Browse → New episodes checks favorites and completed downloads from every source, every 6 hours while the server runs or on request. MacCMS sites are read directly, so their source need not be active. Other sources are checked while active. The first check of a show sets the baseline, and later episodes stay marked as new until the show is opened, its new episodes are queued, or it is marked as seen. Results are kept in `episode-checks.json` in the data folder.

## Retained custom features

- English interface and cached background title/description translation through Ollama or an OpenAI-compatible endpoint. `HGHUB_TRANSLATOR=ollama`, `HGHUB_TRANSLATION_URL=http://YOUR-SERVER:11434`, and `HGHUB_TRANSLATION_MODEL=qwen3:8b` select the existing server. Text is displayed as text, with model/markup artifacts cleaned.
- Shared household favorites and progress, original-text toggle, blocked tags/creators, and hide-watched preference.
- Touch scrubbing with fine adjustment, pause preservation, keyboard controls, fullscreen, bounded recovery, and sanitized playback reports.
- Short-lived preparation of the next episode’s source and recognizable HLS manifest, with no segment downloads or preparation on hidden/data-saving pages.
- Automatic best available download selection, original stream preservation by default, and optional local HEVC conversion.
- Finite HLS and direct MP4 downloads. Streaming, playlists, segment rewriting and source-specific headers use the native media engine. MP4 responses stream with Range support rather than buffering whole movies in Node.

HLS downloads still reject live playlists, byte-range playlists, separate audio/subtitle renditions, and unsupported protected encryption. A successful download does not guarantee that an already-corrupted source image can be repaired. The earlier green/pixel/tearing report still needs an affected source and reproducible media example before it can be declared fixed.

## Build and validation

`npm run build` builds the native frontend; `npm run web:build` builds the English frontend. Build the Windows executable with `cargo build --manifest-path src-tauri/Cargo.toml --locked --features custom-protocol` (release builds may add `--release`). Existing custom backend/browser checks run with `npm run test:web` and `npm run test:web:browser`. The prior hardcoded API fallback checks belong to the retired adapter; upstream native playback normalization now owns that contract.

The private adapter binds only `127.0.0.1:17652`, requires an ephemeral capability, rejects browser Origins and dispatches an explicit subset of source actions. The isolated English WebView (`src-tauri/src/library_tab.rs`) only navigates to its exact loopback service origin and cannot invoke native commands. Native frontend Origin rules, CSP, source signature checks, DNS pinning and upstream network policy remain in force. The public-facing service defaults to loopback unless its launcher or `HGHUB_HOST` enables LAN access.

No router port forwarding is needed. As requested, password-free LAN users can manage the shared library; run it on your trusted home network. On 2026-12-11 the user confirmed that the public MP4 and HLS samples both play normally in iPad Safari over the LAN. This confirms the migrated transport path for those samples, not the former unavailable catalog.

## Migration verification (2026-12-11)

Native/frontend builds completed successfully. The existing custom backend suite passed 15 checks and browser suite passed 2 checks. Public MP4 and short HLS clips streamed, downloaded, replayed, and fully decoded with FFmpeg; the user confirmed both formats on the iPad. All three existing downloaded files retained their SHA-256 hashes and lengths. Ollama returned clean English text. i18n, language packs, relative documentation links, shell purity, and size budgets passed. The targeted Rust unit-test executable compiled but failed to start with Windows `0xc0000139 STATUS_ENTRYPOINT_NOT_FOUND`; no Rust unit-test pass is claimed.

## Quick source switching and source descriptions

Use **Change source** above browsing to search installed sources by English name, original name, host, or content type. Cards show the original name and hostname for disambiguation. Source switches use the same native source host and preserve per-source favorites/progress.

English source labels are cached through the configured translator and shared with the native source picker. User-chosen native aliases take priority. Content descriptions use actual listed categories and a cached sample of at most six recent catalog entries. Checks run one source at a time, once per day; failures remain clearly marked. They never activate an inactive source or download media. A sample describes what was observed, not everything the source might contain.

## Series downloads and generated English subtitles

The English library has **Download whole series** on each title and **Download all saved titles** in Favorites and Queue. Saved titles belong to the currently selected source. Batches persist in `download-batches.json`, read actual episode numbers, skip existing queued/completed episodes, and fill the bounded episode queue gradually. The **Queue** tab shows active transfers, waiting episodes, batch preparation, and failed or cancelled jobs. The tab count shows active and queued episode downloads. **Downloads** shows completed files and their subtitle status. **Stop adding episodes** stops further preparation; already queued episodes retain their individual Cancel buttons. Interrupted active downloads need Retry; episodes still queued resume on restart. Switching sources through the English UI requires finishing or cancelling queued downloads and stopping active batches; an externally changed source pauses batch preparation.

**Create English subtitles** first downloads the episode when necessary, then runs local speech recognition and sends transcript text to the configured translator (including the existing Ollama server). This generates timed WebVTT captions, not dubbed audio. The player shows **English CC** when captions are ready, for live playback of the same episode and offline playback. Downloads offers a separate subtitle-file link. Processing status and retry errors appear beside each download. Subtitles are approximate machine output; recognition quality depends on the audio. Processing runs one episode at a time, uses CPU int8 by default, and can be slower than playback.

Install the optional local speech dependency from the repository root:

```powershell
python -m venv runtime.local/whisper
runtime.local/whisper/Scripts/python.exe -m pip install -r scripts/requirements-whisper.txt
```

The first transcription downloads the multilingual `small` model to ignored `runtime.local/whisper-models`. This machine already has the dependency and model installed. `HGHUB_WHISPER_PYTHON` overrides the Python executable; `HGHUB_WHISPER_MODEL` overrides the model name or local model path. The recognition process reads only the local downloaded file. Transcripts, translation checkpoints and `english.vtt` remain beside `video.mp4`. Transcript translation resumes after restart, and subtitle processing failure leaves the video intact. Audio decoding is pinned to PyAV 16.1.0 because newer PyAV removed an argument used by faster-whisper 1.2.1.

Verification used generated speech and isolated library fixtures: Whisper transcription, timed WebVTT output, Ollama translation, episode-number preservation, batch deduplication, stopping, source separation and persisted queue restoration passed. No user catalog or video was used for these checks.

### Whisper and OCR verification

For a standalone MP4 with burned-in captions, run `scripts\subtitle-local.cmd "E:\Media\Video.mp4" --region 10,72,90,94 --preview-seconds 60` from the HGhubX checkout. The rectangle is left, top, right, bottom as percentages measured from the top-left of the image. Adjust it to enclose the complete caption area. This local command uses the selected OCR region as the source for the existing English translation and editing passes. It writes `Video.preview-60s.eng.srt` beside the MP4. Remove `--preview-seconds 60` to process the full video into `Video.eng.srt`. The MP4 stays unchanged. The command loads the existing translation settings and can resume a matching translation run from its local temporary checkpoint.

New subtitle requests run both local Whisper and local RapidOCR. OCR samples two frames per second from the lower 45% of the picture, filters low-confidence/marginal detections, and groups repeated text. Frames stay in memory. The worker uses the selectable text track when available and otherwise uses Whisper for dialogue and timing. OCR confirms a cue when the normalized text agrees and the time intervals substantially overlap. The translator receives that confirmation as a flag, with no OCR text. The LLM uses whole-script continuity and nearby lines for translation, then lightly edits the English scene by scene while the application preserves cue timing.

Download status now distinguishes speech recognition, reading onscreen subtitles, and English reconciliation. A selectable track can supply the cues if Whisper fails. OCR failure or absence of onscreen captions leaves primary cues available. If neither speech nor a selectable track provides text, generation reports that no primary cues were available.

The pinned dependency list now includes `rapidocr==3.10.1`; rerun the existing pip requirements command on another installation. Model files remain in the ignored local environment; first OCR initialization may download required models. Recognition results persist in `transcript.json` and `ocr.json`; versioned English reconciliation checkpoints are separate in `reconciled.json`, so translations from earlier policies are regenerated on rebuild. **Downloads → Rebuild English subtitles** regenerates an existing episode. Retry resumes a matching checkpoint. Cached recognition is reused, including cached empty OCR results. Burned-in text outside the default lower picture region may not be detected.

This update was compiled and checked without opening user media or taking desktop control. Playback and OCR quality testing are left to the user as requested. Restart the launcher, refresh Safari, and choose **Create English subtitles** or **Rebuild English subtitles**.

### Subtitle speed

- Run `setup-graphics-card.cmd` once to let speech recognition use the NVIDIA card in this PC. It installs cuBLAS and cuDNN from pypi.org into `runtime.local/whisper` (about 1.3 GB to download), then tests the card and the translation servers. Without it, or if the card fails, recognition uses the processor. `HGHUB_WHISPER_DEVICE` can be `auto` (default), `cuda` or `cpu`.
- Speech and on-screen text are read at the same time. While one episode is being translated, up to three following episodes are read ahead.
- `HGHUB_TRANSLATION_HELPERS` is a comma-separated list of extra Ollama servers. A helper is used only if it has exactly the model in `HGHUB_TRANSLATION_MODEL`, so quality doesn't depend on which server was free. A helper that stops answering hands its line back and is tried again after a minute. **Settings** shows the state of each helper.
- `subtitle-timings.cmd` prints how long each step took for recent episodes, without names or subtitle text.

### Automatic subtitles and the media folder

Generated English subtitles are optional and off by default. Use **Create English subtitles** on an episode, or enable **Automatically create English subtitles for new downloads** under **Settings → Storage**. The setting also applies to episodes added by series and saved-title batches. Turning it off pauses pending automatic subtitle work until the setting is enabled again. Explicit subtitle requests and the current subtitle job can finish. Existing subtitles remain playable. Burned-in captions and embedded text tracks remain available in the download.

**Settings → Storage → Media folder on the Windows PC** is an editable absolute folder path. This machine is configured for `E:\HgHubX`. The choice persists in `%USERPROFILE%\HGhubX-Library\media-settings.json`; `HGHUB_MEDIA_DIR` supplies an initial override on other installations. Saving a new path relocates completed files in the background, preserves offline playback through each job's recorded canonical path, and retries any previous organization errors. The media organizer pauses relocation of an episode while its subtitle worker is reading it.

Videos are organized as `English title [source-hash-id]/Season 01/English title - S01E03 - UUID.mp4`. The organizer uses the configured translator for non-English titles and persists one name per source and series. Existing files are migrated in the background with verified copies and matching subtitle sidecars. When translation is unavailable, HGhubX keeps the video accessible and retries the folder name. The UUID prevents overwriting different downloads; source identity prevents same-ID collisions between catalogs. English captions appear next to the video with the same filename stem and `.eng.srt` / `.eng.vtt` suffixes. Point Plex at the selected root; normal Plex catalog matching depends on whether the upstream title is known to Plex. No Plex account/settings are modified by this app.

Downloads are initially staged in `%USERPROFILE%\HGhubX-Library\downloads`, where queue records and private OCR/transcription checkpoints remain. A completed video is copied to the chosen media folder and SHA-256 verified before its canonical path is persisted and the old video is removed. Originals are retained on copy/verification failure, and a per-job error explains how to retry. Matching subtitle sidecars follow when generation completes. A restart resumes unfinished cleanup. The existing total quota and minimum-free-space rules still apply; target-disk free space is checked before relocation.

The 2026-12-11 implementation checks used dummy bytes and in-memory subtitle evidence only: automatic queue flags, batch flags, organized filenames, SRT sidecars, SHA-256-preserving relocation, changed-root relocation, path containment, and collision preservation passed. The English frontend build and 15 existing backend checks passed. User media/playback testing remains with the user; the running app is not restarted through desktop control.

### Selectable subtitle tracks and complete English output

The version-3 pipeline first probes the downloaded MP4 for embedded text subtitles with the configured FFprobe/FFmpeg. It extracts supported text tracks, selects the track with the most cues (default track wins a tie), and uses every selected cue as the primary transcript with its original timestamps. Whisper and OCR still run as corroborating evidence. If no embedded text track exists, speech cues are primary. The evidence builder preserves individual primary cues rather than combining many into one speech segment or silently dropping later captions.

New downloads retain supported text subtitle tracks, converting their container representation to MP4 `mov_text`. The previous download step mapped only audio/video and could discard selectable subtitles; tracks already discarded from an older download cannot be reconstructed by probing that copy. Such a copy may need downloading again to recover the original track. **Download fresh copy (keep this one)** explicitly bypasses deduplication for that episode, retains the existing file, and follows the automatic subtitle setting for the new copy; its original source must be active. Bitmap subtitle tracks are not converted as text; the worker reports that limitation.

Every English cue is checked for untranslated CJK characters. Invalid LLM responses are retried with stronger English/transliteration instructions, up to three requests. Invalid responses are not cached. Persistent failure stops the subtitle job, retaining the video and existing files. The WebVTT/SRT writer also rejects missing English or untranslated CJK instead of falling back to source text. This check prevents the reported mixed Chinese/English output; it is not a semantic guarantee of translation accuracy. The completion check verifies that every extracted primary embedded cue is represented, and the Downloads page shows embedded and translated cue counts.

Version-3 reconciliation ignores version-2 corrected-output checkpoints. **Rebuild English subtitles** manually retries a job. Recognition caches are reused, but the old mixed-language English checkpoint cannot bypass validation.

Targeted verification used a generated blank MP4 with 21 Chinese text cues and mocked LLM replies: download/remux retained the selectable track, all 21 cues and timestamps survived extraction/alignment, all 21 were processed into English output, old corrected caches were ignored, untranslated replies triggered bounded retries/rejection, and missing-English source fallback was rejected. The frontend build and 15 existing backend checks passed. No user video was opened or desktop control used; playback-quality verification remains with the user.

The English CC control targets the generated `<track>` element directly and disables competing embedded captions while English is selected. It no longer assumes that `textTracks[0]` is English. Native track additions and external-track load events reapply the selection. This player correction was typechecked; device playback remains user-verified.

### Whole-script context, scene editing, and the 4080 server

This machine's ignored launcher settings now target `http://10.100.0.194:11434` with `qwen3:14b`. The model was pulled onto that Ollama server and synthetic inference confirmed it fully loaded in GPU memory. The former `.47` server remains intact. No local 5090 inference, process changes, or desktop control were used. GPU placement inside a multi-GPU Ollama host is configured by that host; HGhubX selects the server endpoint, not a per-request GPU ID. Settings shows the active translation server and model after restarting the launcher.

The version-5 pipeline reads every recovered script cue before wording cleanup. It builds bounded passage notes and reduces them into whole-story continuity notes, then translates every cue with those notes and neighboring scene context. After all draft translations exist, it edits bounded scenes together for natural English. Structured model replies must return every cue ID exactly once; host code retains original timings and rejects missing/extra/duplicate IDs and untranslated CJK. The notes are compressed context, not the entire unabridged script in every prompt; scene source text supplies local detail. This is designed to help names, pronouns and narrative continuity without asking a model to rewrite the story freely. Scene grouping is by bounded adjacent cues rather than visual scene-cut detection.

After a mixed-language translation response, a dedicated repair request receives the actual rejected draft and current source. It preserves valid English and translates/transliterates remaining source characters, rather than repeating the full recognition prompt. Invalid output remains uncached. Ollama requests explicitly use an 20,480-token context, bounded subtitle output, and disabled thinking; responses cut short by the token limit are rejected.

Cleanup flags URLs, branding-like text, repeated-character/word fragments and isolated letters. A lone letter is not automatically deleted: valid I/A responses and single-letter names attested elsewhere in corroborated script are protected. Low-confidence uncorroborated OCR letters not otherwise attested, and long static OCR-only web addresses, can be skipped deterministically. Other suspect text is assessed during scene editing. Whole flagged noise cues are accounted for but omitted from exported subtitles; unrelated URL fragments mixed with dialogue can be removed without dropping the dialogue. Scene output cannot drop unflagged lines. The UI reports noise omissions separately from processed embedded cues.

Story notes, draft translations and completed scene edits are checkpointed separately so an interrupted scene pass resumes without retranscribing or retranslating finished cues. Older completed outputs are upgraded, and subtitle failures from older pipeline versions are queued once on startup. New failures retain explicit Retry behavior rather than looping indefinitely. These operations run for explicitly requested subtitles and for automatic jobs when enabled.

Verification used synthetic scripts and local dummy files: actual 14B inference on `.194` returned English translations and structured scene edits, retained a valid single-letter answer, removed an overlay URL and a low-confidence OCR fragment, and preserved all requested IDs. Mocked failure checks covered rejected-draft repair, strict English output, incomplete scene output, checkpoint resumption, cleanup provenance and preservation of short names/responses. Build and existing backend checks passed. This is not verification of translation quality for user media, which remains user-tested.

The newer Qwen3.5-35B-A3B is available, but its standard Ollama package is about 22 GB. Its roughly 3B active parameters per token reduce compute, not the memory required to retain all weights. On a 16 GB 4080 that standard package requires offloading or a smaller quantization. It was not downloaded or selected in this update; the installed 14B is a working all-GPU baseline rather than a claim that it is the best possible translation model.

When earlier episodes have completed this pipeline, their continuity notes are carried forward for the same source ID and title ID. Only notes from an earlier episode number are used; unrelated sources and future episodes are excluded. This helps series terminology and character consistency but does not claim to read episodes that have not been downloaded/processed.

If subtitle translation still contains source characters after draft repair, the worker retries with the original cue alone. If that also fails, it retains the timestamp and marks the line `[unclear]`. If a scene returns invalid wording edits, the worker keeps its validated English drafts. Both results are reported in Downloads. Connection and provider failures remain retryable. The first startup with this fix requeues the earlier untranslated-character failure once and resumes the existing v5 checkpoint.

The OCR pass tracks recurring text across the episode before assembling caption lines. It filters text that repeatedly moves or persists across widely separated parts of the episode, including logo fragments fused to a caption edge. Regenerate an affected episode with **Downloads → Rebuild English subtitles** after restarting the launcher. Version 7 rebuilds older translation checkpoints and reuses compatible Whisper, embedded track, and OCR evidence.

Open a saved show and choose **Rebuild subtitles for this show**, or use **Rebuild show subtitles** on its Favorites card. One request queues every downloaded or currently queued episode for that source and show. The **Subtitles** tab shows pending, active, paused, and failed jobs with progress and retry controls. An episode that is still downloading waits for the local file before subtitle generation starts.

**Remove** takes an episode out of the subtitle queue, even while it is being processed. **Remove failed** and **Remove all** do the same for several at once. The videos are kept, and removing a rebuild keeps the earlier finished subtitles. A video without speech or selectable subtitles finishes as "No speech found" and leaves the queue by itself. Use **Create English subtitles** in Downloads to try it again.

**Browse tags** uses a source's own tag directory when provided. Otherwise it builds a local tag index from all pages exposed by the source's main catalog. You can also scan for additional tags alongside the source's directory. Indexes are saved separately per source. The panel shows scan progress and any coverage limits. Switching sources can pause an in-progress scan. Return to the original source and open Browse tags again to resume.

Use **Reset subtitle context and rebuild** on a Favorites card or show page to start fresh for that show. The worker ignores earlier continuity notes from before the reset and rebuilds the queued episodes from saved recognition data. It uses short notes and up to two nearby cues on either side of each line. Ready episodes of the same show run in episode order so new continuity notes can carry forward.

If the translation provider truncates story notes, HGhubX retries with a shorter brief. Subtitle generation can continue using nearby dialogue when no story notes can be recovered. Connection failures still surface for retry.

In **Change source → Organize groups**, create a group and assign sources using the group selectors. **Regular sources** shows ungrouped sources. Select a named group to browse the sources assigned to it. The server saves groups for its Windows web view and LAN browsers. The stock Windows source manager stores its own groups separately.
