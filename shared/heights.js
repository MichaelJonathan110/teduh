// Estimasi tinggi bangunan, tiga lapis:
//   't' tag `height`            — paling akurat
//   'l' tag `building:levels`   — lantai × 3,3 m
//   'n' imputasi spasial        — median tinggi tetangga bertag (≤ 200 m) yang luas tapaknya mirip
//   'e' estimasi tipologi       — menurut jenis bangunan & luas tapak
//
// Imputasi spasial memanfaatkan hukum pertama geografi (Tobler): bangunan yang
// berdekatan cenderung serupa — kawasan gedung tinggi berkelompok, begitu pula
// kampung padat. `npm run calibrate` mengukur galatnya dengan leave-one-out.

import { GridIndex, dist } from './geo.js';

const LEVEL_M = 3.3;
export const NEIGHBOR_RADIUS_M = 200;
const MIN_NEIGHBORS = 3;
const MAX_NEIGHBORS = 7;

export function parseMeters(v) {
  if (!v) return null;
  const s = String(v).trim().toLowerCase().replace(',', '.');
  const n = parseFloat(s);
  if (!Number.isFinite(n) || n <= 0 || n > 700) return null;
  return /ft|'/.test(s) ? n * 0.3048 : n;
}

/** Tinggi dari tag, atau null bila tidak ada. */
export function taggedHeight(tags) {
  const h = parseMeters(tags.height);
  if (h) return { h, s: 't' };
  const lv = parseFloat(tags['building:levels']);
  if (Number.isFinite(lv) && lv > 0 && lv < 200) return { h: lv * LEVEL_M + (lv > 10 ? 4 : 1), s: 'l' };
  return null;
}

/** Fallback tipologi. Nilai tiap kelas luas diambil dari median bangunan bertag di tiga kota kajian. */
export function typologyHeight(tags, areaM2) {
  const byArea = (tiers) => tiers.find(([max]) => areaM2 < max)[1];
  switch (tags.building) {
    case 'roof': case 'carport': return 4;
    case 'kiosk': case 'shed': case 'hut': case 'toilets': return 3;
    case 'house': case 'detached': case 'semidetached_house': case 'terrace': return 7;
    case 'mosque': case 'church': case 'temple': case 'religious': return 12;
    case 'apartments': case 'hotel': return byArea([[400, 12], [1500, 30], [Infinity, 60]]);
    case 'office': case 'commercial': return byArea([[300, 10], [1200, 20], [3000, 45], [Infinity, 80]]);
    case 'retail': case 'mall': return byArea([[300, 7], [2000, 12], [Infinity, 22]]);
    case 'school': case 'university': case 'public': case 'government': case 'civic': case 'hospital':
      return byArea([[500, 8], [2500, 14], [Infinity, 22]]);
    case 'parking': return byArea([[1500, 10], [Infinity, 18]]);
    default: return byArea([[120, 6], [400, 7.5], [1500, 11], [5000, 18], [Infinity, 25]]);
  }
}

export function estimateHeight(tags, areaM2) {
  return taggedHeight(tags) ?? { h: typologyHeight(tags, areaM2), s: 'e' };
}

/**
 * Isi tinggi bangunan tanpa tag dari tetangga bertag.
 * @param {{c:number[], area:number, h:number, s:string, tags:object}[]} items  c = centroid (meter)
 * @param {Set<object>} [exclude] item yang tidak boleh dipakai sebagai tetangga (untuk leave-one-out)
 */
export function neighborHeight(item, grid, exclude) {
  const found = [];
  const r = NEIGHBOR_RADIUS_M;
  for (let x = item.c[0] - r; x <= item.c[0] + r + grid.cell; x += grid.cell) {
    for (let y = item.c[1] - r; y <= item.c[1] + r + grid.cell; y += grid.cell) {
      for (const o of grid.at(x, y)) {
        if (o === item || exclude?.has(o)) continue;
        const d = dist(o.c, item.c);
        const ratio = o.area / item.area;
        if (d <= r && ratio > 0.4 && ratio < 2.5) found.push({ d, h: o.h });
      }
    }
  }
  if (found.length < MIN_NEIGHBORS) return null;
  const near = [...new Map(found.map((f) => [f.d + ':' + f.h, f])).values()].sort((a, b) => a.d - b.d).slice(0, MAX_NEIGHBORS);
  const hs = near.map((f) => f.h).sort((a, b) => a - b);
  return hs[hs.length >> 1];
}

export function buildTaggedGrid(items) {
  const grid = new GridIndex(100);
  for (const it of items) if (it.s === 't' || it.s === 'l') grid.insert([it.c[0], it.c[1], it.c[0], it.c[1]], it);
  return grid;
}

/** Jenis bangunan yang tingginya ditentukan fungsinya, bukan lingkungannya. */
const TYPE_FIXED = new Set([
  'roof', 'carport', 'kiosk', 'shed', 'hut', 'toilets', 'guardhouse', 'ruins',
  'mosque', 'church', 'chapel', 'temple', 'school', 'kindergarten',
  'train_station', 'bus_station', 'transportation', 'power_substation', 'pumping_station', 'parking',
]);
/** Nama yang menandakan bangunan rendah walau tag-nya hanya building=yes. */
const LOW_BY_NAME = /\b(car ?wash|stasiun|halte|pos (polisi|satpam|jaga)|musholl?a|masjid|warung|kantin|toilet|parkir)\b/i;
/** Bangunan tanpa tag jarang lebih ramping dari ini (tinggi ÷ √luas tapak). */
const MAX_SLENDERNESS = 4;

/** Tinggi imputasi satu bangunan, atau null bila tetangga tidak layak dipakai. */
export function imputedHeight(it, grid, exclude) {
  if (TYPE_FIXED.has(it.tags.building) || LOW_BY_NAME.test(it.tags.name || '')) return null;
  const h = neighborHeight(it, grid, exclude);
  return h && h <= MAX_SLENDERNESS * Math.sqrt(it.area) ? h : null;
}

export function imputeHeights(items) {
  const grid = buildTaggedGrid(items);
  for (const it of items) {
    if (it.s !== 'e') continue;
    const h = imputedHeight(it, grid);
    if (h) { it.h = h; it.s = 'n'; }
  }
  return items;
}
