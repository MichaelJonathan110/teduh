// Analisis spasial inti:
//   1. shadeIndexAt   — poligon bayangan pada satu waktu → indeks grid
//   2. exposureAt     — fraksi teduh tiap ruas jalan (overlay titik-dalam-poligon)
//   3. route          — Dijkstra dua kali: jarak murni vs jarak berbobot paparan
//   4. dayProfile     — persentase teduh rute sepanjang hari (kapan berangkat?)

import { sunPosition, localDate, sunTimes } from '../../shared/solar.js';
import { castShadows, ShadeIndex, MIN_SUN_ALT, MAX_SHADOW_M } from '../../shared/shadow.js';
import { bboxOf } from '../../shared/geo.js';
import { MinHeap } from '../lib/heap.js';

export const WALK_M_PER_MIN = 75; // ±4,5 km/jam
const SLOT_MIN = 5;

const center = (area) => ({ lng: area.meta.center[0], lat: area.meta.center[1] });

/** Bulatkan waktu ke slot 5 menit (dalam zona area) supaya cache efektif. */
export function slotOf(area, date) {
  const tz = area.meta.tzOffset;
  const shifted = new Date(date.valueOf() + tz * 3_600_000);
  const ymd = shifted.toISOString().slice(0, 10);
  const minutes = Math.round((shifted.getUTCHours() * 60 + shifted.getUTCMinutes()) / SLOT_MIN) * SLOT_MIN;
  return { ymd, minutes, date: localDate(ymd, minutes, tz) };
}

export function sunAt(area, date) {
  const { lng, lat } = center(area);
  const p = sunPosition(date, lat, lng);
  return { ...p, intensity: sunIntensity(p.altitude) };
}

/** Bobot terik 0..1: matahari tinggi menyengat lebih keras (∝ sin α, jenuh di ±70°). */
export function sunIntensity(alt) {
  if (alt <= MIN_SUN_ALT) return 0;
  return Math.min(1, Math.sin((alt * Math.PI) / 180) / Math.sin((70 * Math.PI) / 180));
}

function cached(area, key, fn) {
  const k = `${area.version}|${key}`;
  return area.cache.get(k) ?? area.cache.set(k, fn());
}

export function shadeIndexAt(area, slot) {
  return cached(area, `idx|${slot.ymd}|${slot.minutes}`, () => {
    const sun = sunAt(area, slot.date);
    if (sun.altitude <= MIN_SUN_ALT) return new ShadeIndex(null);
    return new ShadeIndex(castShadows(area.scene, sun));
  });
}

function sideFraction(arr, index) {
  if (!arr || arr.length === 0) return 0;
  let hit = 0;
  for (let i = 0; i < arr.length; i += 2) if (index.isShaded(arr[i], arr[i + 1])) hit++;
  return hit / (arr.length / 2);
}

/**
 * Fraksi teduh satu ruas. Asumsi: pejalan memilih trotoar yang lebih teduh
 * pada tiap ruas (≤ 50 m), jadi diambil maksimum dari sisi kiri & kanan.
 */
export function edgeShade(area, ei, index) {
  const e = area.edges[ei];
  if (e.c || index.night) return 1;
  const l = sideFraction(e.samples.left, index);
  if (l === 1 || !e.samples.right) return l;
  return Math.max(l, sideFraction(e.samples.right, index));
}

export function exposureAt(area, slot) {
  return cached(area, `exp|${slot.ymd}|${slot.minutes}`, () => {
    const index = shadeIndexAt(area, slot);
    const shade = new Float32Array(area.edges.length);
    let shadedLen = 0, total = 0;
    for (let i = 0; i < area.edges.length; i++) {
      shade[i] = edgeShade(area, i, index);
      shadedLen += shade[i] * area.edges[i].len;
      total += area.edges[i].len;
    }
    return { shade, networkShadePct: total ? (100 * shadedLen) / total : 0 };
  });
}

