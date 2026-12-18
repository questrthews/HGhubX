# HGhubX household edition handoff

Snapshot from December 18, 2026. Start here when resuming the project on this Windows PC. Read [AGENTS.md](AGENTS.md) before editing and use [docs/english-web.md](docs/english-web.md) for build and feature details. That guide includes historical implementation notes. When they differ from this snapshot, check the current code and `runtime.local/settings.cmd`.

## Checkout and Git

- Active checkout is `E:\scripts\HBHubX\current` on `feature/english-web-library`. The earlier `C:\scripts\HBHubX` location and the copy under the Codex workspace are historical. The directory on disk is spelled `HBHubX`, while the repository and app are `HGhubX`.
- `origin` is [questrthews/HGhubX](https://github.com/questrthews/HGhubX) and `upstream` is [zxsos/HGhubX](https://github.com/zxsos/HGhubX). The initial work was in draft PR #1. The fork was detached and the PR may no longer exist. Verify GitHub state before relying on that PR as a backup.
- Local HEAD was `6e3c8eb` (`feat(library): make subtitles optional and organize series in English`). `2191f4d` is the upstream merge in its history. The household edition migrated to upstream 3.8.2 plus newer upstream changes at the time. Check for later upstream work separately when requested.
- The feature branch has substantial local edits. Run `git status --short`, `git diff`, and `git ls-files --others --exclude-standard` before updating or creating a worktree. The tracked edits cover the web frontend, server, subtitle pipeline, and docs. Untracked application files at handoff were `server/catalog-tags.mjs`, `server/web-source-groups.mjs`, `scripts/subtitle-local.cmd`, and `scripts/subtitle-local.mjs`. This handoff is also local. A fresh clone alone will miss those changes. Preserve them and confirm what has actually been pushed before moving the project again.
- `runtime.local/` and `dist-web/` are ignored. Keep installer binaries, Python models, generated frontend assets, private settings, source data, media, and credentials out of Git. Preserve the local library and runtime configuration when moving machines.

## Launch and build

- Run `E:\scripts\HBHubX\start-web.cmd`, which delegates to `current\start-web.cmd`. The original Codex workspace also has an `outputs\Start-HGhubX.cmd` wrapper. The launcher loads `runtime.local\settings.cmd` and calls `scripts\start-english.mjs` to start the native Windows app and Node service together. The configured binary is `runtime.local\native\3.8.2\hghubx.exe`. If the native binary changes, check which binary the launcher actually selects.
- Use `http://127.0.0.1:17651` on Windows. Last known iPad LAN URL was `http://10.100.0.159:17651`. Check the Windows LAN IP if it changes. The launcher binds to `0.0.0.0` and password-free access is the user's preference on the trusted home LAN. Optional protection uses `HGHUB_REQUIRE_PASSWORD=1`. The native source bridge is loopback on `127.0.0.1:17652` and uses a per-launch credential. Keep that bridge private. See `src-tauri/src/web_bridge.rs`, `scripts/start-english.mjs`, and `server/index.mjs`.
- Prerequisites include Node 22+, the repository's JS dependencies, FFmpeg/FFprobe, and the native binary. For subtitles, install `scripts/requirements-whisper.txt` in `runtime.local\whisper` as described in the guide. The Python environment and local Whisper model were already installed on this PC. Local OCR uses RapidOCR. Preserve the pinned dependencies when restoring the environment.
- `npm run web:build` builds the English edition into `dist-web`. If Vite's config loader hits a filesystem permission problem, use `node node_modules/typescript/bin/tsc -p tsconfig.web.json` and `node node_modules/vite/bin/vite.js build --config vite.web.config.ts --configLoader runner`. Refresh the browser after a web build. Restart the launcher after backend or settings changes. The standalone subtitle command runs separately and needs no app restart.
- `npm run build` builds the native frontend. `cargo build --manifest-path src-tauri/Cargo.toml --locked --features custom-protocol` builds the native executable. Follow the repo's current dependency and release instructions when updating upstream. The default Rust `household-build` feature disables the stock app update prompt and installer. Keep source-package updates available and carry household changes forward when integrating upstream.
- Run `npm run test:web` and `npm run test:web:browser` for the household checks. The browser suite needs a supported Chromium executable and built assets. Use targeted fixtures for changes to queues, subtitles, tags, and sources. See the Codex workspace `work/` for previous diagnostic scripts and `outputs/` for records. The user prefers to test their own playback and has asked the agent to avoid taking desktop control.

## Library, downloads, and playback

- The state root is `C:\Users\quest\HGhubX-Library`. Important items include `state.json` or source-scoped state, `downloads\library.json`, `download-batches.json`, `media-settings.json`, source-specific catalog tag indexes, and `web-source-groups.json`. Back this directory up before moving or changing library storage. The staging directory under `downloads` holds job state and subtitle checkpoints.
- The Plex-ready media root is `E:\HgHubX`, configured under **Settings → Storage**. `media-settings.json` recorded automatic subtitles enabled for this installation, although the application default is off. The organizer translates show folder names, includes a stable source/title suffix to avoid collisions, and writes episodes under `Season 01` with matching `.eng.srt` and `.eng.vtt` sidecars. It verifies relocated files and updates their canonical paths. `server/media-folder.mjs` owns this workflow.
- Download quality is automatic and keeps the original encoding by default. Local HEVC conversion is optional. Preserve selectable text subtitle tracks in new MP4 downloads. **Download whole series** and **Download all saved titles** enqueue in batches using real upstream episode numbers. A few visible jobs at a time can reflect bounded queue refill. Check batch counters and status. **Queue** shows transfers and pending work. **Downloads** shows completed media. `server/library.mjs` and `server/batches.mjs` own these paths.
- Favorites and browsing history are scoped to a source. Offline downloads remain available across sources. Multi-source downloading while browsing another source is still open. At handoff the web UI blocks source changes while downloads or batches are queued, and a batch waits if the active source is changed elsewhere. `server/index.mjs` enforces this. A future implementation needs safe per-source resolution in the native host and queue, with isolation for IDs, sessions, and credentials.
- The web player has touch scrubbing with fine adjustment, next-episode preparation, playback recovery, and diagnostic reports. Preloading is bounded to resolution and recognizable HLS manifests. It avoids preloading video segments or whole MP4s. See `web/playback.ts` and `docs/subsystems/playback.md`. The user reported block artifacts, green frames, and tearing consistently on some older upstream streams and downloaded files on Windows and iPad. The migrated public samples played successfully. Corruption in those older titles remains unresolved.

## Sources and catalog

- The app uses the upstream native plugin host and sandbox. Use **Settings → Sources** to import compatible HGhubX v1 packages, share codes, or URLs. The Windows source manager supports compatible legacy HGhub, MacCMS, MoonTV, LunaTV, and TVBox formats. Exact feed compatibility varies. The user resolved an empty clipboard issue by allowing clipboard access and relaunching. The web picker shows English names and sampled descriptions. Source badges and descriptions reflect observed catalog data.
- **Change source → Organize groups** lets the household edition keep selected sources out of **Regular sources**. Web groups persist across the Windows web view and LAN browsers. The stock native manager keeps its own groups. **Browse tags** can use the source directory or index tags across the pages the source exposes. It shows scan progress and coverage limitations. Tags can be selected for filtering or blocking. Start with `web/Sources.tsx`, `web/main.tsx`, `server/web-source-groups.mjs`, and `server/catalog-tags.mjs`.
- The old Huangguo catalog is absent from current upstream builds and its old connection failed. No current working replacement configuration was supplied. `outputs/original-catalog/`, `outputs/HGhubX-imports/`, `outputs/HGhub-review.md`, and `outputs/HGhub-fork-inventory.json` in the Codex workspace record earlier leads and experiments. Those files are historical evidence and do not establish that the sources still work.
- The user wants a free, usable Melolo/PineDrama source for **Download Series**. Dramagas played for the user in Safari. **Change source** has two Dramagas browser shortcuts for those catalogs. Automated server access returned 403 and its terms prohibit scraping and bulk automated downloads. The shortcuts are watch-only. DramaBos's published API routes returned 404 in a permitted Windows network test. Sansekai returned live catalogs but both episode routes returned 401, and its operator asked the user to pay despite the server's free-key message. `outputs/Test-SansekaiEpisodes.ps1` is a diagnostic, not an installed source. No working free Melolo/PineDrama download integration was verified. Do not revisit paid options unless requested.

## Subtitle workflow and model

- For downloaded media, supported selectable text subtitles lead when available. Whisper supplies dialogue otherwise. OCR verifies those cues and must not turn moving logos, burned-in overlays, or apparent omissions into dialogue in the normal web workflow. Fixed-region standalone jobs can explicitly use OCR as their primary source. The user values dialogue coverage, natural English, and fidelity to the story.
- Keep the existing story-context pass, neighboring cues, and scene-level polish. The pipeline validates cue IDs, keeps timestamps, and repairs untranslated text. Individual unrecoverable lines can become `[unclear]` so a long job finishes. An invalid polish response can fall back to the validated translation. Review genuine repetitions, letters, signs, and names before removing them as noise. Work mainly in `server/subtitles.mjs`, `server/subtitle-evidence.mjs`, `server/script-layout.mjs`, `server/translation.mjs`, `scripts/subtitle_ocr.py`, and `scripts/transcribe.py`.
- **Subtitles** is a separate queue. **Rebuild subtitles for this show** queues its episodes. **Reset subtitle context and rebuild** starts fresh for a show while reusing saved recognition. Prior continuity comes from earlier completed episodes of the same source and title. Recognition and English reconciliation are separate caches. Don't delete checkpoints to troubleshoot before determining which stage is broken.
- Active launcher settings point at Ollama on `10.100.0.194:11434` (RTX 4080) and select `hf.co/mudler/Qwen3.6-35B-A3B-uncensored-heretic-APEX-GGUF:Qwen3.6-35B-A3B-uncensored-heretic-APEX-I-Mini.gguf`. Requests currently use `num_ctx: 20480`. `qwen3:14b` was the earlier verified baseline referenced in the guide. `10.100.0.47:11434` is the separate RTX 3060 server. Keep the local RTX 5090 free unless the user asks to use it. The application selects an Ollama host and model. Actual GPU placement is configured on that host.

## Standalone MP4 case

Use `scripts/subtitle-local.cmd` to process a fixed rectangle of burned-in captions with local OCR and the configured translation and polish worker. It writes a sibling SRT. Start with a preview and tune the rectangle. It takes `left,top,right,bottom` percentages from the top-left and keeps matching job checkpoints in the Windows temporary directory. It refuses to overwrite an existing output. Full-run and preview filenames differ.

```powershell
& "E:\scripts\HBHubX\current\scripts\subtitle-local.cmd" "E:\Tiktok\Tiktok\data\YouTube\videos\bewzvbAJuYw\video.mp4" --region 15,72,85,80 --preview-seconds 60
```

- This two-hour portrait MP4 worked with the crop above. Omit `--preview-seconds 60` for the full run. In a short sample around 12:22, OCR matched the burned-in text and caught a caption missed by the user's Subtitle Edit WhisperXXL large-v2 export. `video.f251.srt` is the aligned comparison file. `video.en.vtt` had different dialogue at the same timestamp and was excluded.
- The user produced a full `video.eng.srt` beside the MP4 with 4,443 cues and two `[unclear]` entries. A corrected copy exists as `outputs/video.eng.srt` in the Codex workspace. It has 4,441 cues after merging a glitch into the continuous caption at 09:26 and replacing the missing translation at 09:44. The assistant did not install that copy beside the video. Check the current file before assuming the user swapped it in. Whisper comparison was manual and has not been added to the standalone command.

## Verification and next work

- Historical migration checks passed for MP4/HLS playback, download, offline replay, FFmpeg decode, and migration integrity on public samples. The user confirmed playback of both public samples on iPad Safari over LAN. Backend/browser and feature-specific checks were run during development. These results are not a fresh verification of all local edits together. The recorded native Rust test executable failed to start with Windows `0xc0000139`, so no passing Rust test run is claimed.
- The Dramagas picker shortcuts built successfully and passed an isolated browser check, including search and the separate browser tab. The live service did not answer port `17651` during that check. The standalone OCR crop and preview timing were verified on generated media and a short section of the supplied MP4. The user ran the full subtitle job. These do not establish availability or quality for other providers or videos.
- Highest-value open work depends on the next request. Preserve the dirty branch and its settings first. Then validate the affected build and the relevant feature in isolation. Known gaps are concurrent browsing/downloads across sources, a free Melolo/PineDrama download feed, and repeatable diagnosis of the older video corruption. The current notes do not imply that every historical request is still active.

Original Codex workspace: `C:\Users\quest\Documents\Codex\2026-11-12\continue-work-on-questrthews-hghubx-branch`. It contains `outputs/` and `work/`. Use the checkout on `E:` to modify the application.

## Claude session, December 18, 2026 (night)

Claude (working from a cloud workspace with write access to `E:\Scripts\HBHubX`, no Remote Control) picked up the polish plan agreed with the user: (1) back up and baseline, (2) finish the English pass, (3) polish from a rough-edges list, (4) source health check and easier adding. The user also asked for a source-agnostic offline viewer for the network portal, ideally TikTok-like, and mentioned "TikLock" (pending: what it is and where it lives; an extension for it pointing at the media folder is an alternative).

- **Backup:** the uncommitted work on `feature/english-web-library` (HEAD `6e3c8eb` plus local edits, including the then-untracked `server/catalog-tags.mjs`, `server/web-source-groups.mjs`, `scripts/subtitle-local.*` and this file) was pushed to `origin` as branch `backup/household-2026-12-18`. History was unshallowed from upstream so the push is complete. The local `.git` here was not modified.
- **New work branch:** `claude/household-polish` on `origin`, based on the backup. Its files were also copied into this checkout, so `git status` here shows them as local edits until you commit or pull that branch.
- **Categories in English:** the category dropdown rendered raw labels inside `<option>`, bypassing translation. `web/main.tsx` now has `useTranslatedText` and `TranslatedOption`; author names are translated too. `server/catalog-glossary.json` is a built-in glossary of common category/genre/tag labels used first by both `web/glossary.ts` and `server/glossary.mjs` (inside `Translator.translate`), so short labels are English instantly and with Ollama off. Add terms to the JSON as you find untranslated ones.
- **Offline Library:** new **Library** tab (`web/Library.tsx`, `server/library-view.mjs`, `GET /api/library`, `GET /api/thumbs/<key>.jpg`). It groups every completed download from every source into series (English folder title when organized), generates poster frames with FFmpeg into `downloads/thumbs/`, and opens a full-screen vertical swipe feed with auto-next, resume, English subtitles and a shuffle feed. It needs no active source and opens first when no source is selected and downloads exist. Jobs now record `completed` and `watchedAt` timestamps.
- **Checks run in the cloud workspace (Linux, Node 22, Chrome):** `npm run web:build`, `npm run test:web` (18 pass, including new `server/glossary.test.mjs` and `server/library-view.test.mjs`), `npm run test:web:browser` (2 pass; one test now clicks Browse because the Library opens first). Not verified on Windows, the native app, Ollama, or iPad Safari.
- **To use it on this PC:** run `npm run web:build`, then restart `start-web.cmd` (backend changed).

### Claude, December 18, 2026 (afternoon): categories on the server

- Jerry saw Chinese categories on "Extraordinary Resources". Two causes: `dist-web` had not been rebuilt since Dec 15, and that source uses MacCMS movie and TV categories (动作片, 国产剧, 韩国剧...) that weren't in the glossary.
- Category names are now translated on the server for every source: `server/category-labels.mjs`.
  - Order: glossary (`catalog-glossary.json`, now about 270 entries), then region plus kind composition (韩国剧 → Korean dramas, 悬疑片 → Mystery), then the translation provider.
  - Provider results are saved in `<data>/category-labels.json`, so each label is translated once and works afterwards even with the provider off. Failed lookups retry after 10 minutes.
  - Adds `labelEn` to `/api/status` source channels, `/api/sources`, and `/api/catalog` with action `categories`. The web category select uses `labelEn` first.
- `dist-web` was rebuilt and copied, so only a restart of `start-web.cmd` is needed.
- Branch `claude/household-polish` on the fork has this as commit "translate categories on the server".

### Claude, December 18, 2026: TikLock extension

- Jerry approved HGhubX writing into his TikLock archive (`E:\Tiktok\Tiktok`).
- `server/tiklock-export.mjs` publishes finished downloads as a TikLock extension at `<archive>/data/Extensions/hghubx/`. It writes `index.json` in TikLock's `TikLock-Extension` v1 format, with one watch group per series, and `files/<sha1>.mp4` as hard links, so there is no second copy. It only writes inside that folder.
  - Episodes are ordered through `savedAt`, 1 ms apart, because TikLock sorts a group by that value.
  - Chinese show names use the translator's `plex-title-v1` mode when a provider is configured.
  - Episodes deleted in HGhubX are removed from the extension on the next export.
  - If the media folder and the archive are on different drives, files are skipped with a message, unless "copy files" is turned on.
- Config lives in `<data>/tiklock.json`. API: GET/POST `/api/tiklock` (`{archive}`, `{copyAcrossDrives}`, `{action:"export"}`). It re-exports by itself in the 2-second tick whenever finished downloads change.
- UI: a "Show these in TikLock" panel at the bottom of the Library tab.
- Verified in the container against TikLock's real `lib/extensions.js` `extensionItems()`: groups, titles, order and hard links all came through. Not yet run on Windows.

### Claude, December 18, 2026: nothing on C:

- Jerry's media folder is `E:\HgHubX`, but `HGHUB_DATA` (`runtime.local\settings.cmd`) was `C:\Users\quest\HGhubX-Library`. Downloads land in `<data>\downloads` first and only move to the media folder once an English series title is found. If the translator is off, unreachable or unsure, they stayed on C: indefinitely, which broke TikLock hard links.
- `media-folder.mjs`: if the English title isn't available, the video now moves right away under its original title (`mediaTitleProvisional`). It retries the English title every 10 minutes and renames when it gets one.
- `move-data-folder.cmd <new folder>` (`scripts/move-data-folder.mjs`) copies the whole data folder (state, staging, thumbnails, subtitle work, translation cache), checks every file's size, then rewrites `HGHUB_DATA` in `runtime.local\settings.cmd`. It refuses to run while HGhubX is running. The old folder is left for Jerry to delete.
- TikLock export now also re-links when a video's media path changes.

### Claude, December 18, 2026: no fixed storage cap

- Jerry: "the limit should be the drive". `Library` now has no quota by default (`HGHUB_QUOTA_GB` still sets one if wanted). `room()` checks free space on every drive HGhubX writes to: the staging folder and the media folder (`storageDirs`). Downloads pause below `HGHUB_MIN_FREE_GB` free (default 2 GB) and the error names the drive.
- `/api/status` returns `drives` (root, freeGB, totalGB), `quotaGB` (null when there is no cap) and `minFreeGB`. Settings → Storage shows free space per drive.

### Claude, December 18, 2026: tabs and source editing

- Navigation is now four sections: Library, Browse (sub-views Discover, Favorites, Continue watching), Downloads (Downloading, Subtitles, Finished) and Settings. The `tab` values are unchanged; `main.tsx` maps them into groups.
- Direction from Jerry: HGhubX's player isn't a priority, because TikLock handles playback of downloads.
- Source picker (`web/Sources.tsx`) remembers the last group in localStorage (`hghubx-source-group`). The first time, it opens on the active source's group.
- "Edit sources and groups" lets you set your own name and description per source. These are saved in `<data>/source-custom.json` (`SourceProfiles.customize`, POST `/api/source-profiles`) and override the generated `englishName`/`summary`. Decorated sources also carry `autoName`, `autoSummary`, `customName` and `customDescription`. "Use generated text" clears them.

### Claude, December 18, 2026: sorting

- Library has a sort menu (recently watched or added, recently downloaded, recently watched, title A–Z, most episodes, most left to watch, largest on disk) and a filter menu (all, not started, in progress, finished, missing subtitles). The choices are remembered per browser in localStorage.
- Browse has an Order menu. Favorites and Continue watching sort the whole list before paging (recently or oldest saved, recently watched). Discover sorts each loaded page: not watched first, most or fewest episodes, or original title (pinyin). Upstream Latest and Popular stay the source's own orders. A real cross-page sort for Discover would need all pages fetched, so that's a candidate for later together with infinite scroll.
