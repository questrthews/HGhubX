import fs from "node:fs";
import path from "node:path";

// Everything a person can do to the three queues: downloads, subtitles and batches.
// A target is {keys: [...]}, {show: {sourceId, id}} or {all: true}.
const sameShow = (job, show) => job.id === show.id && (job.sourceId || "legacy") === show.sourceId;

export class Queues {
  constructor(dir, { library, subtitles, batches, activity, catalog, pump }) {
    Object.assign(this, { library, subtitles, batches, activity, catalog, pump });
    this.file = path.join(dir, "queue-settings.json");
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(this.file, "utf8")) || {}; } catch {}
    library.paused = saved.downloadsPaused === true;
    subtitles.paused = saved.subtitlesPaused === true;
  }
  save() {
    fs.writeFileSync(this.file + ".tmp", JSON.stringify({ downloadsPaused: this.library.paused, subtitlesPaused: this.subtitles.paused }));
    fs.renameSync(this.file + ".tmp", this.file);
  }
  status() {
    return {
      downloads: { paused: this.library.paused, averageMs: this.activity.average("downloads") },
      subtitles: { paused: this.subtitles.paused, averageMs: this.activity.average("subtitles"), order: this.subtitles.waiting().map(j => j.key) },
    };
  }
  pick(items, { keys, show, all }) {
    if (all === true) return [...items];
    if (Array.isArray(keys)) { const wanted = new Set(keys); return items.filter(item => wanted.has(item.key)); }
    if (show && Number.isSafeInteger(show.id) && typeof show.sourceId === "string") return items.filter(item => sameShow(item, show));
    throw Error("Choose what to change.");
  }
  // Returns how many entries changed, and a note when some could not be.
  async apply(input) {
    const queue = { downloads: "changeDownloads", subtitles: "changeSubtitles", batches: "changeBatches" }[input.queue];
    if (!queue) throw Error("Unknown queue");
    const result = await this[queue](input);
    return { count: 0, ...result, ...this.status() };
  }

  async changeDownloads(input) {
    const { library } = this;
    const waiting = () => this.pick(library.jobs.filter(j => j.status === "queued"), input);
    switch (input.action) {
      case "pause": case "resume":
        library.paused = input.action === "pause";
        this.save();
        this.activity.add("downloads", "info", library.paused ? "Downloads paused" : "Downloads resumed");
        if (!library.paused) this.pump();
        return {};
      case "next": case "last": {
        const jobs = waiting();
        library.move(jobs, input.action);
        return { count: jobs.length };
      }
      case "cancel": {
        const jobs = this.pick(library.jobs.filter(j => ["queued", "downloading", "converting"].includes(j.status)), input);
        // Otherwise a batch would add the same episodes again as soon as there is room.
        if (input.all === true) this.batches.stopAll();
        else if (input.show) this.batches.skip(input.show);
        // The one in progress goes last, so nothing that is being cancelled starts in between.
        jobs.sort((a, b) => Number(b.status === "queued") - Number(a.status === "queued"));
        for (const job of jobs) library.cancel(job.key);
        return { count: jobs.length };
      }
      case "retry": {
        const sources = await this.catalog({ action: "sources" });
        const usable = id => id === sources.activeSourceId || (sources.backgroundDownloads && sources.sources?.some(s => s.id === id));
        const jobs = this.pick(library.jobs.filter(j => ["failed", "cancelled"].includes(j.status)), input);
        const ready = jobs.filter(j => usable(j.sourceId));
        let count = 0;
        for (const job of ready) if (library.retry(job)) count++;
        this.pump();
        const away = jobs.length - ready.length, stopping = ready.length - count;
        const note = [
          away && `${away} not retried: ${sources.backgroundDownloads ? "the source is no longer installed. Add it again first." : "activate the source they came from first."}`,
          stopping && `${stopping} still stopping. Try again in a moment.`,
        ].filter(Boolean).join(" ");
        return { count, ...(note && { note }) };
      }
      case "remove": {
        const jobs = this.pick(library.jobs.filter(j => ["failed", "cancelled"].includes(j.status) && library.active?.key !== j.key), input);
        for (const job of jobs) library.remove(job.key);
        return { count: jobs.length };
      }
    }
    throw Error("Unknown queue action");
  }

  async changeSubtitles(input) {
    const { subtitles, library } = this;
    const open = library.jobs.filter(j => j.subtitles && !["complete", "no-speech"].includes(j.subtitles.status));
    switch (input.action) {
      case "pause":
        // Subtitles use most of the PC, so pausing also stops the episode in progress. It goes back in the queue.
        subtitles.paused = true;
        this.save();
        this.activity.add("subtitles", "info", "Subtitles paused");
        await subtitles.putBack();
        return {};
      case "resume":
        subtitles.paused = false;
        this.save();
        this.activity.add("subtitles", "info", "Subtitles resumed");
        return {};
      case "next": case "last": {
        const jobs = this.pick(open.filter(j => ["queued", "waiting-download"].includes(j.subtitles.status)), input);
        subtitles.move(jobs, input.action);
        return { count: jobs.length };
      }
      case "retry": {
        const jobs = this.pick(open.filter(j => j.status === "complete" && ["failed", "paused"].includes(j.subtitles.status)), input);
        if (jobs.length) subtitles.checkConfiguration();
        for (const job of jobs) subtitles.queue(job, true);
        library.save();
        return { count: jobs.length };
      }
      case "remove": {
        const jobs = this.pick(input.failed === true ? open.filter(j => j.subtitles.status === "failed") : open, input);
        await subtitles.remove(jobs);
        return { count: jobs.length };
      }
    }
    throw Error("Unknown queue action");
  }

  async changeBatches(input) {
    const items = this.pick(this.batches.items, input);
    if (!["stop", "resume", "next", "retry", "remove"].includes(input.action)) throw Error("Unknown queue action");
    let count = 0;
    for (const batch of items) if (this.batches[input.action](batch.key)) count++;
    return { count };
  }
}
