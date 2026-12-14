// Analisis hujan di atas geometri yang sama dengan bayangan. Hujan yang
// tertiup angin jatuh miring, sehingga gedung dan kanopi "membayangi" trotoar
// dari hujan persis seperti dari matahari — hanya sudutnya yang jauh lebih tegak.

import { buildingShadow, canopyShadow } from '../../shared/shadow.js';
import { GridIndex, bboxOf, pointInRing, pointSegment } from '../../shared/geo.js';
import { rainRay, rainTilt, soak, ifRate, rainState, isThunder, slotAt, SLOT_MS } from '../../shared/rain.js';
import { dijkstra, describePath, WALK_M_PER_MIN } from './analysis.js';
import { spread, pathTo, streetNear } from './ideas.js';

const HEAD_M = 1.5; // yang perlu terlindung badan, bukan tanah
const LEE = 0.75; // di balik gedung masih ada cipratan dan angin berputar
const treeCover = (rate) => (rate < 2.5 ? 0.5 : rate < 10 ? 0.3 : 0.1); // tajuk cepat jenuh lalu menetes
const PUDDLE_M = 22;

const r1 = (v) => Math.round(v * 10) / 10;

/** Arah & kemiringan dibulatkan supaya jam-jam dengan angin serupa berbagi cache. */
function rayOf({ r, wind, dir }) {
  const rate = ifRate(r);
  return { rate, altitude: 90 - Math.round((90 - rainRay(rate, wind, dir).altitude) / 2) * 2, azimuth: (Math.round(dir / 22.5) * 22.5) % 360 };
}

/** Perlindungan tiap ruas (0..1) di sisi jalan yang lebih terlindung. */
export function coverAt(area, weather) {
  const ray = rayOf(weather), leaf = treeCover(ray.rate);
  const key = `${area.version}|hujan|${ray.altitude}|${ray.azimuth}|${leaf}`;
  const hit = area.cache.get(key);
  if (hit) return hit;
  const grid = new GridIndex(30);
  const add = (ring, v) => ring && grid.insert(bboxOf(ring), { ring, v });
  for (const b of area.scene.buildings) if (b.h > HEAD_M) add(buildingShadow(b.xy, b.h - HEAD_M, ray), LEE);
  for (const t of area.scene.trees) add(canopyShadow(t.xy, t.r, Math.max(0, t.h - HEAD_M), ray), t.roof ? 1 : leaf);
  for (const c of area.scene.canopies) add(c.xy, leaf);
  const at = (x, y) => {
    let best = 0;
    for (const { ring, v } of grid.at(x, y)) if (v > best && pointInRing(x, y, ring)) best = v;
    return best;
  };
  const mean = (arr) => {
    if (!arr?.length) return 0;
    let s = 0;
    for (let i = 0; i < arr.length; i += 2) s += at(arr[i], arr[i + 1]);
    return s / (arr.length / 2);
  };
  const cover = new Float32Array(area.edges.length);
  let sum = 0, total = 0;
  area.edges.forEach((e, i) => {
    cover[i] = e.c ? 1 : Math.max(mean(e.samples.left), mean(e.samples.right));
    sum += cover[i] * e.len; total += e.len;
  });
  return area.cache.set(key, { cover, pct: total ? (100 * sum) / total : 0 });
}

/** Ruas yang dilaporkan warga sering tergenang. */
function puddleEdges(area, reports) {
  const pts = reports.filter((r) => r.kind === 'genangan').map((r) => area.proj.fwd([r.lng, r.lat]));
  const out = new Set();
  if (pts.length) {
    area.edges.forEach((e, i) => {
      for (let k = 1; k < e.xy.length; k++) if (pts.some((p) => pointSegment(p, e.xy[k - 1], e.xy[k]).d < PUDDLE_M)) { out.add(i); return; }
    });
  }
  return out;
}

// ------------------------------------------------------------ tempat berteduh

