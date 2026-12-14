// Proyeksi bayangan 2,5D.
//
// Setiap bangunan dimodelkan sebagai prisma beratap datar setinggi h. Untuk
// matahari dengan ketinggian α dan azimut A, puncak bangunan jatuh ke tanah
// pada jarak L = h / tan α ke arah A + 180°. Bayangan = convex hull dari
// tapak bangunan dan tapak yang digeser sejauh vektor tersebut.
//
// Pohon dimodelkan sebagai lingkaran tajuk berjari-jari r pada ketinggian
// ±0,75 h; bayangannya adalah lingkaran yang sama, digeser.

import { convexHull, GridIndex, bboxOf, pointInRing } from './geo.js';

export const MAX_SHADOW_M = 250; // batasi bayangan saat matahari sangat rendah
export const MIN_SUN_ALT = 2; // di bawah ini: anggap seluruh kota teduh

/** Vektor geser (meter, x=timur y=utara) untuk objek setinggi h, atau null jika matahari tenggelam. */
export function shadowVector(sun, h) {
  if (sun.altitude <= MIN_SUN_ALT) return null;
  const L = Math.min(h / Math.tan((sun.altitude * Math.PI) / 180), MAX_SHADOW_M);
  const dir = ((sun.azimuth + 180) * Math.PI) / 180;
  return [L * Math.sin(dir), L * Math.cos(dir)];
}

export function buildingShadow(ringXY, h, sun) {
  const v = shadowVector(sun, h);
  if (!v) return null;
  const moved = ringXY.map(([x, y]) => [x + v[0], y + v[1]]);
  return convexHull(ringXY.concat(moved));
}

const CIRCLE = Array.from({ length: 12 }, (_, i) => [Math.cos((i / 12) * 2 * Math.PI), Math.sin((i / 12) * 2 * Math.PI)]);

export function canopyShadow([x, y], r, h, sun) {
  const v = shadowVector(sun, h * 0.75);
  if (!v) return null;
  return CIRCLE.map(([cx, cy]) => [x + v[0] + cx * r, y + v[1] + cy * r]);
}

/**
 * Hitung semua poligon bayangan untuk satu posisi matahari.
 * @param {{buildings:{xy:number[][],h:number}[], trees:{xy:number[],r:number,h:number}[], canopies:{xy:number[][]}[]}} scene
 * @returns {{ring:number[][], kind:'b'|'t'|'c'}[]}
 */
export function castShadows(scene, sun) {
  const out = [];
  if (sun.altitude <= MIN_SUN_ALT) return out;
  for (const b of scene.buildings) {
    const ring = buildingShadow(b.xy, b.h, sun);
    if (ring) out.push({ ring, kind: 'b' });
  }
  for (const t of scene.trees) {
    const ring = canopyShadow(t.xy, t.r, t.h, sun);
    if (ring) out.push({ ring, kind: 't' });
  }
  // Hutan kota / taman berkanopi rapat: teduh sepanjang hari.
  for (const c of scene.canopies) out.push({ ring: c.xy, kind: 'c' });
  return out;
}

/** Indeks untuk uji cepat "apakah titik ini dalam bayangan?". */
export class ShadeIndex {
  constructor(shadows, cellSize = 30) {
    this.grid = new GridIndex(cellSize);
    this.night = shadows === null;
    if (shadows) for (const s of shadows) this.grid.insert(bboxOf(s.ring), s.ring);
  }
  isShaded(x, y) {
    if (this.night) return true;
    for (const ring of this.grid.at(x, y)) if (pointInRing(x, y, ring)) return true;
    return false;
  }
}
