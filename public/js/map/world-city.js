// Pengatur kota 3D tanpa batas: menentukan petak ±600 m mana yang perlu ada di
// sekitar kamera, meminta worker membangunnya, lalu menyerahkannya ke CityLayer.

const N = 2 ** 14, SPLIT = 4;
const MIN_ZOOM = 14;
const MAX_CHUNKS = 46;
const MAX_BYTES = 230e6;

const tileX = (lng) => ((lng + 180) / 360) * N;
const tileY = (lat) => ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * N;

export class WorldCity {
  constructor(map, city, { reach = 1, animate = true } = {}) {
    this.map = map;
    this.city = city;
    this.reach = reach;
    this.animate = animate;
    this.exclude = null;
    this.keep = new Set();
    this.have = new Map(); // key → { lite, bytes, buildings }
    this.failed = 0;
    this.worker = new Worker('/js/map/world-worker.js', { type: 'module' });
    this.worker.onmessage = ({ data }) => this.#receive(data);
    this.worker.onerror = (e) => console.warn('Kota 3D luas tidak tersedia:', e.message);
    let last = 0;
    map.on('move', () => { const t = performance.now(); if (t - last > 350) { last = t; this.update(); } });
    map.on('moveend', () => this.update());
    this.update();
  }

  /** Kawasan analisis digambar dari data lengkapnya sendiri; petak di sana dikosongkan. */
  setExclude(bbox) {
    const old = this.exclude;
    this.exclude = bbox;
    for (const key of [...this.have.keys()]) {
      if (!this.#touches(key, bbox) && !this.#touches(key, old)) continue;
      this.city.removeChunk(key);
      this.have.delete(key);
    }
    this.update();
  }

  #touches(key, b) {
    if (!b) return false;
    const [x, y, i, j] = key.split('/').map(Number);
    const x0 = x + i / SPLIT, y0 = y + j / SPLIT, pad = 0.05, s = 1 / SPLIT + pad;
    return tileX(b[2]) > x0 - pad && tileX(b[0]) < x0 + s && tileY(b[1]) > y0 - pad && tileY(b[3]) < y0 + s;
  }

  update() {
    const z = this.map.getZoom();
    if (z < MIN_ZOOM) return this.worker.postMessage({ jobs: [], exclude: this.exclude });
    const c = this.map.getCenter();
    this.city.recenter([c.lng, c.lat]);
    const unit = (40075016.686 * Math.cos((c.lat * Math.PI) / 180)) / N; // meter per ubin
    const R = Math.min(2500, Math.max(750, 900 * 2 ** (15.8 - z))) * this.reach, r = R / unit;
    // kamera miring melihat lebih jauh ke depan
    const ahead = (R * 0.45 * this.map.getPitch()) / 60, br = (this.map.getBearing() * Math.PI) / 180;
    const ox = tileX(c.lng), oy = tileY(c.lat);
    const cx = ox + (Math.sin(br) * ahead) / unit, cy = oy - (Math.cos(br) * ahead) / unit;
    const jobs = [];
    for (let a = Math.floor((cx - r) * SPLIT); a <= (cx + r) * SPLIT; a++) for (let b = Math.floor((cy - r) * SPLIT); b <= (cy + r) * SPLIT; b++) {
      const mx = (a + 0.5) / SPLIT, my = (b + 0.5) / SPLIT;
      if (Math.hypot(mx - cx, my - cy) > r + 0.12) continue;
      const d = Math.hypot(mx - ox, my - oy) * unit;
      const x = Math.floor(a / SPLIT), y = Math.floor(b / SPLIT), i = a - x * SPLIT, j = b - y * SPLIT;
      jobs.push({ key: `${x}/${y}/${i}/${j}`, x, y, i, j, d, lite: z < 15.4 || d > 900 });
    }
    jobs.sort((p, q) => p.d - q.d);
    jobs.length = Math.min(jobs.length, MAX_CHUNKS);
    this.keep = new Set(jobs.map((j) => j.key));
    const need = jobs.filter((j) => { const h = this.have.get(j.key); return !h || (h.lite && !j.lite); });
    this.worker.postMessage({ jobs: need, exclude: this.exclude });
    this.#evict();
  }

  #receive(m) {
    const { key, lite } = m.job;
    if (m.error) { if (++this.failed < 4) setTimeout(() => this.update(), 4000); return; }
    this.failed = 0;
    // kawasan berganti saat petak ini dibangun
    if (String(m.ex) !== String(this.exclude) && (this.#touches(key, this.exclude) || this.#touches(key, m.ex))) return this.update();
    const old = this.have.get(key);
    if (old && !old.lite && lite) return;
    this.have.set(key, { lite, bytes: m.vertices.length + m.indices.length * 4, buildings: m.buildings });
    this.city.addChunk(key, m, { animate: this.animate && !old });
  }

  /** Buang petak terjauh bila memori GPU mulai penuh. */
  #evict() {
    let bytes = 0;
    for (const c of this.have.values()) bytes += c.bytes;
    if (bytes < MAX_BYTES) return;
    const c = this.map.getCenter(), x = tileX(c.lng), y = tileY(c.lat);
    const far = [...this.have.keys()].filter((k) => !this.keep.has(k))
      .map((k) => { const [a, b, i, j] = k.split('/').map(Number); return [k, Math.hypot(a + i / SPLIT - x, b + j / SPLIT - y)]; })
      .sort((p, q) => q[1] - p[1]);
    for (const [k] of far) {
      if (bytes < MAX_BYTES * 0.75) break;
      bytes -= this.have.get(k).bytes;
      this.have.delete(k);
      this.city.removeChunk(k);
    }
  }

  /** Jumlah bangunan yang sedang ada di sekitar kamera. */
  get buildings() {
    let n = 0;
    for (const [k, c] of this.have) if (this.keep.has(k)) n += c.buildings;
    return n;
  }
}