const REFUGE = {
  naungan: ['Tempat berteduh', 0], kanopi: ['Kanopi / emperan', 0], atap: ['Bangunan beratap terbuka', 0],
  stasiun: ['Stasiun / terminal', 0], mal: ['Pusat belanja', 0], masjid: ['Masjid', 0], gereja: ['Gereja', 1],
  halte: ['Halte, cek atapnya', 1], ruko: ['Toko, emperannya', 1],
};

/** Semua tempat yang masuk akal untuk menunggu hujan. Pohon sengaja tidak ada (petir). */
function refuges(area, reports) {
  area.refuges ??= [
    ...area.data.pois.filter((p) => REFUGE[p.k]).map((p) => ({ kind: p.k, name: p.n || '', pts: [p.p] })),
    ...area.data.buildings.filter((b) => b.k === 'atap' || (b.n && REFUGE[b.k] && !/^(JPO|JPL)\b/i.test(b.n))).map((b) => ({ kind: b.k, name: b.n || '', pts: b.r })),
  ].map((p) => ({ ...p, xy: p.pts.map(area.proj.fwd) }));
  const added = reports.filter((r) => r.kind === 'kanopi').map((r) => ({ kind: 'kanopi', name: r.note.slice(0, 60), pts: [[r.lng, r.lat]], xy: [area.proj.fwd([r.lng, r.lat])] }));
  return area.refuges.concat(added);
}
const refugeJson = (p, i) => ({ kind: p.kind, label: REFUGE[p.kind][0], name: p.name, at: p.pts[i], sure: REFUGE[p.kind][1] === 0 });

/** Tempat berteduh di sepanjang jalur, berurutan, plus bentang terpanjang tanpa satu pun. */
function refugesAlong(area, path, reports, reach = 35) {
  const segs = [];
  let m = 0;
  const open = []; // ruas beratap juga dihitung tempat berteduh
  for (const { ei, forward } of path) {
    const e = area.edges[ei], xy = forward ? e.xy : e.xy.slice().reverse();
    if (e.c) open.push(m, m + e.len);
    let d = 0;
    for (let k = 1; k < xy.length; k++) {
      const L = Math.hypot(xy[k][0] - xy[k - 1][0], xy[k][1] - xy[k - 1][1]);
      segs.push([xy[k - 1], xy[k], m + d, L]); d += L;
    }
    m += e.len;
  }
  const box = bboxOf(segs.flatMap((s) => [s[0], s[1]]));
  const hits = [];
  for (const p of refuges(area, reports)) {
    let best = null;
    p.xy.forEach((q, i) => {
      if (q[0] < box[0] - reach || q[0] > box[2] + reach || q[1] < box[1] - reach || q[1] > box[3] + reach) return;
      for (const [a, b, from, L] of segs) {
        const { d, t } = pointSegment(q, a, b);
        if (d <= reach && (!best || d < best.d)) best = { d, m: from + t * L, i };
      }
    });
    if (best) hits.push({ ...refugeJson(p, best.i), meters: Math.round(best.m), off: Math.round(best.d) });
  }
  hits.sort((a, b) => a.meters - b.meters);
  const list = [];
  for (const h of hits) {
    const last = list.at(-1);
    if (last && h.meters - last.meters < 60) {
      if ((h.sure && !last.sure) || (h.sure === last.sure && h.name && !last.name)) list[list.length - 1] = h;
    } else list.push(h);
  }
  const stops = [0, ...hits.map((h) => h.meters), ...open, m].sort((a, b) => a - b);
  let gap = 0;
  for (let i = 1; i < stops.length; i++) gap = Math.max(gap, stops[i] - stops[i - 1]);
  return { list, gap: Math.round(gap) };
}

