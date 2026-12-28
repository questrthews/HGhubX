# HGhubX household edition handoff

Snapshot from December 18, 2026. Start here when resuming the project on this Windows PC. Read [AGENTS.md](AGENTS.md) before editing and use [docs/english-web.md](docs/english-web.md) for build and feature details. That guide includes historical implementation notes. When they differ from this snapshot, check the current code and `runtime.local/settings.cmd`.

## Checkout and Git

- Active checkout is `E:\Scripts\HGHubX\current` on `feature/english-web-library`. The earlier `C:\scripts\HBHubX` location and the copy under the Codex workspace are historical. The directory was spelled `HBHubX` until December 28, 2026. Older entries below may still use that name.
- `origin` is [questrthews/HGhubX](https://github.com/questrthews/HGhubX) and `upstream` is [zxsos/HGhubX](https://github.com/zxsos/HGhubX). The initial work was in draft PR #1. The fork was detached and the PR may no longer exist. Verify GitHub state before relying on that PR as a backup.
- Local HEAD was `6e3c8eb` (`feat(library): make subtitles optional and organize series in English`). `2191f4d` is the upstream merge in its history. The household edition migrated to upstream 3.8.2 plus newer upstream changes at the time. Check for later upstream work separately when requested.
- The feature branch has substantial local edits. Run `git status --short`, `git diff`, and `git ls-files --others --exclude-standard` before updating or creating a worktree. The tracked edits cover the web frontend, server, subtitle pipeline, and docs. Untracked application files at handoff were `server/catalog-tags.mjs`, `server/web-source-groups.mjs`, `scripts/subtitle-local.cmd`, and `scripts/subtitle-local.mjs`. This handoff is also local. A fresh clone alone will miss those changes. Preserve them and confirm what has actually been pushed before moving the project again.
- `runtime.local/` and `dist-web/` are ignored. Keep installer binaries, Python models, generated frontend assets, private settings, source data, media, and credentials out of Git. Preserve the local library and runtime configuration when moving machines.

## Launch and build

- Run `E:\Scripts\HGHubX\start-web.cmd`, which delegates to `current\start-web.cmd`. The original Codex workspace also has an `outputs\Start-HGhubX.cmd` wrapper. The launcher loads `runtime.local\settings.cmd` and calls `scripts\start-english.mjs` to start the native Windows app and Node service together. The configured binary is `runtime.local\native\3.8.2\hghubx.exe`. If the native binary changes, check which binary the launcher actually selects.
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
& "E:\Scripts\HGHubX\current\scripts\subtitle-local.cmd" "E:\Tiktok\Tiktok\data\YouTube\videos\bewzvbAJuYw\video.mp4" --region 15,72,85,80 --preview-seconds 60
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

### Claude, December 18, 2026: more sources (research only, live config unchanged)

- Installed: 87 sources in `source-profiles.json`, nearly all MacCMS JSON APIs (`.../api.php/provide/vod`). They match the "full" config of `github.com/hafrey1/LunaTV-config`, which re-checks every API daily and publishes the results in its README. Use that table to check source health before debugging HGhubX.
- Candidates were checked with `?ac=list` on Dec 18. Ready-to-import LunaTV-format file: `runtime.local\sources\new-sources-2026-12-18.json` (not imported yet).
  - New catalogs: 天涯资源 `https://tyyszy.com` (78k titles; 短剧, **ai短剧**, and short-drama genres). The installed 旺旺短剧 `wwzy.tv` now redirects to tyyszy.com, so 天涯 replaces it. Also 电影天堂 `http://caiji.dyttzyapi.com` (85k, 短剧, 100% in hafrey's daily check), `https://caiji.xgzyapi.com` (91k; 短剧 plus 女恋总裁/都市脑洞/闪婚离婚 and other short-drama genres), `https://cdn.dzzyapi.com` (83k, 短剧), and for the 18+ group 番号资源 `http://fhapi9.com`.
  - Fixes for installed sources that go through the `pz.168188.dpdns.org` proxy and show unavailable: 如意 → `https://cj.rycjapi.com` (92k, 短剧), 辣椒 → `https://apilj.com`, 豪华 → `https://hhzyapi.com`.
  - Duplicates to skip: niuniuzy.me, okzyw.net, wsyzy.net and wujinapi.net serve the same catalog as 无尽 (installed). lzzyapi.com is the same as 量子 (installed), rytvapi.com is the same as 如意.
  - The installed 量子 sources (`cj.lziapi.com`) already have an **AI漫剧** category.
- Some sources marked "unavailable" in HGhubX answered fine on Dec 18, including iKun (68k). hafrey's table also lists 卧龙, 爱奇艺, 茅台 and 魔都 at 100%. The flag may be stale or the check may be too strict. That's a lead for the source health-check item.
- **Imported Dec 18 (Jerry approved):** all 8 are now installed (63 sources total). The 3 old proxy entries were already gone. 辣椒 and 番号 went into the 18+ group. The first health check passed for 天涯, XG, DZ, 如意, 豪华 and 辣椒. 电影天堂 (`caiji.dyttzyapi.com`) and 番号 (`fhapi9.com`) show as unavailable from Jerry's PC, though both answered from the cloud.
- **How importing works:** the web import (`POST /api/sources` `sourceImport`) only accepts a single native package, `{schemaVersion, manifest, code, updateUrls}`. It refuses subscription lists ("import it under Sources on mobile or desktop"). The Windows source manager converts subscriptions with `build_maccms_package` in `src-tauri/src/source/subscription.rs`, and that path is HTTPS only. I built the packages the same way: the manifest plus the shared `MACCMS_ADAPTER_BODY_JS` with `API_URL`/`API_ORIGIN` prepended. Ids are `maccms.<host>`. Re-importing with a higher `version` updates a source in place.
- **Systemic limit found:** manifest validation caps `catalog.channels` at 24 (`manifest.rs`; the subscription importer also uses `MAX_PROBED_CHANNELS = 24`). It keeps the first 24 leaf categories in API order. Short-drama categories are usually listed last, so they get dropped. Of the 52 installed MacCMS sources, only 红牛 and U酷 kept 短剧. For example, 量子 has 短剧 and AI漫剧 upstream but shows neither. My packages list the short-drama categories first. 天涯 still lost `ai短剧` (id 73) after import, but kept 短剧 and the six drama genres. Possible fix: re-import existing MacCMS sources with the drama categories ordered first, or have the web server add categories from live `ac=list`.

### Claude, December 18, 2026: "Edit sources and groups" layout

- The organizer is its own component, `web/SourceOrganizer.tsx`. It opens from Change source → "Edit sources and groups".
  - Left column: All sources, Regular sources, and each group with a count. ✎ renames a group inline, ✕ deletes an empty group, and a "New group" box sits underneath. Clicking a group filters the list.
  - Right column: a compact list with one row per source (checkbox, name, one-line description, an "edited" tag if you changed it, the current group, Edit). Edit opens the name/description editor inline.
  - Bulk move: tick several sources (or the select-all box), choose a group, then "Move selected". This uses the new `assignMany` action in `server/web-source-groups.mjs` (`{action:"assignMany", sourceIds, groupId}`).
- Layout note: `.organizer-groups` needs `grid-template-columns: minmax(0,1fr)`, or the new-group input widens the column. `.source-picker .toolbar input` stretches checkboxes, so the organizer overrides it.
- I merged this with the other thread's `server/index.mjs` (the MacCMS categories) instead of overwriting it.

### Claude, December 18, 2026: endless scrolling

- Discover, Favorites and Continue watching load the next page when you get near the bottom. An IntersectionObserver on the `.pagination` row calls `loadMore()`, which sets `appendRef` and bumps `page`. The list effect adds the new page to the end (skipping duplicate ids) instead of replacing it. Any other change (tab, search, category, order) still goes back to page 1 and replaces the list. A "Load more" button stays as a fallback, and the end of the list says "That's everything (N shown)". Discover's per-page Order menu now sorts everything that's been loaded.

### Claude, December 18, 2026: all categories for MacCMS sources, and source descriptions

- **24-category cap fixed in the web server, for every source.** Native packages may list at most 24 `catalog.channels`, and the host's `category` call passes any id straight through to the site. New `server/maccms-categories.mjs` reads each MacCMS source's API address from its installed package (`%APPDATA%\com.hghubx.app\sources\<id>\releases\<ver>\package.json`, `const API_URL = ...`; falls back to `<origin>/api.php/provide/vod`). It fetches `ac=list` through `network.mjs` `request` (HTTPS, public IPs only), keeps the leaf categories, and serves them all as `catalog.channels`, with `categoriesFrom: "site"` and `categoryCount`. Order: AI dramas, then other short-drama categories, then the site's order. "AI换脸" (face swap) doesn't count as an AI drama. It's wired into `syncScope()` and `GET /api/sources` in `server/index.mjs`. Results are cached in `<data>/maccms-categories.json`: refreshed daily, retried hourly after a failure, the active source first. A failed site keeps its installed list. Tests are in `server/maccms-categories.test.mjs` (in `test:web`). After the first restart, 58 of 60 MacCMS sources had full lists, often 35–65 categories.
- Errors recorded there: 电影天堂 "Local or reserved network target blocked" (Jerry's DNS resolves it to a reserved IP), 猫眼 HTTP 500 (site down).
- `server/catalog-glossary.json`: added short-drama genre terms (脑洞 "Wild premise", 女恋总裁/言情总裁 "CEO romance", 闪婚离婚, 重生民国, 穿越年代, 成长逆袭 and others). Several old labels were poor ("brain hole", "War god"). Takes effect after a restart.
- **Descriptions:** wrote English descriptions for all 63 sources through `POST /api/source-profiles` (saved in `<data>/source-custom.json`). They say what each source has, especially its short-drama and AI categories, and which sources are copies of the same catalog. Copy file: project files `hghubx-sources/source-descriptions-2026-12-18.json`. Duplicate groups: 1080/YY/优质; 无尽 ×3; 最大点播/最大资源/快车/闪电/鸭鸭; 金鹰点播/金鹰资源/极影2/虎牙 (新浪 and 速播 share their short-drama feed); 极速 = 豪华; 红牛 ×2; 量子 ×2; 非凡 ×2; 樱花 ×2; 18+: 玉兔 = 老色逼, jkun = 黑料.
- Best general sources for short dramas: 巨量 (65 categories), 1080 family, Wujin, Zuida, 暴风, XG, 天涯.

### Claude, December 18, 2026: source health check and adding sources from the web page

- **Health:** `SourceProfiles` (server/source-profiles.mjs) now records why a check failed. The host's `sourceOverview` check only reports "nothing came back". For MacCMS sources, `index.mjs` also runs `probeSource`, which fetches the site's own `ac=list` through `network.mjs`. That separates a dead site from a DNS block ("Local or reserved network target blocked" means the PC's DNS points the host at a private address), a 5xx error, a timeout, or a block page. `explain()` turns these into plain-English reasons.
  - Statuses: `checked`, `limited` (the site's API answers but the host's first page is empty), and `unavailable`. Records now carry `checkError`, `failCount` and `lastOkAt`.
  - Failing sources are re-checked sooner (30 min, doubling up to 24 h) instead of waiting a full day.
  - `POST /api/source-profiles {action:"recheck", id?}` forces a check now.
  - In the UI: each organizer row has a colored dot, the sidebar has a "Not working (n)" view, there's a "Check all sources now" button, and each source's editor shows the reason plus "Check again". The source picker cards show the same status.
- **Adding sources:** `server/source-add.mjs` and `POST /api/sources {action:"sourceAdd", input}`. It accepts a bare site (`tyyszy.com` becomes `https://tyyszy.com/api.php/provide/vod`), an API address, several lines, or a LunaTV `api_site` / TVBox `sites` list.
  - Each site is probed with `ac=list` before anything is installed. Installed hosts are skipped.
  - It builds the same package as `build_maccms_package`. The adapter JS is read at runtime from `src-tauri/src/source/subscription.rs`, so it stays in sync with the app. Categories are ordered by `leafChannels` (AI and short-drama first, capped at 24).
  - The package goes to the native `sourceImport`. This action skips the "finish downloads first" guard because it never changes the active source.
  - Only HTTPS works; `http://` addresses are upgraded to https. This is a host limit.
  - Web UI: `web/AddSources.tsx` appears in the organizer ("+ Add sources") and in Settings → Sources. It routes native packages and share codes to `sourceImport` and everything else to `sourceAdd`, then lists the result for each site.

### Claude, December 22, 2026: one window instead of two

- Jerry asked for one window. The English edition is now a tab inside the Windows app: **English** and **Original app** buttons in the title bar. It opens on English. The iPad/LAN address and the server are unchanged.
- **How it works:** `openLibrary` (`src-tauri/src/web_bridge.rs`) used to open a second window. On Windows it now calls `src-tauri/src/library_tab.rs`, which adds the English page as a child WebView of the main window, below the 44 px title bar. The label is still `english-library`, so the navigation guard and the IPC block apply as before. macOS and Linux builds keep the second window.
  - The title bar (`src/app/shell/DesktopWindowBar.tsx`) draws the buttons from `src/shared/model/libraryTab.ts` (command `library_tab`, event `hg:library-tab`).
  - Switching tabs pauses the video in the tab you leave. Full-screen video uses the whole window.
  - Site verification switches to Original app while its prompt is open, then back. Importing a source file or link also switches to Original app.
  - Links to other sites from the English tab open in the normal browser.
  - With a second WebView in the window, `get_webview_window("main")` returns None. Use `get_window("main")` or `get_webview("main")`.
- **New binary:** `runtime.local\native\3.8.2-one-window\hghubx.exe`, with `WebView2Loader.dll` beside it (required). `settings.cmd` selects it unless `HGHUB_NATIVE_EXE` is already set. The old binary is still in `native\3.8.2`, and `start-web-two-windows.cmd` runs it.
- **How it was built (cloud container, no Windows needed):** `pnpm run build`, then in a scratch copy set `crate-type = ["rlib"]` in `src-tauri/Cargo.toml` (the DLL target exceeds the MinGW export limit) and run `cargo build --locked --release --features custom-protocol --target x86_64-pc-windows-gnu` with `gcc-mingw-w64-x86-64` installed. The MSVC build described above should also work and doesn't need the loader DLL.
- **Checked:** the Windows build compiles and links, type checks, i18n checks, `test:web` (32 pass), the home-controls browser test, and the title bar buttons in Chromium with a mocked host. **Not checked:** the new exe has not been run on Windows yet.

### Claude, December 22, 2026: updated to upstream 3.9.3

- Jerry asked to bring in the original's changes, then the one-window change on top. Branch `claude/project-thread-42tbdv` on the fork = `claude/household-polish` + upstream `main` at 3.9.3 (`97b4c26`) + the one-window branch `claude/project-thread-8ifz3k`. Continue from this branch.
- The only conflict was `docs/subsystems/playback.md` (both sections kept). Upstream doesn't touch `server/` or `web/`, so the English edition itself is unchanged. What's new for it comes from the native app: interrupted HLS segments resume, and dead connections are dropped after sleep or idle. Direct MP4 downloads don't resume.
- Upstream added `source_search` and `source_video_detail`, which read a source without activating it. They're a starting point for searching several sources, or browsing one source while downloading from another. The web bridge doesn't expose them yet.
- **Binary:** `runtime.local\native\3.9.3-one-window\hghubx.exe` with `WebView2Loader.dll` beside it, selected by `runtime.local\settings.cmd`. Built as described in the one-window section above.
- **Going back:** `start-web-3.8.2.cmd` runs the previous one-window app and `start-web-two-windows.cmd` the older two-window app. The older binaries were not touched. The matching older source is branch `claude/project-thread-8ifz3k`.
- **Checked:** type checks, i18n, `test:web` (32), `test:web:browser` (2), the home-controls browser test, and the Windows build. **Not checked:** the new exe has not been run on Windows, and no real source was tried.
- **This PC's copy:** matched the one-window branch (apart from Windows line endings) before the update. The five changed `.github` files could not be copied here, and `CLAUDE.md` plus four `docs/investigations` files that upstream removed are still here. None of that affects the app.

### Claude, December 28, 2026: new-episode check for saved shows

- Jerry asked how to know when a saved show gets new episodes, or make the app check. Browse → **New episodes** now lists every saved show (favorites and completed downloads, from every source), with a "Check for new episodes now" button. Favorites has the same button. New counts also appear on the Browse tab, on Favorites and Discover cards, and on Library posters.
- **Server:** `server/episode-checks.mjs`, `GET/POST /api/episode-checks` (`{action:"check"}`, `{action:"seen", sourceId, id, count?}`, `{action:"seen", all:true}`). Records are in `<data>/episode-checks.json`. It runs in full every 6 hours while the server is up. Each minute it also picks up newly saved shows.
- MacCMS sites are asked directly (`ac=detail&ids=1,2,…`, 20 shows per request, through `network.mjs`), so their source doesn't have to be active. If the site can't be reached that way, or the source isn't MacCMS, the show is read through the native host, which only works while that source is active. Other-source shows are marked as waiting until then.
- The first successful check of a show is only a baseline, so nothing is "new" at first. Downloads that stop before the latest episode are listed separately under "More episodes than you've downloaded". Opening a show, queueing its new episodes, or "Mark as seen" clears the count.
- `countEpisodes` repeats the adapter's play-list choice (`parseEpisodes` in `subscription.rs`). A test compares the two, so it fails if an upstream update changes the adapter.
- Favorites saved in the Original app tab are a separate list and aren't included. That app has its own refresh on its favorites page.
- **Checked:** `test:web` (39), `test:web:browser` (2), and the page in Chrome with a mocked source host. **Not checked:** real sites from Jerry's PC.
- Only `server/`, `web/`, `dist-web/` and `package.json` changed, so no new exe is needed. Branch `claude/project-thread-iqhd59`, on top of `claude/project-thread-42tbdv`.

### Claude, December 28, 2026: folder renamed to HGHubX

- Jerry renamed `E:\Scripts\HBHubX` to `E:\Scripts\HGHubX`. No app files needed editing: the launchers, `settings.cmd` and the server find files relative to the folder.
- The old path remains in the Whisper Python environment's `pyvenv.cfg` and `activate` scripts, and in old Rust build output. The app runs `runtime.local\whisper\Scripts\python.exe` directly, so it isn't expected to be affected. To install packages there, use `python.exe -m pip`, not `pip.exe`, which may still point to the old path.
- **Not checked:** subtitle generation since the rename, and anything outside this folder that may use the old path, such as desktop shortcuts or the Codex `outputs\Start-HGhubX.cmd` wrapper.

### Claude, December 28, 2026: subtitle queue can't get stuck

- Jerry reported a video without speech that stayed in the subtitle queue with no way to remove it. It was recorded as a failure, and Retry reused the same empty transcript, so it failed again every time.
- **No speech is now a finished state** (`subtitles.status = "no-speech"`), not an error. This also covers videos with no audio track. These leave the queue, show "No speech found" in Downloads, and don't count as missing subtitles in the Library sort. Old failures of this kind are converted when the server starts. Asking again from Downloads listens again from scratch.
- **Every queue entry has a Remove button**, including the one being worked on, plus "Remove failed" and "Remove all". API: `DELETE /api/subtitles/<key>` and `DELETE /api/subtitle-queue[?only=failed]`. Videos are kept. Removing a rebuild brings back the earlier finished subtitles.
- Removing the active job kills recognition or abandons the translation request, then the next episode starts. Deleting a download that is having subtitles made now stops them first instead of being refused.
- **Other ways it could stick, fixed too:** a missing video file left the entry "in progress" until restart; an invalid recorded media path stopped the whole queue; subtitles waited forever for a download that had failed or been cancelled; and one stuck recognition could hold the queue for 4 hours (now 30 minutes plus 8 times the video's length, 4 hours at most).
- Inside `server/subtitles.mjs`, the worker writes to its own `state` object, which is detached from the job once it's removed. Check `exists()` after every `await`.
- **Checked:** `test:web` (50, with new `server/subtitles.test.mjs`), `test:web:browser` (2), and the page in Chromium with a stand-in recognizer. **Not checked:** real Whisper, OCR or Ollama on Jerry's PC.
- Only `server/`, `web/`, `dist-web/`, `docs/` and `package.json` changed, so no new exe. Branch `claude/project-thread-gvdooh`, on top of `claude/project-thread-iqhd59`.

### Claude, December 28, 2026: change sources while downloads run

- Jerry asked to be able to change sources while something is downloading. The running download, everything queued, and batches now keep going from their own source. Downloads from another source can also be retried without switching back.
- **How it works:** the web server marks a download's playback and episode-list lookups with `background: true`, and adds `dl=<source id>` to its media requests (`server/catalog.mjs`, `library.mjs`, `batches.mjs`). The Windows app (`web_bridge.rs`, `read_for_download`) then reads that source whether or not it's active, and runs its media requests inside a *download scope* (`src-tauri/src/media_scope.rs`).
  - The scope supplies the source's own line (default `Referer`) and HLS unwrap rule. Playback headers, inline playlists, decryption keys and media cookies registered in a scope are kept when the active source changes (`media_referer::clear`, `media_session::source_changed`). They expire after 6 hours instead, or after 5 idle minutes for media cookies.
  - Task-local state is lost in `tokio::spawn`. Wrap new spawned media work in `media_scope::inherit`.
- **Needs the matching exe.** The app reports `backgroundDownloads: true` in its `sources` answer. With an older exe the server keeps the old "finish or cancel" message.
- A site that needs verification can only be verified while its source is active. Such a download fails with that message. Activate the source, verify, then retry.
- After a switch, the download in progress loses its read-ahead for the rest of that file, so it may run a little slower. The next one is normal.
- **Checked:** `test:web` (52, including `server/source-switch.test.mjs`, which switches sources in the middle of a download with a stand-in for the Windows app), `test:web:browser`, the native tests, and a Windows type check. **Not checked:** real sources, or the new exe on Windows.
- Branch `claude/project-thread-g5balk`, on top of the 3.10.0 merge (`claude/project-thread-42tbdv`).

### Claude, December 28, 2026: updated to upstream 3.10.0

- Jerry asked to bring the app up to date with the original (zxsos/HGhubX). Release **v3.10.0** (464bb9e) is merged on `claude/project-thread-42tbdv`, together with the source-change work above, the new-episode check and the subtitle fix. Start new work from this branch.
- Upstream's `main` had a few unreleased commits after the release (its own media libraries and direct playback). They were left out on purpose; they come with the next release.
- Conflicts: `src/index.css` and `src/features/settings/SourceQuickSwitcher.tsx`. Upstream still doesn't touch `server/` or `web/`.
- **Playback cookies:** 3.10.0 captures a source's cookies while it answers a play request and marks the media address with `#hg-media-...`. The web bridge's `play` action now goes through `media_session::playback` too. Don't strip that ending, and match file extensions with `(?:[?#]|$)`.
- **Installed at** `runtime.local\native\3.10.0-one-window`, selected in `runtime.local\settings.cmd`. **Going back:** close the app and run `start-web-3.9.3.cmd`.
- **Checked:** type check, `test:web` (52), `test:web:browser` (2), home controls test, and the Windows release build. **Not checked:** the new exe on Windows, or real sources.

### Claude, December 28, 2026: queue controls and the Activity page

- Jerry asked for fully manageable queues, and a place on screen that shows what happened and when.
- **Queues** (`web/Queues.tsx`, `server/queues.mjs`, `GET/POST /api/queue` with `{queue, action, keys | show | all}`):
  - Downloads: pause/resume, download next, move to the end, cancel an episode, a show or everything, retry one or all failed, clear the failed list. Pausing lets the episode in progress finish, because direct MP4 downloads can't resume. Retry now reuses the same entry instead of adding a second one.
  - Subtitles: pause/resume, do next, move to the end, retry failed, remove. Pausing stops the episode in progress and puts it back at the front; finished steps are kept.
  - Batches: stop, continue, do next, try unreadable titles again, remove. Cancelling a show also takes it out of a batch that is still adding it, and "Cancel everything" stops all batches.
  - Pause is remembered across restarts in `<data>/queue-settings.json`.
- **Activity** (new main tab, `web/Activity.tsx`, `server/activity.mjs`, `GET/DELETE /api/activity`): what is running now, for how long, and a rough time for what's waiting; below it a history with times, filters and "Problems only". Stored in `<data>/activity.jsonl`, latest 5,000 events or so. It starts empty: nothing from before this version is known.
- To record something new, call `library.log(area, level, text, {job, detail, ...})`, or `activity.add` in `index.mjs`. Level `done` with `ms` feeds the time estimates, so use it only for one finished episode.
- **Subtitle step times** are on the job: `subtitles.steps = [{step, at, ms}]`, set with `step()`, or `startStep()`/`endStep()` for steps that overlap. The next episode comes from `Subtitles.waiting()`.
- **Checked:** `test:web` (59, with new `server/queues.test.mjs`), `test:web:browser` (2), and the pages in Chromium with sample shows and a stand-in recognizer. **Not checked:** real downloads, Whisper or Ollama on Jerry's PC.
- Only `server/`, `web/`, `dist-web/`, `package.json` and `notes.md` changed, so no new exe. Branch `claude/project-thread-hoyieq`, on top of `claude/project-thread-42tbdv`.

### Claude, December 28, 2026: faster subtitles

- Jerry asked why subtitles are slow (about 3 in the time 100 episodes downloaded) and why his graphics cards aren't used. Speech recognition was fixed to the processor, steps ran strictly one after another, and only one Ollama server got one line at a time.
- **Privacy:** Jerry doesn't want Claude looking in the downloads folder. Use `subtitle-timings.cmd` (`scripts/subtitle-timings.mjs`), which prints step times only, and let him share the output.
- **Speech on the graphics card:** `scripts/transcribe.py --device auto|cuda|cpu`. `auto` uses the card only when the libraries from `setup-graphics-card.cmd` are installed (`scripts/graphics_libraries.py`), because cuDNN kills the process when its files are missing. Errors fall back to the processor. A crash (exit code other than 1) switches to the processor until restart. The transcript records `device`.
- **Overlap:** `Subtitles.recognize()` runs Whisper and OCR together and only writes the cache files. `readAhead()` runs it for the next episodes while one is translated. `this.ahead` is that episode; its status stays "queued". `busy()` lists files that must not be moved, `release(key)` stops work on one, `stop()` stops both.
- **Several Ollama servers:** `HGHUB_TRANSLATION_HELPERS` (`server/translation.mjs`, lanes). A helper needs the same model as the main server. Lines, story passages and scenes are sent in parallel, one per server.
- Prompts, models and the amount of on-screen text that is read are unchanged. The story notes now come first in each line's request, so the server can reuse them.
- **Checked:** `test:web` (65), `test:web:browser` (2), with stand-ins for Whisper, OCR and Ollama. **Not checked:** real Whisper on the 5090, the setup script on Windows, or real speed.
- Branch `claude/project-thread-wdzqah`, on top of `claude/project-thread-hoyieq`.
