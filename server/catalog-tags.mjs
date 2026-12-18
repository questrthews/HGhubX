import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

const MAX_PAGES = 15000;
const MAX_TITLES = 300000;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const text = (value, limit) => typeof value === "string" ? value.trim().slice(0, limit) : "";

function compactCard(card) {
  const id = Number(card.id ?? card.video_id);
  if (!Number.isSafeInteger(id) || id < 1) return null;
  return {
    id,
    title: text(card.title, 500),
    cover: text(card.cover, 2048),
    episode_count: Number(card.episode_count) || 0,
    total_episodes: Number(card.total_episodes) || 0,
    tags: [...new Set((Array.isArray(card.tags) ? card.tags : []).slice(0, 64).map(tag => text(tag, 150)).filter(Boolean))],
    author: card.author ? { id: card.author.id, name: text(card.author.name, 150) } : undefined,
  };
}

export class CatalogTags {
  constructor(dir, catalog, { delay = 300 } = {}) {
    this.dir = dir;
    this.catalog = catalog;
    this.delay = delay;
    this.snapshots = new Map();
    this.active = null;
  }

  file(sourceId) {
    const key = createHash("sha256").update(sourceId).digest("hex");
    return path.join(this.dir, "catalog-tags-" + key + ".json");
  }

  data(sourceId) {
    if (this.active?.sourceId === sourceId) return this.active;
    if (this.snapshots.has(sourceId)) return this.snapshots.get(sourceId);
    let data;
    try {
      const file = this.file(sourceId);
      if (fs.statSync(file).size > 256 * 1024 * 1024) return;
      const saved = JSON.parse(fs.readFileSync(file, "utf8"));
      if (saved.version !== 1 || !Array.isArray(saved.cards) || saved.cards.length > MAX_TITLES) return;
      data = { ...saved, cards: new Map(saved.cards.map(card => [card.id, card])) };
    } catch { return; }
    this.remember(sourceId, data);
    return data;
  }

  remember(sourceId, data) {
    this.snapshots.delete(sourceId);
    this.snapshots.set(sourceId, data);
    if (this.snapshots.size > 3) this.snapshots.delete(this.snapshots.keys().next().value);
  }

  save(data) {
    const file = this.file(data.sourceId);
    const { counts, ...disk } = data;
    fs.writeFileSync(file + ".tmp", JSON.stringify({ ...disk, cards: [...data.cards.values()] }));
    fs.renameSync(file + ".tmp", file);
  }

  status(sourceId) {
    const working = this.data(sourceId);
    if (!working) return { status: "new", scanned: 0, pages: 0, tags: [] };
    if (!working.counts) {
      working.counts = new Map();
      for (const card of working.cards.values()) for (const tag of card.tags)
        working.counts.set(tag, (working.counts.get(tag) || 0) + 1);
    }
    return {
      status: this.active === working ? "scanning" : working.status,
      scanned: working.scanned, pages: working.pages,
      tags: [...working.counts].sort(([a, countA], [b, countB]) => countB - countA || a.localeCompare(b)).map(([name, count]) => ({ name, count })),
    };
  }

  start(sourceId, refresh = false) {
    if (this.active && this.active.sourceId !== sourceId)
      throw Error("Another catalog is being indexed. Try again when the current scan stops.");
    const prior = this.data(sourceId);
    if (!this.active && (refresh || !prior || prior.status === "paused")) {
      const fresh = { sourceId, version: 1, status: "paused", scanned: 0, pages: 0, cards: new Map() };
      const data = !refresh && prior?.status === "paused" ? prior : fresh;
      this.active = data;
      void this.scan(data);
    }
    return this.status(sourceId);
  }

  async scan(data) {
    try {
      let cards = data.cards;
      while (data.scanned < MAX_PAGES && cards.size < MAX_TITLES) {
        const requestPage = data.scanned + 1;
        const result = await this.catalog({ action: "feed", sourceId: data.sourceId, page: requestPage, size: 100 });
        const items = result?.items ?? result?.videos;
        if (!Array.isArray(items)) throw Error("Invalid catalog response");
        const page = Number(result.pagination?.page ?? requestPage);
        const pages = Number(result.pagination?.pages ?? 1);
        if (page !== requestPage || !Number.isSafeInteger(pages) || pages < 0)
          throw Error("Invalid catalog pagination");
        let added = 0;
        for (const raw of items) {
          if (!raw || cards.size >= MAX_TITLES) break;
          const card = compactCard(raw);
          if (!card) continue;
          if (!cards.has(card.id)) added++;
          cards.set(card.id, card);
        }
        data.counts = undefined;
        data.pages = pages;
        data.scanned = requestPage;
        if (cards.size >= MAX_TITLES) { data.status = "limited"; break; }
        if (!items.length && requestPage < pages) { data.status = "limited"; break; }
        if (requestPage >= pages) {
          data.status = "complete";
          break;
        }
        if (!added) { data.status = "limited"; break; }
        if (requestPage % 25 === 0) this.save(data);
        await wait(this.delay);
      }
      if (data.status !== "complete") data.status = "limited";
    } catch {
      data.status = "paused";
    } finally {
      this.remember(data.sourceId, data);
      this.active = null;
      try { this.save(data); } catch {}
    }
  }

  find(sourceId, tag, page, size) {
    const data = this.data(sourceId);
    const cards = data ? [...data.cards.values()] : [];
    const matches = cards.filter(card => card.tags.includes(tag));
    return {
      items: matches.slice((page - 1) * size, page * size),
      pagination: { page, size, pages: Math.ceil(matches.length / size), total: matches.length },
    };
  }
}