/** Kehujanan di sini: tempat berteduh tercepat lewat jalan, bukan garis lurus. */
export function nearestRefuge(area, from, reports, { max = 700, top = 5 } = {}) {
  const { cost, via } = spread(area, from, (ei) => area.edges[ei].len, max);
  const found = [];
  for (const p of refuges(area, reports)) {
    const i = p.pts.length >> 1;
    let best = null;
    // dua titik tepi cukup untuk gedung; simpulnya dicari di jaringan jalan
    for (const k of new Set([0, i])) {
      const n = area.nearestNode(p.pts[k]);
      if (!n || n.distance > 70 || !Number.isFinite(cost[n.node])) continue;
      const d = cost[n.node] + n.distance;
      if (!best || d < best.d) best = { d, k, node: n.node };
    }
    if (best) found.push({ p, ...best });
  }
  found.sort((a, b) => a.d + (REFUGE[a.p.kind][1] ? 60 : 0) - (b.d + (REFUGE[b.p.kind][1] ? 60 : 0)));
  const out = [];
  for (const f of found) {
    if (out.some((o) => o.node === f.node && o.kind === f.p.kind)) continue;
    const path = pathTo(area, via, from, f.node) || [];
    const coords = path.flatMap(({ ei, forward }, i) => {
      const g = forward ? area.edges[ei].g : area.edges[ei].g.slice().reverse();
      return i ? g.slice(1) : g;
    });
    const j = refugeJson(f.p, f.k);
    out.push({ ...j, node: f.node, street: streetNear(area, j.at), meters: Math.round(f.d), seconds: Math.round(f.d / 1.8), coords: [...coords, j.at] }); // setengah berlari
    if (out.length >= top) break;
  }
  return out.map(({ node, ...x }) => x);
}

// ------------------------------------------------------------ rute

/** Telusuri rute menit demi menit melewati prakiraan yang berubah. */
function walk(area, path, cover, slots, t0) {
  let t = t0, ml = 0, ifMl = 0, p = 0, r = 0, thunder = false;
  for (const { ei } of path) {
    const sec = (area.edges[ei].len / WALK_M_PER_MIN) * 60;
    const s = slotAt(slots, t);
    if (!s) return null;
    const bare = (1 - cover[ei]) * sec;
    ml += soak(s.r, bare, s.wind);
    ifMl += soak(ifRate(s.r), bare, s.wind);
    p = Math.max(p, s.p); r = Math.max(r, s.r); thunder ||= isThunder(s.code) && s.p >= 30;
    t += sec * 1000;
  }
  return { t: t0, p, r, ml: Math.round(ml), ifMl: Math.round(ifMl), thunder, state: rainState({ p, r }) };
}

/**
 * Rute tercepat vs paling terlindung, dan hasilnya untuk setiap jam berangkat.
 * Biaya ruas = 0,25 × panjang + panjang tanpa pelindung: memutar hanya bila
 * benar-benar mengurangi waktu di bawah hujan. Genangan menambah ongkos.
 */
export function rainRoute(area, a, b, weather, slots, reports, { at, until }) {
  const { cover } = coverAt(area, weather);
  const puddles = puddleEdges(area, reports);
  const wet = (ei) => area.edges[ei].len * (1.25 - cover[ei] + (puddles.has(ei) ? 2 : 0));
  const fastPath = dijkstra(area, a, b, (ei) => area.edges[ei].len);
  if (!fastPath) return null;
  const dryPath = dijkstra(area, a, b, wet);
  const pack = (path) => {
    const d = describePath(area, path, cover);
    const trip = walk(area, path, cover, slots, at);
    return {
      distance: d.distance, minutes: r1(d.minutes), coverPct: r1(d.shadePct), bareMeters: d.sunMeters, via: d.via, segments: d.segments,
      puddles: path.filter(({ ei }) => puddles.has(ei)).length, trip, ...refugesAlong(area, path, reports),
    };
  };
  const same = fastPath.length === dryPath.length && fastPath.every((e, i) => e.ei === dryPath[i].ei);
  const departures = [];
  for (let t = Math.ceil(at / SLOT_MS) * SLOT_MS - 4 * SLOT_MS; t <= until; t += SLOT_MS) {
    const w = walk(area, dryPath, cover, slots, t);
    if (w) departures.push(w);
  }
  return { path: dryPath, cover, same, driest: pack(dryPath), fastest: pack(fastPath), departures, tilt: Math.round(rainTilt(ifRate(weather.r), weather.wind)) };
}
