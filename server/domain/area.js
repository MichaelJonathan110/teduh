// Model runtime satu area kajian: data terproyeksi ke meter, graf siap
// dirutekan, titik sampel trotoar, dan cache hasil analisis per waktu.

import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { createProjection, GridIndex, dist } from '../../shared/geo.js';
import { LRU } from '../lib/lru.js';

export const SAMPLE_STEP_M = 4;

/** Ukuran pohon dari laporan warga → jari-jari tajuk & tinggi (meter). */
export const TREE_SIZES = {
  kecil: { r: 2.5, h: 5 },
  sedang: { r: 4, h: 9 },
  besar: { r: 6.5, h: 15 },
};
export const CANOPY_MODEL = { r: 3, h: 3.5, roof: true };

export class Area {
  constructor(data) {
    this.id = data.id;
    this.meta = data.meta;
    this.data = data;
    this.proj = createProjection(...data.meta.center);
    this.version = 0;
    this.cache = new LRU(96);

    this.baseScene = {
      buildings: data.buildings.map((b) => ({ xy: b.r.map(this.proj.fwd), h: b.h })),
      trees: data.trees.map(([lng, lat, r, h]) => ({ xy: this.proj.fwd([lng, lat]), r, h })),
      canopies: data.canopies.map((ring) => ({ xy: ring.map(this.proj.fwd) })),
    };
    this.scene = this.baseScene;

    this.#buildGraph();
    this.#buildPayload();
  }

  static async load(file) {
    return new Area(JSON.parse(await readFile(file, 'utf8')));
  }

  #buildGraph() {
    const { nodes, edges } = this.data.graph;
    this.nodeXY = nodes.map(this.proj.fwd);
    this.adj = nodes.map(() => []);
    this.edges = edges.map((e, i) => {
      this.adj[e.a].push(i);
      this.adj[e.b].push(i);
      const xy = e.g.map(this.proj.fwd);
      return { ...e, xy, samples: sampleEdge(xy, e.w) };
    });
    this.nodeGrid = new GridIndex(80);
    this.nodeXY.forEach(([x, y], i) => this.nodeGrid.insert([x, y, x, y], i));
  }

  /** Payload statis untuk klien: disiapkan sekali, dikompres, diberi ETag. */
  #buildPayload() {
    const d = this.data;
    const body = JSON.stringify({
      meta: d.meta,
      buildings: d.buildings,
      trees: d.trees,
      canopies: d.canopies,
      pois: d.pois,
      edges: d.graph.edges.map((e) => ({ g: e.g, k: e.k, c: e.c, n: e.n })),
    });
    this.payload = {
      json: Buffer.from(body),
      gzip: gzipSync(body, { level: 9 }),
      etag: '"' + createHash('sha1').update(body).digest('base64url').slice(0, 20) + '"',
    };
  }

  /** Gabungkan pohon & kanopi dari laporan warga ke dalam scene, lalu batalkan cache. */
  applyCommunity(reports) {
    const extra = [];
    for (const r of reports) {
      const xy = this.proj.fwd([r.lng, r.lat]);
      if (r.kind === 'pohon') extra.push({ xy, ...(TREE_SIZES[r.size] || TREE_SIZES.sedang) });
      if (r.kind === 'kanopi') extra.push({ xy, ...CANOPY_MODEL });
    }
    this.scene = { ...this.baseScene, trees: this.baseScene.trees.concat(extra) };
    this.version++;
    this.cache.clear();
  }

  contains([lng, lat], marginDeg = 0.002) {
    const [w, s, e, n] = this.meta.bbox;
    return lng >= w - marginDeg && lng <= e + marginDeg && lat >= s - marginDeg && lat <= n + marginDeg;
  }

  /** Simpul graf terdekat dari koordinat (maks. 400 m). */
  nearestNode(lnglat) {
    const p = this.proj.fwd(lnglat);
    let best = -1, bestD = Infinity;
    for (let ring = 0; ring <= 5 && best === -1; ring++) {
      const c = this.nodeGrid.cell;
      for (let dx = -ring; dx <= ring; dx++) {
        for (let dy = -ring; dy <= ring; dy++) {
          for (const i of this.nodeGrid.at(p[0] + dx * c, p[1] + dy * c)) {
            const d = dist(p, this.nodeXY[i]);
            if (d < bestD) { bestD = d; best = i; }
          }
        }
      }
    }
    return best === -1 ? null : { node: best, distance: bestD };
  }

  summary() {
    return { id: this.id, ...this.meta };
  }
}

/**
 * Titik sampel tiap ±4 m di sepanjang sisi jalan. Untuk jalan bertrotoar,
 * sampel digeser tegak lurus sejauh w ke kiri & kanan (posisi trotoar);
 * untuk jalur pejalan kaki murni (w = 0) dipakai as jalannya.
 */
export function sampleEdge(xy, w) {
  const left = [], right = [];
  for (let i = 1; i < xy.length; i++) {
    const a = xy[i - 1], b = xy[i];
    const L = dist(a, b);
    if (L < 0.01) continue;
    const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L;
    const nx = -uy, ny = ux;
    const n = Math.max(1, Math.round(L / SAMPLE_STEP_M));
    for (let j = 0; j < n; j++) {
      const t = ((j + 0.5) / n) * L;
      const x = a[0] + ux * t, y = a[1] + uy * t;
      left.push(x + nx * w, y + ny * w);
      if (w > 0) right.push(x - nx * w, y - ny * w);
    }
  }
  return { left: Float64Array.from(left), right: w > 0 ? Float64Array.from(right) : null };
}