export function dijkstra(area, from, to, costOf) {
  const n = area.nodeXY.length;
  const distTo = new Float64Array(n).fill(Infinity);
  const viaEdge = new Int32Array(n).fill(-1);
  const heap = new MinHeap();
  distTo[from] = 0;
  heap.push(0, from);
  while (heap.size) {
    const [d, v] = heap.pop();
    if (v === to) break;
    if (d > distTo[v]) continue;
    for (const ei of area.adj[v]) {
      const e = area.edges[ei];
      const w = e.a === v ? e.b : e.a;
      const nd = d + costOf(ei);
      if (nd < distTo[w]) {
        distTo[w] = nd;
        viaEdge[w] = ei;
        heap.push(nd, w);
      }
    }
  }
  if (!Number.isFinite(distTo[to])) return null;
  const path = [];
  for (let v = to; v !== from; ) {
    const ei = viaEdge[v];
    const e = area.edges[ei];
    const prev = e.a === v ? e.b : e.a;
    path.push({ ei, forward: e.a === prev });
    v = prev;
  }
  return path.reverse();
}

/** Ringkas jalur menjadi metrik + geometri tersegmentasi menurut tingkat teduh. */
export function describePath(area, path, shade) {
  let distance = 0, shadeM = 0;
  const segments = [];
  const names = [];
  for (const { ei, forward } of path) {
    const e = area.edges[ei];
    const s = shade[ei];
    distance += e.len;
    shadeM += s * e.len;
    const coords = forward ? e.g : e.g.slice().reverse();
    const bucket = Math.round(s * 4) / 4; // 0, .25, .5, .75, 1
    const last = segments.at(-1);
    if (last && last.shade === bucket) last.coords.push(...coords.slice(1));
    else segments.push({ shade: bucket, coords: coords.slice() });
    if (e.n && names.at(-1) !== e.n) names.push(e.n);
  }
  const sunM = distance - shadeM;
  return {
    edges: path.map((p) => p.ei),
    path,
    distance: Math.round(distance),
    minutes: distance / WALK_M_PER_MIN,
    shadePct: distance ? (100 * shadeM) / distance : 100,
    sunMeters: Math.round(sunM),
    sunMinutes: sunM / WALK_M_PER_MIN,
    via: [...new Set(names)].slice(0, 4),
    segments,
  };
}

/**
 * @param alpha seberapa kuat menghindari matahari: biaya ruas = len × (1 + α · (1 − teduh) · terik)
 */
export function route(area, fromNode, toNode, slot, alpha) {
  const { shade } = exposureAt(area, slot);
  const sun = sunAt(area, slot.date);
  const I = sun.intensity;
  const fastPath = dijkstra(area, fromNode, toNode, (ei) => area.edges[ei].len);
  if (!fastPath) return null;
  const shadyPath = I > 0
    ? dijkstra(area, fromNode, toNode, (ei) => area.edges[ei].len * (1 + alpha * (1 - shade[ei]) * I))
    : fastPath;
  const fastest = describePath(area, fastPath, shade);
  const shadiest = describePath(area, shadyPath, shade);
  const same = fastest.edges.length === shadiest.edges.length && fastest.edges.every((e, i) => e === shadiest.edges[i]);
  return { sun, fastest, shadiest, same };
}

/** Persentase teduh dua rute (geometri tetap) dari terbit sampai terbenam, tiap 30 menit. */
export function dayProfile(area, ymd, routes) {
  const { lng, lat } = center(area);
  const tz = area.meta.tzOffset;
  const { sunrise, sunset } = sunTimes(ymd, lat, lng, tz);
  const start = Math.ceil((sunrise + 15) / 30) * 30;
  const end = Math.floor((sunset - 15) / 30) * 30;
  const rows = [];
  for (let m = start; m <= end; m += 30) {
    const slot = { ymd, minutes: m, date: localDate(ymd, m, tz) };
    const index = shadeIndexAt(area, slot);
    const sun = sunAt(area, slot.date);
    const row = { minutes: m, altitude: Math.round(sun.altitude * 10) / 10, intensity: Math.round(sun.intensity * 100) / 100 };
    for (const [key, r] of Object.entries(routes)) {
      let sm = 0, total = 0;
      for (const ei of r.edges) {
        const len = area.edges[ei].len;
        sm += edgeShade(area, ei, index) * len;
        total += len;
      }
      row[key] = total ? Math.round((1000 * sm) / total) / 10 : 100;
    }
    rows.push(row);
  }
  return { sunrise, sunset, rows };
}

/**
 * "Jangkauan teduh" — isokron jaringan berbobot paparan.
 * Dijkstra dari satu titik dengan biaya terik (α tinggi), dibatasi jarak jalan
 * kaki nyata `maxMeters`. Untuk setiap ruas yang terjangkau dicatat jarak
 * tempuh dan meter di bawah terik yang terakumulasi sepanjang jalur terteduh.
 */
