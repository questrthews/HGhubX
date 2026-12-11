# English household edition: Windows and iPad

This edition is based on current HGhubX 3.8.0 development code, with the English household library carried over from the earlier fork. The launcher starts the native Windows application and the local web service together. The native application keeps its source manager, subscriptions, site verification, account support, and current media engine. A second native window displays the English library; iPad Safari opens the same interface over your LAN.

## Start

Run `start-web.cmd` or the supplied `Start-HGhubX.cmd`. Keep the launcher and Windows app running while using Safari. Open `http://WINDOWS-LAN-IP:17651` on the iPad. No custom service password is required by default. Optional password protection remains available with `HGHUB_REQUIRE_PASSWORD=1`.

Machine settings are loaded from ignored `runtime.local/settings.cmd`. They select the local library folder, Ollama server and model, listening address, and optional FFmpeg paths. Downloads remain local on the Windows PC. The default folder is `%USERPROFILE%\HGhubX-Library`; set `HGHUB_DATA` to change it. A checkout move does not move that folder.

The combined edition requires Node 22+, FFmpeg/FFprobe, and a built native executable (`src-tauri/target/release/hghubx.exe` or `debug/hghubx.exe`). `HGHUB_NATIVE_EXE` can select a different built executable. The supervisor creates an ephemeral private bridge credential automatically; users never enter it. It stops the paired processes when either exits. Only one combined instance can run at a time.

## Sources

The newer upstream no longer includes its former catalog. Import a compatible HGhubX v1 package, share code or URL in Settings → Sources. The Windows source manager also handles compatible MacCMS/MoonTV/LunaTV/TVBox subscriptions and site verification. Imported packages use the existing native validation and QuickJS sandbox. No source scripts execute in Node or Safari. Source sign-in and interactive site verification happen in the Windows app and are shared by its plugin host.

Source packages and source updates are separate from application updates. There is no bundled official directory of working online sources. The public playback sample used during verification is a diagnostic clip, not a replacement catalog.

New web favorites and watch history are separated by source ID. The previous `state.json` remains intact; it is not attached to an unrelated source with potentially colliding numeric video IDs. Existing downloaded files remain visible and playable regardless of the active source. Offline positions belong to the downloaded file, and automatic next-episode playback only selects files from the same source. Retrying an old job requires its original source; legacy jobs cannot silently fetch the same numeric ID from a different plugin.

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

The private adapter binds only `127.0.0.1:17652`, requires an ephemeral capability, rejects browser Origins and dispatches an explicit subset of source actions. The isolated English native window only navigates to its exact loopback service origin and cannot invoke native commands. Native frontend Origin rules, CSP, source signature checks, DNS pinning and upstream network policy remain in force. The public-facing service defaults to loopback unless its launcher or `HGHUB_HOST` enables LAN access.

No router port forwarding is needed. As requested, password-free LAN users can manage the shared library; run it on your trusted home network. On 2026-12-11 the user confirmed that the public MP4 and HLS samples both play normally in iPad Safari over the LAN. This confirms the migrated transport path for those samples, not the former unavailable catalog.

## Migration verification (2026-12-11)

Native/frontend builds completed successfully. The existing custom backend suite passed 15 checks and browser suite passed 2 checks. Public MP4 and short HLS clips streamed, downloaded, replayed, and fully decoded with FFmpeg; the user confirmed both formats on the iPad. All three existing downloaded files retained their SHA-256 hashes and lengths. Ollama returned clean English text. i18n, language packs, relative documentation links, shell purity, and size budgets passed. The targeted Rust unit-test executable compiled but failed to start with Windows `0xc0000139 STATUS_ENTRYPOINT_NOT_FOUND`; no Rust unit-test pass is claimed.

## Quick source switching and source descriptions

Use **Change source** above browsing to search installed sources by English name, original name, host, or content type. Cards show the original name and hostname for disambiguation. Source switches use the same native source host and preserve per-source favorites/progress.

English source labels are cached through the configured translator and shared with the native source picker. User-chosen native aliases take priority. Content descriptions use actual listed categories and a cached sample of at most six recent catalog entries. Checks run one source at a time, once per day; failures remain clearly marked. They never activate an inactive source or download media. A sample describes what was observed, not everything the source might contain.
