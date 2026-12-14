// Mesin bayangan sisi klien. Memakai modul yang sama persis dengan server
// (/shared/*.js) sehingga yang terlihat di peta = yang dihitung untuk rute.

import { createProjection, bboxOf, pointInRing } from '/shared/geo.js';
import { castShadows, ShadeIndex, MIN_SUN_ALT } from '/shared/shadow.js';
import { sunPosition } from '/shared/solar.js';

const TREE_SIZES = { kecil: { r: 2.5, h: 5 }, sedang: { r: 4, h: 9 }, besar: { r: 6.5, h: 15 } };
const CANOPY = { r: 3, h: 3.5 };

export class ShadowScene {
  constructor(payload) {
    this.payload = payload;
    this.meta = payload.meta;
    this.proj = createProjection(...payload.meta.center);
    const fwd = this.proj.fwd;
    this.base = {
      buildings: payload.buildings.map((b) => ({ xy: b.r.map(fwd), h: b.h })),
      trees: payload.trees.map(([lng, lat, r, h]) => ({ xy: fwd([lng, lat]), r, h })),
      canopies: payload.canopies.map((ring) => ({ xy: ring.map(fwd) })),
    };
    this.scene = this.base;
  }

  /** Tambahkan naungan di luar data OSM: laporan warga + pohon usulan (simulasi tanam). */
  setCommunity(reports, planned = []) {
    const extra = planned.map((p) => ({ xy: p.xy, r: p.r, h: p.h }));
    for (const r of reports) {
      if (r.kind === 'pohon') extra.push({ xy: this.proj.fwd([r.lng, r.lat]), ...(TREE_SIZES[r.size] || TREE_SIZES.sedang) });
      if (r.kind === 'kanopi') extra.push({ xy: this.proj.fwd([r.lng, r.lat]), ...CANOPY });
    }
    this.scene = { ...this.base, trees: this.base.trees.concat(extra) };
  }

  sunAt(date) {
    const [lng, lat] = this.meta.center;
    return sunPosition(date, lat, lng);
  }

  shadows(sun) {
    const inv = this.proj.inv;
    const features = castShadows(this.scene, sun).map((s) => {
      const ring = s.ring.map(inv);
      ring.push(ring[0]);
      return { type: 'Feature', properties: { k: s.kind }, geometry: { type: 'Polygon', coordinates: [ring] } };
    });
    return { type: 'FeatureCollection', features };
  }

  buildings() {
    return {
      type: 'FeatureCollection',
      features: this.payload.buildings.map((b, i) => ({
        type: 'Feature',
        id: i,
        properties: { h: b.h, s: b.s, n: b.n || '' },
        geometry: { type: 'Polygon', coordinates: [[...b.r, b.r[0]]] },
      })),
    };
  }

  /** Indeks bayangan untuk uji titik (dipakai simulasi pejalan kaki). */
  shadeIndex(sun) {
    if (!sun || sun.altitude <= MIN_SUN_ALT) return new ShadeIndex(null);
    return new ShadeIndex(castShadows(this.scene, sun));
  }

  /**
   * Pohon untuk lapisan kota 3D: [x, y, jari-jari tajuk, tinggi, benih, jenis].
   * Pohon terdata + laporan warga (jenis 1) + usulan tanam (jenis 2) + isian
   * hutan kota, yang di OSM hanya berupa poligon.
   */
  treeInstances(reports = [], planned = []) {
    const out = [];
    const add = ([x, y], r, h, kind = 0) => out.push(x, y, r, h, Math.abs(Math.sin(x * 12.9898 + y * 78.233) * 43758.5) % 1, kind);
    for (const t of this.base.trees) add(t.xy, t.r, t.h);
    for (const r of reports) if (r.kind === 'pohon') {
      const s = TREE_SIZES[r.size] || TREE_SIZES.sedang;
      add(this.proj.fwd([r.lng, r.lat]), s.r, s.h, 1);
    }
    for (const p of planned) add(p.xy, p.r, p.h, 2);
    this.grove ??= this.#grove();
    for (const g of this.grove) add(g.xy, g.r, g.h);
    return new Float32Array(out);
  }

  /** Titik pohon semu di dalam poligon hutan/taman (hanya tampilan; teduhnya tetap dari poligon). */
  #grove(limit = 2600) {
    const out = [];
    const rnd = (i, j) => Math.abs(Math.sin(i * 127.1 + j * 311.7) * 43758.5453) % 1;
    const [w, s, e, n] = this.meta.bbox;
    const [x0, y0] = this.proj.fwd([w, s]), [x1, y1] = this.proj.fwd([e, n]);
    for (const c of this.base.canopies) {
      const bb = bboxOf(c.xy);
      for (let x = Math.max(bb[0], x0); x < Math.min(bb[2], x1); x += 8.5) for (let y = Math.max(bb[1], y0); y < Math.min(bb[3], y1); y += 8.5) {
        if (out.length >= limit) return out;
        const a = rnd(x, y), b = rnd(y, x), px = x + a * 6, py = y + b * 6;
        if (pointInRing(px, py, c.xy)) out.push({ xy: [px, py], r: 3.6 + a * 2.4, h: 8 + b * 6 });
      }
    }
    return out;
  }

  trees() {
    return {
      type: 'FeatureCollection',
      features: this.payload.trees.map(([lng, lat, r]) => ({
        type: 'Feature', properties: { r }, geometry: { type: 'Point', coordinates: [lng, lat] },
      })),
    };
  }

  edges(shade) {
    return {
      type: 'FeatureCollection',
      features: this.payload.edges.map((e, i) => ({
        type: 'Feature',
        id: i,
        properties: { s: shade ? shade[i] : -1, k: e.k, c: e.c },
        geometry: { type: 'LineString', coordinates: e.g },
      })),
    };
  }

  pois() {
    return {
      type: 'FeatureCollection',
      features: this.payload.pois.map((p) => ({
        type: 'Feature', properties: { k: p.k, n: p.n }, geometry: { type: 'Point', coordinates: p.p },
      })),
    };
  }

  bounds() {
    const [w, s, e, n] = this.meta.bbox;
    return [[w, s], [e, n]];
  }
}