export function reach(area, fromNode, slot, { maxMeters = 750, alpha = 6 } = {}) {
  const { shade } = exposureAt(area, slot);
  const I = sunAt(area, slot.date).intensity;
  const n = area.nodeXY.length;
  const cost = new Float64Array(n).fill(Infinity);
  const walked = new Float64Array(n).fill(Infinity);
  const sunM = new Float64Array(n).fill(Infinity);
  const heap = new MinHeap();
  cost[fromNode] = 0; walked[fromNode] = 0; sunM[fromNode] = 0;
  heap.push(0, fromNode);
  while (heap.size) {
    const [c, v] = heap.pop();
    if (c > cost[v]) continue;
    for (const ei of area.adj[v]) {
      const e = area.edges[ei];
      const w = e.a === v ? e.b : e.a;
      const dw = walked[v] + e.len;
      if (dw > maxMeters) continue;
      const nc = c + e.len * (1 + alpha * (1 - shade[ei]) * I);
      if (nc < cost[w]) {
        cost[w] = nc;
        walked[w] = dw;
        sunM[w] = sunM[v] + e.len * (1 - shade[ei]) * (I > 0 ? 1 : 0);
        heap.push(nc, w);
      }
    }
  }
  const out = [];
  let total = 0, cool = 0;
  for (let i = 0; i < area.edges.length; i++) {
    const e = area.edges[i];
    const ra = walked[e.a], rb = walked[e.b];
    if (!Number.isFinite(ra) && !Number.isFinite(rb)) continue;
    const fromA = ra <= rb;
    const d0 = fromA ? ra : rb;
    const s0 = fromA ? sunM[e.a] : sunM[e.b];
    const sEnd = s0 + e.len * (1 - shade[i]) * (I > 0 ? 1 : 0);
    out.push([i, Math.round(d0), Math.round(sEnd)]);
    // ruas yang hanya terjangkau dari satu ujung dihitung sebagian
    const part = Number.isFinite(ra) && Number.isFinite(rb) ? e.len : Math.min(e.len, maxMeters - d0);
    total += part;
    if (sEnd <= 75) cool += part; // ≤ 1 menit terik
  }
  return { edges: out, totalMeters: Math.round(total), coolMeters: Math.round(cool), sun: sunAt(area, slot.date) };
}

/**
 * Matriks tahunan: % teduh rute untuk setiap bulan (tgl 15) × jam (06–18).
 * Hanya bangunan/pohon dalam jangkauan bayangan maksimum dari rute yang dihitung,
 * jadi ±156 simulasi tetap cepat.
 */
export function annualMatrix(area, routes, year) {
  const all = Object.values(routes).flatMap((r) => r.edges);
  const pts = all.flatMap((ei) => area.edges[ei].xy);
  const [x0, y0, x1, y1] = bboxOf(pts);
  const pad = MAX_SHADOW_M;
  const near = (bb) => bb[2] >= x0 - pad && bb[0] <= x1 + pad && bb[3] >= y0 - pad && bb[1] <= y1 + pad;
  const sub = {
    buildings: area.scene.buildings.filter((b) => near(b.bbox ??= bboxOf(b.xy))),
    trees: area.scene.trees.filter((t) => near([t.xy[0], t.xy[1], t.xy[0], t.xy[1]])),
    canopies: area.scene.canopies,
  };
  const tz = area.meta.tzOffset;
  const { lng, lat } = center(area);
  const hours = Array.from({ length: 13 }, (_, i) => 6 + i);
  const months = [];
  for (let mo = 1; mo <= 12; mo++) {
    const ymd = `${year}-${String(mo).padStart(2, '0')}-15`;
    const row = { month: mo, cells: [] };
    for (const h of hours) {
      const date = localDate(ymd, h * 60, tz);
      const sun = sunPosition(date, lat, lng);
      const index = sun.altitude <= MIN_SUN_ALT ? new ShadeIndex(null) : new ShadeIndex(castShadows(sub, sun));
      const cell = { h, alt: Math.round(sun.altitude) };
      for (const [key, r] of Object.entries(routes)) {
        let sm = 0, tot = 0;
        for (const ei of r.edges) {
          const len = area.edges[ei].len;
          sm += edgeShade(area, ei, index) * len;
          tot += len;
        }
        cell[key] = tot ? Math.round((100 * sm) / tot) : 100;
      }
      row.cells.push(cell);
    }
    months.push(row);
  }
  return { year, hours, months };
}
