// Registri area: kawasan unggulan (selalu di memori) + sel jelajah on-demand
// di mana pun di Indonesia. Sel baru diunduh dari Overpass, diolah dengan
// pipeline yang sama, disimpan di disk, dan dimuat lazily (LRU di memori).
// Di hosting tanpa disk tetap, `cells` (lihat cloud.js) menggantikan disk dan
// `background` menjaga fungsi tetap hidup sampai pengolahan selesai.

import { readFile, writeFile, readdir, mkdir, rename } from 'node:fs/promises';
import path from 'node:path';
import { Area } from './area.js';
import { LRU } from '../lib/lru.js';
import { cellOf, spanOf, cellFromId, isCellId, inIndonesia, timezoneOf } from '../../shared/region.js';
import { buildAreaData, DATA_VERSION } from '../pipeline/build.js';
import { fetchOverpass } from '../pipeline/overpass.js';

const MAX_CONCURRENT_JOBS = 2;
const within = ([w, s, e, n], [x, y], m = 0) => x >= w + m && x <= e - m && y >= s + m && y <= n - m;

export class AreaRegistry {
  constructor({ featuredDir, seedDir = null, cacheDir, cells = null, background = () => {}, geocoder, fetchOsm = fetchOverpass, maxLoaded = 8, onLoad = () => {}, logger = console }) {
    this.featuredDir = featuredDir;
    this.seedDir = seedDir; // sel bawaan, hanya dibaca
    this.cacheDir = cacheDir;
    this.cells = cells;
    this.background = background;
    this.seeds = new Set();
    this.geocoder = geocoder;
    this.fetchOsm = fetchOsm;
    this.onLoad = onLoad;
    this.logger = logger;
    this.featured = new Map();
    this.loaded = new LRU(maxLoaded);
    this.index = new Map(); // id → ringkasan sel yang sudah dijelajah
    this.jobs = new Map(); // id → { status, message, error }
    this.queue = [];
    this.running = 0;
  }

  async init() {
    const files = (await readdir(this.featuredDir)).filter((f) => f.endsWith('.json')).sort();
    for (const f of files) {
      const t0 = performance.now();
      const area = await Area.load(path.join(this.featuredDir, f));
      this.featured.set(area.id, area);
      this.onLoad(area);
      this.logger.info?.(`  area ${area.id.padEnd(22)} ${String(area.meta.stats.buildings).padStart(5)} bangunan · ${area.meta.stats.streetKm} km jalan · ${(performance.now() - t0).toFixed(0)} ms`);
    }
    if (this.seedDir) {
      try {
        for (const e of JSON.parse(await readFile(path.join(this.seedDir, 'index.json'), 'utf8'))) {
          this.index.set(e.id, e);
          this.seeds.add(e.id);
        }
      } catch { /* tanpa sel bawaan */ }
    }
    if (this.cells) {
      await this.sync();
      return this;
    }
    await mkdir(this.cacheDir, { recursive: true });
    try {
      const idx = JSON.parse(await readFile(path.join(this.cacheDir, 'index.json'), 'utf8'));
      for (const e of idx) {
        this.index.set(e.id, e);
        this.seeds.delete(e.id); // versi yang diperbarui menang
      }
    } catch { /* belum ada indeks */ }
    return this;
  }

  /** Ambil daftar sel yang dibuat instance lain (mode awan), paling sering tiap 20 detik. */
  async sync() {
    if (!this.cells || Date.now() - (this.syncedAt || 0) < 20_000) return;
    this.syncedAt = Date.now();
    for (const e of await this.cells.list()) this.index.set(e.id, e);
  }

  get size() {
    return this.featured.size;
  }

  featuredList() {
    return [...this.featured.values()].map((a) => a.summary());
  }

  exploredList() {
    return [...this.index.values()];
  }

  /** Area siap pakai, atau null. Memuat dari cache disk bila perlu. */
  async get(id) {
    if (this.featured.has(id)) return this.featured.get(id);
    if (!isCellId(id)) return null;
    const hit = this.loaded.get(id);
    if (hit) return hit;
    const area = await this.#load(id);
    if (!area) return null;
    this.onLoad(area);
    if ((area.meta.version || 1) < DATA_VERSION) this.#refresh(id);
    return this.loaded.set(id, area);
  }

