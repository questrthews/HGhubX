import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { chromium } from "playwright-core";
import { Library } from "./library.mjs";
const browserPath = process.env.HGHUB_CHROMIUM || [
  "C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium",
].find((file) => fs.existsSync(file));

async function checkScrubbing(page) {
  const video = page.locator("video"), timeline = page.getByRole("slider", { name: "Video timeline" });
  await page.waitForFunction(() => document.querySelector("video")?.duration > 10);
  await video.evaluate((v) => v.pause());
  await timeline.focus();
  await timeline.press("Home");
  await timeline.press("ArrowRight");
  await page.waitForFunction(() => Math.abs(document.querySelector("video").currentTime - 5) < .2);
  await page.locator(".video-gesture").scrollIntoViewIfNeeded();
  const box = await page.locator(".video-gesture").boundingBox();
  const x = box.x + box.width * .4, y = box.y + box.height * .4;
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x + box.width * .1, y, { steps: 8 });
  await page.mouse.up();
  const coarse = await video.evaluate((v) => v.currentTime);
  assert.ok(coarse > 5.7, `horizontal drag did not seek: ${coarse}`);
  assert.equal(await video.evaluate((v) => v.paused), true);
  await timeline.focus(); await timeline.press("Home"); await timeline.press("ArrowRight");
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x + 10, y);
  await page.mouse.move(x + 10, y + 80);
  await page.mouse.move(x + 10 + box.width * .1, y + 80, { steps: 8 });
  await page.getByText("Fine scrubbing · 25% speed", { exact: true }).waitFor();
  await page.mouse.up();
  const fine = await video.evaluate((v) => v.currentTime);
  assert.ok(fine > 5 && fine - 5 < (coarse - 5) * .6, `fine scrubbing was not slower: ${fine} / ${coarse}`);
  // Cancelling a drag restores the original position and pause state.
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x + box.width * .1, y, { steps: 4 });
  await page.locator(".video-gesture").dispatchEvent("pointercancel", { pointerId: 1 });
  await page.mouse.up();
  assert.ok(Math.abs((await video.evaluate((v) => v.currentTime)) - fine) < .2);
  assert.equal(await video.evaluate((v) => v.paused), true);
  await video.evaluate(async (v) => { v.muted = true; await v.play(); });
  const bar = await timeline.boundingBox();
  await page.mouse.move(bar.x + bar.width * .25, bar.y + 22); await page.mouse.down();
  await page.waitForFunction(() => document.querySelector("video").paused);
  await page.mouse.move(bar.x + bar.width * .5, bar.y + 22); await page.mouse.up();
  await page.waitForFunction(() => !document.querySelector("video").paused);
  await video.evaluate((v) => v.pause());
  // Fullscreen retains the media element, position and pause state.
  const handle = await video.elementHandle();
  const before = await video.evaluate((v) => v.currentTime);
  await page.getByRole("button", { name: "Fullscreen", exact: true }).click();
  await page.getByRole("button", { name: "Exit fullscreen", exact: true }).click();
  assert.equal(await handle.evaluate((v) => v === document.querySelector("video")), true);
  assert.ok(Math.abs(await video.evaluate((v) => v.currentTime) - before) < .2);
  assert.equal(await video.evaluate((v) => v.paused), true);
  assert.equal(await page.getByText("Tap Play to resume playback.", { exact: true }).count(), 0);
}
test("English UI: responsive browsing, translation, favorites and selected episode downloads", async (t) => {
  if (
    !browserPath || !fs.existsSync(browserPath) ||
    !fs.existsSync("dist-web/index.html")
  ) {
    t.skip("Build the web app and install Chromium to run browser checks");
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hghub-browser-"));
  const child = spawn(process.execPath, ["server/index.mjs"], {
    env: { ...process.env, HGHUB_DATA: dir, HGHUB_PORT: "0", HGHUB_HOST: "127.0.0.1", HGHUB_REQUIRE_PASSWORD: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (b) => (log += b));
  let browser;
  try {
    const deadline = Date.now() + 10000;
    while (!/HGhubX English: http:\/\/127.0.0.1:\d+/.test(log)) {
      if (Date.now() > deadline) throw Error(log);
      await new Promise((r) => setTimeout(r, 30));
    }
    const base = /HGhubX English: (http:\/\/127.0.0.1:\d+)/.exec(log)[1];
    const password = /password \(save it\): (\S+)/.exec(log)[1];
    browser = await chromium.launch({
      executablePath: browserPath,
      args: ["--no-sandbox"],
    });
    const page = await browser.newPage({
      viewport: { width: 1024, height: 768 },
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const video = {
      id: 1,
      title: "中文标题",
      description: "中文说明",
      episode_count: 3,
      tags: ["中文标签"],
      author: { id: 10, name: "Creator" },
    };
    let state = {
      favs: [],
      history: [],
      blockedTags: [],
      blockedCreators: [],
      searchHist: [],
      hideWatched: false,
    };
    let jobs = [];
    await page.route("**/api/**", async (route) => {
      const req = route.request(),
        u = new URL(req.url());
      let data = {};
      if (u.pathname === "/api/status")
        data = {
          translation: {
            provider: "ollama",
            configured: true,
            model: "fixture",
          },
          quotaGB: 20,
        };
      else if (u.pathname === "/api/state") {
        if (req.method() === "POST")
          state = { ...state, ...req.postDataJSON() };
        data = state;
      } else if (u.pathname === "/api/translate")
        data = {
          text:
            req.postDataJSON().text === "中文说明"
              ? "English description"
              : "English title",
        };
      else if (u.pathname === "/api/catalog") {
        const a = req.postDataJSON();
        data =
          a.action === "detail"
            ? video
            : a.action === "play"
              ? { video_url: "" }
              : { items: [video], pagination: { pages: 1 } };
      } else if (u.pathname === "/api/storage") {
        data = { directory: "E:/FixtureMedia", internalDirectory: "C:/FixtureStaging" };
      } else if (u.pathname === "/api/download-batches") {
        data = [];
      } else if (u.pathname === "/api/downloads") {
        if (req.method() === "POST")
          jobs.push({
            ...req.postDataJSON(),
            key: String(jobs.length),
            status: "queued",
            progress: 0,
            bytes: 0,
          });
        data = jobs;
      }
      await route.fulfill({ json: data });
    });
    // Exercise the UI with fixtures, then verify real authentication separately below.
    await page.goto(base);
    await page.getByRole("heading", { name: "Discover" }).waitFor();
    await page.getByRole("heading", { name: "English title" }).waitFor();
    await page.getByRole("button", { name: "Favorite 中文标题", exact: true }).click();
    assert.deepEqual(state.favs, [1]);
    await page
      .getByRole("button", { name: /English title.*3 episodes/ })
      .click();
    await page.getByRole("heading", { name: "English title" }).waitFor();
    await page.getByText("English description", { exact: true }).waitFor();
    await page
      .getByRole("button", { name: "Download episode", exact: true })
      .click();
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].ep, 1);
    assert.equal(jobs[0].quality, "auto");
    await page.getByText("Select episodes to download").click();
    await page.locator(".episodes input").nth(1).check();
    await page.getByRole("button", { name: "Queue 1 selected" }).click();
    assert.equal(jobs[1].ep, 2);
    await page.getByRole("button", { name: /^Downloads(?: \(\d+\))?$/ }).click();
    await page.getByRole("button", { name: /^Downloading(?: \(\d+\))?$/ }).click();
    await page.getByText("Episode 2 · best available · queued").waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Browse", exact: true }).click();
    await page.getByRole("heading", { name: "Discover" }).waitFor();
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    assert.deepEqual(errors, []);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await Promise.all([
      page.waitForResponse((response) => response.url().endsWith("/api/state") && response.request().method() === "POST"),
      page.getByLabel("Convert new downloads to HEVC to save space").click(),
    ]);
    assert.equal(state.convertToHevc, true);
    // Verify the real sign-in UI separately, without fixtures.
    const login = await browser.newPage();
    await login.route("**/api/catalog", (route) =>
      route.fulfill({ json: { items: [], pagination: { pages: 1 } } }),
    );
    await login.goto(base);
    await login.getByLabel("Server access password").fill(password);
    await login.getByRole("button", { name: "Sign in", exact: true }).click();
    await login.getByRole("heading", { name: "Discover" }).waitFor();
  } finally {
    await browser?.close();
    child.kill();
    await new Promise((r) => child.once("exit", r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("password-free local edition opens, plays and saves through the real offline HTTP endpoint", async (t) => {
  if (!browserPath || !fs.existsSync(browserPath) || !fs.existsSync("dist-web/index.html")) {
    t.skip("Build the web app and install Chromium to run browser checks");
    return;
  }
  if (spawnSync("ffmpeg", ["-version"]).status !== 0) {
    t.skip("FFmpeg is required");
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hghub-offline-browser-"));
  let child, browser;
  try {
    const fixture = path.join(dir, "fixture");
    fs.mkdirSync(fixture);
    const generated = spawnSync("ffmpeg", [
      "-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=320x568:r=24,drawbox=x=60:y=184:w=200:h=200:color=white:t=8",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
      "-t", "12", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
      "-f", "hls", "-hls_time", "1", "-hls_list_size", "0", path.join(fixture, "index.m3u8"),
    ], { windowsHide: true });
    assert.equal(generated.status, 0, generated.stderr.toString());
    const lib = new Library(path.join(dir, "downloads"), {
      minFreeGB: 0,
      fetchResource: async (raw, opts) => {
        const bytes = fs.readFileSync(path.join(fixture, path.basename(new URL(raw).pathname)));
        opts.onChunk?.(bytes);
        return { url: raw, bytes };
      },
    });
    const job = lib.add({ id: 1, ep: 1, title: "Playback test fixture" });
    await lib.pump(async () => ({ video_url: "https://fixture.example/index.m3u8" }));
    assert.equal(job.status, "complete", job.error);
    child = spawn(process.execPath, ["server/index.mjs"], {
      env: { ...process.env, HGHUB_DATA: dir, HGHUB_PORT: "0", HGHUB_HOST: "127.0.0.1", HGHUB_TRANSLATOR: "off", HGHUB_REQUIRE_PASSWORD: "0" },
      stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    });
    let log = "";
    child.stdout.on("data", (b) => (log += b));
    child.stderr.on("data", (b) => (log += b));
    const deadline = Date.now() + 10000;
    while (!/HGhubX English: http:\/\/127.0.0.1:\d+/.test(log)) {
      if (Date.now() > deadline || child.exitCode !== null) throw Error(log);
      await new Promise((r) => setTimeout(r, 30));
    }
    const base = /HGhubX English: (http:\/\/127.0.0.1:\d+)/.exec(log)[1];
    assert.equal(log.includes("First-run access password"), false);
    assert.equal(fs.existsSync(path.join(dir, "access.json")), false);
    browser = await chromium.launch({ executablePath: browserPath, args: ["--no-sandbox"] });
    const page = await browser.newPage({ acceptDownloads: true });
    await page.route("**/api/catalog", (route) => route.fulfill({ json: { items: [], pagination: { pages: 1 } } }));
    await page.goto(base);
    // A completed download opens the Library first; switch to Browse.
    await page.getByRole("heading", { name: "Library" }).waitFor();
    await page.getByRole("button", { name: "Browse", exact: true }).click();
    await page.getByRole("heading", { name: "Discover" }).waitFor();
    assert.equal(await page.getByLabel("Server access password").count(), 0);
    const status = await page.request.get(`${base}/api/status`);
    assert.equal(status.status(), 200);
    assert.equal((await status.json()).requirePassword, false);
    const crossOrigin = await page.request.post(`${base}/api/state`, {
      headers: { Origin: "https://example.com" }, data: { hideWatched: true },
    });
    assert.equal(crossOrigin.status(), 403);
    await page.getByRole("button", { name: /^Downloads(?: \(\d+\))?$/ }).click();
    await page.getByRole("button", { name: "Finished", exact: true }).click();
    await page.getByRole("button", { name: "Play offline copy", exact: true }).click();
    await page.locator("video").evaluate(async (video) => {
      video.muted = true;
      await video.play();
    });
    await page.waitForFunction(() => {
      const video = document.querySelector("video");
      return video && video.currentTime > 0.3 && video.videoWidth === 320 && video.videoHeight === 568 && !video.error;
    });
    assert.equal(await page.locator("video").evaluate((video) => getComputedStyle(video).objectFit), "contain");
    await checkScrubbing(page);
    if (process.env.HGHUB_TEST_SCREENSHOT) {
      await page.locator("video").evaluate((video) => video.pause());
      await page.locator(".video-player").screenshot({ path: process.env.HGHUB_TEST_SCREENSHOT });
    }
    const response = await page.request.get(`${base}/offline/${job.key}`, { headers: { Range: "bytes=0-99" } });
    assert.equal(response.status(), 206);
    assert.equal((await response.body()).length, 100);
    const suffix = await page.request.get(`${base}/offline/${job.key}`, { headers: { Range: "bytes=-100" } });
    assert.equal(suffix.status(), 206);
    assert.equal((await suffix.body()).length, 100);
    const downloadEvent = page.waitForEvent("download");
    await page.getByRole("link", { name: "Save MP4 to this device" }).click();
    const download = await downloadEvent;
    assert.equal(await download.failure(), null);
    assert.equal(fs.statSync(await download.path()).size, job.bytes);
    await page.setViewportSize({ width: 820, height: 1180 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    // Chromium touch injection exercises real pointer capture and touch-action handling.
    await page.getByRole("slider", { name: "Video timeline" }).press("Home");
    await page.getByRole("slider", { name: "Video timeline" }).press("ArrowRight");
    await page.locator(".video-gesture").scrollIntoViewIfNeeded();
    const touch = await page.context().newCDPSession(page);
    await touch.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
    const rect = await page.locator(".video-gesture").boundingBox();
    const point = { x: rect.x + rect.width * .4, y: rect.y + rect.height * .4 };
    await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: point.x + rect.width * .1, y: point.y }] });
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    assert.ok(await page.locator("video").evaluate((v) => v.currentTime) > 5.5);
    await touch.detach();
    const streamPage = await browser.newPage();
    const streamVideo = { id: 1, title: "Stream test fixture", episode_count: 3 };
    const playCalls = [], mediaCalls = [];
    let brokenEpisode = 0;
    let expireStandard = false;
    await streamPage.route("**/api/catalog", (route) => {
      const data = route.request().postDataJSON(), action = data.action;
      if (action === "play") {
        playCalls.push(data.ep);
        const version = playCalls.filter((ep) => ep === data.ep).length;
        return route.fulfill({ json: {
          video_url: `https://fixture.example/index.m3u8?episode=${data.ep}&version=${version}&codec=standard`,
          video_url_hevc: `https://fixture.example/${data.ep === 1 && version === 1 ? "expired" : "index"}.m3u8?episode=${data.ep}&version=${version}&codec=hevc`,
        } });
      }
      return route.fulfill({ json: action === "detail" ? streamVideo : { items: [streamVideo], pagination: { pages: 1 } } });
    });
    await streamPage.route("**/media?**", (route) => {
      const source = new URL(new URL(route.request().url()).searchParams.get("u"));
      mediaCalls.push(source.href);
      if (source.pathname.endsWith("expired.m3u8") ||
          expireStandard && source.searchParams.get("episode") === "1" && source.searchParams.get("version") === "2" && source.searchParams.get("codec") === "standard" ||
          Number(source.searchParams.get("episode")) === brokenEpisode)
        return route.fulfill({ status: 403, json: { error: "Upstream HTTP 403" } });
      const bytes = fs.readFileSync(path.join(fixture, path.basename(source.pathname)));
      if (source.pathname.endsWith(".m3u8")) {
        const body = bytes.toString().split(/\r?\n/).map((line) => line && !line.startsWith("#")
          ? `/media?u=${encodeURIComponent(new URL(line + source.search, source).href)}` : line).join("\n");
        return route.fulfill({ body, contentType: "application/vnd.apple.mpegurl", headers: { "Cache-Control": "private, max-age=60" } });
      }
      return route.fulfill({ body: bytes, contentType: "video/mp2t" });
    });
    await streamPage.goto(base);
    // With downloads and no active source, the app opens the offline Library first.
    await streamPage.getByRole("heading", { name: "Library" }).waitFor();
    await streamPage.getByRole("button", { name: "Browse", exact: true }).click();
    await streamPage.getByRole("button", { name: /Stream test fixture.*3 episodes/ }).click();
    await streamPage.locator("video").waitFor();
    assert.deepEqual(playCalls, [1]); // Nothing is prepared merely by opening details.
    await checkScrubbing(streamPage);
    assert.deepEqual(playCalls, [1, 2]); // Only the immediately following episode.
    assert.ok(mediaCalls.some((raw) => new URL(raw).searchParams.get("episode") === "2"));
    assert.equal(mediaCalls.some((raw) => new URL(raw).searchParams.get("episode") === "2" && new URL(raw).pathname.endsWith(".ts")), false);
    const mediaElement = await streamPage.locator("video").elementHandle();
    const savedPosition = await streamPage.locator("video").evaluate((v) => v.currentTime);
    // Simulate an expired source while paused, then verify fresh credentials keep position and pause state.
    const refreshed = streamPage.waitForResponse((response) => {
      const request = response.request();
      return response.url().endsWith("/api/catalog") && request.postDataJSON()?.action === "play" && request.postDataJSON().ep === 1;
    });
    await streamPage.getByLabel("Playback quality").selectOption("hevc");
    await refreshed;
    await streamPage.waitForFunction((position) => {
      const video = document.querySelector("video");
      return video.readyState >= 2 && Math.abs(video.currentTime - position) < .25 && video.paused;
    }, savedPosition).catch(async () => {
      throw Error(JSON.stringify({ savedPosition, playCalls, mediaCalls: mediaCalls.slice(-12), state: await streamPage.locator("video").evaluate((v) => ({ time: v.currentTime, ready: v.readyState, paused: v.paused, error: v.error?.code })), errors: await streamPage.getByRole("alert").allTextContents() }));
    });
    assert.equal(playCalls.filter((ep) => ep === 1).length, 2);
    assert.equal(await mediaElement.evaluate((v) => v === document.querySelector("video")), true);
    // The same recovery must resume playing when the user was playing.
    expireStandard = true;
    await streamPage.locator("video").evaluate(async (v) => { v.currentTime = 3; await v.play(); });
    const playingRefresh = streamPage.waitForResponse((response) => {
      const request = response.request();
      return response.url().endsWith("/api/catalog") && request.postDataJSON()?.action === "play" && request.postDataJSON().ep === 1;
    });
    await streamPage.getByLabel("Playback quality").selectOption("standard");
    await playingRefresh;
    await streamPage.waitForFunction(() => {
      const video = document.querySelector("video");
      return video.readyState >= 2 && video.currentTime >= 3 && video.currentTime < 8 && !video.paused;
    });
    assert.equal(playCalls.filter((ep) => ep === 1).length, 3);
    // Ending advances using the prepared metadata, without recreating fullscreen or the video element.
    await streamPage.getByRole("button", { name: "Fullscreen", exact: true }).click();
    await streamPage.locator("video").evaluate(async (v) => { v.currentTime = v.duration - .25; await v.play(); });
    await streamPage.waitForFunction(() => document.querySelector("select").value === "2");
    await streamPage.waitForFunction(() => document.querySelector("video").currentTime > .1 && !document.querySelector("video").paused);
    assert.equal(playCalls.filter((ep) => ep === 2).length, 1);
    assert.equal(await mediaElement.evaluate((v) => v === document.querySelector("video")), true);
    await streamPage.getByRole("button", { name: "Exit fullscreen", exact: true }).click();
    brokenEpisode = 3;
    await streamPage.getByRole("combobox", { name: /^Episode/ }).selectOption("3");
    await streamPage.getByRole("button", { name: "Retry playback", exact: true }).waitFor();
    assert.ok(playCalls.filter((ep) => ep === 3).length <= 3, "recovery kept refreshing a permanently broken source");
    const reportEvent = streamPage.waitForEvent("download");
    await streamPage.getByRole("button", { name: "Save playback report", exact: true }).click();
    const reportFile = await (await reportEvent).path();
    const report = JSON.parse(fs.readFileSync(reportFile, "utf8"));
    assert.ok(report.events.length <= 24);
    assert.equal(JSON.stringify(report).includes("fixture.example"), false);
    brokenEpisode = 0;
    await streamPage.getByRole("button", { name: "Retry playback", exact: true }).click();
    await streamPage.waitForFunction(() => document.querySelector("video").readyState >= 2);
  } finally {
    await browser?.close();
    if (child && child.exitCode === null) {
      const exited = new Promise((r) => child.once("exit", r));
      child.kill();
      await exited;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