  async #load(id) {
    if (this.seeds.has(id)) return Area.load(path.join(this.seedDir, `${id}.json`));
    if (this.cells) {
      const data = await this.cells.load(id);
      return data && new Area(data);
    }
    return this.index.has(id) ? Area.load(path.join(this.cacheDir, `${id}.json`)) : null;
  }

  /** Sel dari versi lama tetap dipakai, sambil diolah ulang di latar belakang. */
  #refresh(id) {
    if (this.jobs.has(id) || this.cells) return;
    this.jobs.set(id, { status: 'pending', message: 'Memperbarui data…', startedAt: Date.now() });
    this.queue.push(cellFromId(id));
    this.#pump();
  }

  async status(id) {
    if (this.featured.has(id) || this.index.has(id)) return { id, status: 'ready' };
    if (this.cells && isCellId(id)) return { id, ...((await this.cells.status(id)) ?? { status: 'none' }) };
    const job = this.jobs.get(id);
    if (job) return { id, ...job };
    return { id, status: 'none' };
  }

  /** Mulai (atau gunakan ulang) penjelajahan sel yang memuat titik ini. */
  async explore(lnglat, { to = null, canStart = () => true } = {}) {
    if (!inIndonesia(lnglat) || (to && !inIndonesia(to))) return { status: 'error', error: 'Lokasi di luar wilayah Indonesia' };
    const pts = to ? [lnglat, to] : [lnglat];
    // Titik di dalam kawasan unggulan → pakai kawasan itu.
    for (const a of this.featured.values()) {
      if (pts.every((p) => within(a.meta.bbox, p))) return { id: a.id, status: 'ready' };
    }
    await this.sync();
    // Area siap pakai terkecil yang memuat semua titik, dengan sedikit ruang di tepinya.
    const size = ([w, s, e, n]) => (e - w) * (n - s);
    const ready = [...this.index.values()].filter((e) => pts.every((p) => within(e.bbox, p, to ? 0.0012 : 0))).sort((a, b) => size(a.bbox) - size(b.bbox))[0];
    if (ready) return { id: ready.id, status: 'ready' };
    const cell = to ? spanOf(lnglat, to) : cellOf(lnglat);
    if (!cell) return { status: 'error', error: 'Kedua titik terlalu berjauhan untuk berjalan kaki' };
    return this.exploreCell(cell, { canStart });
  }

  async exploreCell(cell, { canStart = () => true } = {}) {
    const st = await this.status(cell.id);
    if (st.status === 'ready' || st.status === 'pending') return st;
    if (!canStart()) return { id: cell.id, status: 'limited' };
    if (this.cells && !(await this.cells.claim(cell.id))) return this.status(cell.id); // dikerjakan instance lain
    if (this.jobs.get(cell.id)?.status === 'pending') return this.status(cell.id);
    this.jobs.set(cell.id, { status: 'pending', message: 'Mengantre…', startedAt: Date.now() });
    if (this.cells) {
      this.background(this.#run(cell));
      return this.status(cell.id);
    }
    this.background(new Promise((done) => (cell.done = done)));
    this.queue.push(cell);
    this.#pump();
    return this.status(cell.id);
  }

  #pump() {
    while (this.running < MAX_CONCURRENT_JOBS && this.queue.length) {
      const cell = this.queue.shift();
      this.running++;
      this.#run(cell).finally(() => {
        cell.done?.();
        this.running--;
        this.#pump();
      });
    }
  }

  async #run(cell) {
    const job = this.jobs.get(cell.id);
    const set = (message) => {
      Object.assign(job, { message });
      this.cells?.progress(cell.id, message).catch(() => {});
    };
    try {
      set('Mengunduh bangunan, jalan & pohon dari OpenStreetMap…');
      const raw = await this.fetchOsm(cell.bbox, { attempts: 5, onAttempt: (n) => n > 1 && set(`Server OSM sibuk, mencoba lagi (${n})…`) });
      set('Mencari nama lokasi…');
      const place = await this.#placeName(cell.center);
      set('Mengolah jaringan jalan & tinggi bangunan…');
      const tz = timezoneOf(cell.center);
      const data = buildAreaData(raw, {
        id: cell.id, name: place.name, city: place.city, province: place.province,
        blurb: `Area jelajah di ${place.name}, ${place.city}. Dibuat otomatis dari data OpenStreetMap.`,
        bbox: cell.bbox, ...tz, featured: false, examples: [],
      });
      if (data.graph.edges.length < 4) throw new Error('Hampir tidak ada jalan yang terpetakan di lokasi ini');
      const summary = {
        id: cell.id, name: data.meta.name, city: data.meta.city, center: cell.center,
        bbox: data.meta.bbox, tzLabel: data.meta.tzLabel,
        stats: { buildings: data.meta.stats.buildings, streetKm: data.meta.stats.streetKm, trees: data.meta.stats.trees },
        createdAt: new Date().toISOString(),
      };
      if (this.cells) await this.cells.save(cell.id, summary, data);
      else {
        const file = path.join(this.cacheDir, `${cell.id}.json`);
        await writeFile(file + '.tmp', JSON.stringify(data));
        await rename(file + '.tmp', file);
      }
      this.index.set(cell.id, summary);
      this.seeds.delete(cell.id);
      if (!this.cells) await this.#saveIndex();
      this.loaded.map.delete(cell.id);
      this.jobs.delete(cell.id);
      this.logger.info?.(`[jelajah] ${cell.id} ${data.meta.name}, ${data.meta.city}: ${data.meta.stats.buildings} bangunan`);
    } catch (err) {
      Object.assign(job, { status: 'error', error: err.message, message: undefined });
      await this.cells?.fail(cell.id, err.message).catch(() => {});
      setTimeout(() => this.jobs.get(cell.id) === job && this.jobs.delete(cell.id), 60_000).unref?.();
      this.logger.warn?.(`[jelajah] ${cell.id} gagal: ${err.message}`);
    }
  }

  /** Nama tempat dari reverse geocoding; dicoba ulang karena layanan publik kadang membatasi laju. */
  async #placeName(center, attempts = 3) {
    for (let i = 0; i < attempts; i++) {
      try {
        return { ...(await this.geocoder.reverse(center)), named: true };
      } catch {
        await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
      }
    }
    return { name: 'Lokasi jelajah', city: 'Indonesia', province: '', named: false };
  }

  /** Beri nama sel lama yang dulu gagal di-geocode (berjalan di latar belakang). */
  async renameUnnamed() {
    if (this.cells) return;
    for (const e of this.index.values()) {
      if (e.name !== 'Lokasi jelajah' || this.seeds.has(e.id)) continue;
      const place = await this.#placeName(e.center, 2);
      if (!place.named) continue;
      const file = path.join(this.cacheDir, `${e.id}.json`);
      try {
        const data = JSON.parse(await readFile(file, 'utf8'));
        Object.assign(data.meta, { name: place.name, city: place.city, province: place.province, blurb: `Area jelajah di ${place.name}, ${place.city}. Dibuat otomatis dari data OpenStreetMap.` });
        await writeFile(file + '.tmp', JSON.stringify(data));
        await rename(file + '.tmp', file);
        Object.assign(e, { name: place.name, city: place.city });
        this.loaded.map.delete(e.id);
        await this.#saveIndex();
        this.logger.info?.(`[jelajah] ${e.id} dinamai ${place.name}, ${place.city}`);
      } catch { /* abaikan */ }
    }
  }

  async #saveIndex() {
    const file = path.join(this.cacheDir, 'index.json');
    await writeFile(file + '.tmp', JSON.stringify([...this.index.values()].filter((e) => !this.seeds.has(e.id))));
    await rename(file + '.tmp', file);
  }

  /** Untuk area yang sudah di memori (mis. menerapkan laporan warga). */
  inMemory(id) {
    return this.featured.get(id) || this.loaded.map.get(id) || null;
  }
}

export { cellFromId };
