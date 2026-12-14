// Alat yang menjawab pertanyaan sehari-hari, di atas model bayangan yang sama:
//   sideGuide   — jalan di sisi kiri atau kanan? (pemrograman dinamis)
//   parking     — parkir di mana supaya tetap teduh sampai saya kembali?
//   plantTrees  — kalau hanya ada N bibit, ditanam di mana? (cakupan maksimum, greedy)
//   meetingPoint— bertemu di mana supaya dua orang sama-sama tidak kepanasan?

import { castShadows, ShadeIndex, shadowVector, MIN_SUN_ALT, MAX_SHADOW_M } from '../../shared/shadow.js';
import { bboxOf, dist, pointInRing, pointSegment, GridIndex } from '../../shared/geo.js';
import { sunPosition, localDate, sunTimes } from '../../shared/solar.js';
import { MinHeap } from '../lib/heap.js';
import { sunIntensity, exposureAt, shadeIndexAt, describePath, sunAt, WALK_M_PER_MIN } from './analysis.js';

const DIRS8 = ['utara', 'timur laut', 'timur', 'tenggara', 'selatan', 'barat daya', 'barat', 'barat laut'];
const compass = (dx, dy) => DIRS8[Math.round((((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360) / 45) % 8];
const r1 = (v) => Math.round(v * 10) / 10;

/** Hanya objek yang bayangannya mungkin mencapai kotak ini. */
export function localScene(area, [x0, y0, x1, y1]) {
  const p = MAX_SHADOW_M;
  const near = (b) => b[2] >= x0 - p && b[0] <= x1 + p && b[3] >= y0 - p && b[1] <= y1 + p;
  return {
    buildings: area.scene.buildings.filter((b) => near((b.bbox ??= bboxOf(b.xy)))),
    trees: area.scene.trees.filter((t) => near([t.xy[0], t.xy[1], t.xy[0], t.xy[1]])),
    canopies: area.scene.canopies,
  };
}

const sunOf = (area, date) => sunPosition(date, area.meta.center[1], area.meta.center[0]);
const indexOf = (scene, sun) => new ShadeIndex(sun.altitude <= MIN_SUN_ALT ? null : castShadows(scene, sun));

/** Dijkstra ke semua simpul. @returns { cost, meters, via } */
export function spread(area, from, costOf, maxMeters = Infinity) {
  const n = area.nodeXY.length;
  const cost = new Float64Array(n).fill(Infinity), meters = new Float64Array(n).fill(Infinity);
  const via = new Int32Array(n).fill(-1);
  const heap = new MinHeap();
  cost[from] = 0; meters[from] = 0;
  heap.push(0, from);
  while (heap.size) {
    const [c, v] = heap.pop();
    if (c > cost[v]) continue;
    for (const ei of area.adj[v]) {
      const e = area.edges[ei], w = e.a === v ? e.b : e.a;
      const m = meters[v] + e.len, nc = c + costOf(ei);
      if (m > maxMeters || nc >= cost[w]) continue;
      cost[w] = nc; meters[w] = m; via[w] = ei;
      heap.push(nc, w);
    }
  }
  return { cost, meters, via };
}

export function pathTo(area, via, from, to) {
  const path = [];
  for (let v = to; v !== from; ) {
    const ei = via[v];
    if (ei < 0) return null;
    const e = area.edges[ei], prev = e.a === v ? e.b : e.a;
    path.push({ ei, forward: e.a === prev });
    v = prev;
  }
  return path.reverse();
}

// ------------------------------------------------------------ pemandu sisi trotoar

const CROSS_COST = 14; // menyeberang "seharga" 14 m terik: jangan bolak-balik demi sedikit teduh

const fraction = (arr, index) => {
  if (!arr?.length) return 0;
  let hit = 0;
  for (let i = 0; i < arr.length; i += 2) if (index.isShaded(arr[i], arr[i + 1])) hit++;
  return hit / (arr.length / 2);
};

/**
 * Pilih sisi jalan untuk setiap ruas dengan pemrograman dinamis dua keadaan
 * (kiri/kanan menurut arah jalan), meminimalkan meter terik + ongkos menyeberang.
 */
export function sideGuide(area, path, index, sun) {
  if (!path.length || sun.altitude <= MIN_SUN_ALT) return { steps: [], crossings: 0, sunMeters: 0 };
  const rows = path.map(({ ei, forward }) => {
    const e = area.edges[ei];
    const two = !!e.samples.right && !e.c;
    const a = e.c ? 1 : fraction(e.samples.left, index);
    const b = two ? fraction(e.samples.right, index) : a;
    return { e, forward, two, L: forward ? a : b, R: forward ? b : a };
  });
  const D = [[0, 0]], from = [];
  rows.forEach((r, i) => {
    const sunL = (1 - r.L) * r.e.len, sunR = (1 - r.R) * r.e.len;
    // di jalur tanpa dua sisi (setapak, beratap) berpindah sisi tidak berongkos
    const x = r.two && (i === 0 || rows[i - 1].two) ? CROSS_COST : 0;
    const [pl, pr] = D[i];
    const l = pl <= pr + x ? [pl, 0] : [pr + x, 1], q = pr <= pl + x ? [pr, 1] : [pl + x, 0];
    D.push([l[0] + sunL, q[0] + sunR]);
    from.push([l[1], q[1]]);
  });
  const side = new Array(rows.length);
  let s = D.at(-1)[0] <= D.at(-1)[1] ? 0 : 1;
  for (let i = rows.length - 1; i >= 0; i--) { side[i] = s; s = from[i][s]; }

  const steps = [];
  let crossings = 0, sunMeters = 0, lastSide = null;
  rows.forEach((r, i) => {
    const kind = r.e.c ? 'beratap' : !r.two ? 'setapak' : side[i] ? 'kanan' : 'kiri';
    const shade = side[i] ? r.R : r.L;
    const g = r.forward ? r.e.g : r.e.g.slice().reverse();
    const xy = r.forward ? r.e.xy : r.e.xy.slice().reverse();
    const dx = xy.at(-1)[0] - xy[0][0], dy = xy.at(-1)[1] - xy[0][1];
    const cross = r.two && lastSide !== null && lastSide !== side[i];
    if (r.two) { if (cross) crossings++; lastSide = side[i]; }
    sunMeters += (1 - shade) * r.e.len;
    const last = steps.at(-1);
    if (last && last.kind === kind && last.street === (r.e.n || '')) {
      last.meters += r.e.len; last.shadeM += shade * r.e.len; last.coords.push(...g.slice(1)); last.dx += dx; last.dy += dy;
    } else steps.push({ kind, street: r.e.n || '', meters: r.e.len, shadeM: shade * r.e.len, coords: g.slice(), dx, dy, cross });
  });
  return {
    crossings,
    sunMeters: Math.round(sunMeters),
    steps: steps.map(({ dx, dy, shadeM, ...st }) => ({
      ...st,
      meters: Math.round(st.meters),
      shadePct: Math.round((100 * shadeM) / Math.max(1, st.meters)),
      heading: compass(dx, dy),
      face: st.kind === 'kiri' ? compass(-dy, dx) : st.kind === 'kanan' ? compass(dy, -dx) : null,
    })),
  };
}

// ------------------------------------------------------------ parkir teduh

const PARK_STEP_MIN = 10;

/**
 * Cuplik tepi jalan (bukan jalan arteri) di sekitar tujuan, simulasikan bayangan
 * dari waktu datang sampai pulang, lalu urutkan menurut menit terik. 45 menit
 * terakhir diberi bobot ganda: itulah yang menentukan jok panas atau tidak.
 */
export function parking(area, at, slot, { minutes = 120, radius = 260, top = 6 } = {}) {
  const c = area.proj.fwd(at);
  const tz = area.meta.tzOffset;
  const node = area.nearestNode(at);
  const walk = node ? spread(area, node.node, (ei) => area.edges[ei].len, radius * 2.5).meters : null;

  const spots = [];
  for (const e of area.edges) {
    if (e.c || !'RLVTS'.includes(e.k) || !e.samples.right) continue;
    for (const [key, sgn] of [['left', 1], ['right', -1]]) {
      const arr = e.samples[key];
      for (let i = 0; i < arr.length; i += 4) {
        const p = [arr[i], arr[i + 1]];
        if (dist(p, c) > radius) continue;
        const a = e.xy[0], b = e.xy.at(-1);
        const meters = walk ? Math.min(walk[e.a] + dist(p, a), walk[e.b] + dist(p, b)) : dist(p, c);
        if (!Number.isFinite(meters)) continue;
        spots.push({ p, meters: meters + (node?.distance ?? 0), street: e.n || '', side: compass(-(b[1] - a[1]) * sgn, (b[0] - a[0]) * sgn) });
      }
    }
  }
  if (!spots.length) return { spots: [], steps: [], average: null, candidates: 0 };

  const scene = localScene(area, bboxOf(spots.map((s) => s.p)));
  // jangan sarankan titik yang jatuh di dalam tapak bangunan
  const solid = new GridIndex(40);
  for (const b of scene.buildings) solid.insert(b.bbox, b.xy);
  const free = spots.filter(({ p }) => !solid.at(p[0], p[1]).some((ring) => pointInRing(p[0], p[1], ring)));

  const steps = [];
  for (let m = 0; m < minutes; m += PARK_STEP_MIN) {
    const t = slot.minutes + m + PARK_STEP_MIN / 2;
    const sun = sunOf(area, localDate(slot.ymd, t, tz));
    steps.push({ t: slot.minutes + m, I: sunIntensity(sun.altitude), index: indexOf(scene, sun), late: minutes - m <= 45 });
  }
  for (const s of free) {
    s.line = steps.map((st) => (st.I > 0 && !st.index.isShaded(s.p[0], s.p[1]) ? 1 : 0));
    s.sun = s.line.reduce((a, v) => a + v, 0) * PARK_STEP_MIN;
    s.late = s.line.reduce((a, v, i) => a + (steps[i].late ? v : 0), 0) * PARK_STEP_MIN;
    s.score = s.line.reduce((a, v, i) => a + v * steps[i].I * PARK_STEP_MIN * (steps[i].late ? 2 : 1), 0) + s.meters * 0.06;
  }
  free.sort((a, b) => a.score - b.score);
  const out = [];
  for (const s of free) {
    if (out.length >= top) break;
    if (out.some((o) => dist(o.p, s.p) < 28)) continue;
    out.push(s);
  }
  const avg = free.reduce((a, s) => a + s.sun, 0) / Math.max(1, free.length);
  return {
    candidates: free.length,
    average: Math.round(avg),
    step: PARK_STEP_MIN,
    from: slot.minutes,
    spots: out.map((s) => ({
      at: area.proj.inv(s.p), street: s.street, side: s.side, walkMeters: Math.round(s.meters),
      sunMinutes: s.sun, lateSun: s.late, seat: s.late === 0 ? 'adem' : s.late <= 20 ? 'hangat' : 'panas', line: s.line,
    })),
  };
}

// ------------------------------------------------------------ tanam pohon

/**
 * Di mana N pohon paling banyak mengurangi terik di rute ini?
 * Masalah cakupan maksimum, diselesaikan greedy: tiap putaran pilih lubang tanam
 * dengan tambahan teduh terbesar (dibobot intensitas matahari per jam).
 */
export function plantTrees(area, edgeIds, ymd, { n = 5, size = { r: 4, h: 9 } } = {}) {
  const tz = area.meta.tzOffset;
  const ids = [...new Set(edgeIds)].filter((ei) => !area.edges[ei].c);
  const bounds = bboxOf(edgeIds.flatMap((ei) => area.edges[ei].xy));
  const scene = localScene(area, bounds);
  const { sunrise, sunset } = sunTimes(ymd, area.meta.center[1], area.meta.center[0], tz);
  const hours = [];
  for (let h = Math.ceil(sunrise / 60) + 1; h * 60 <= sunset - 60; h++) {
    const sun = sunOf(area, localDate(ymd, h * 60, tz));
    hours.push({ h, I: sunIntensity(sun.altitude), shift: shadowVector(sun, size.h * 0.75), index: indexOf(scene, sun) });
  }

  // titik sampel per (ruas, sisi) dan keadaan teduh awal per jam
  const pts = [], groups = [];
  for (const ei of ids) for (const key of ['left', 'right']) {
    const arr = area.edges[ei].samples[key];
    if (!arr) continue;
    const g = { ei, key, start: pts.length, n: arr.length / 2 };
    for (let i = 0; i < arr.length; i += 2) pts.push([arr[i], arr[i + 1], groups.length]);
    groups.push(g);
  }
  const state = hours.map((H) => Uint8Array.from(pts, ([x, y]) => (H.index.isShaded(x, y) ? 1 : 0)));
  const hit = hours.map((_, t) => Int32Array.from(groups, (g) => { let s = 0; for (let i = 0; i < g.n; i++) s += state[t][g.start + i]; return s; }));
  const byEdge = new Map();
  groups.forEach((g, i) => (byEdge.get(g.ei) || byEdge.set(g.ei, []).get(g.ei)).push(i));

  const covered = edgeIds.reduce((s, ei) => s + (area.edges[ei].c ? area.edges[ei].len : 0), 0);
  const total = edgeIds.reduce((s, ei) => s + area.edges[ei].len, 0) || 1;
  const pctAt = (hits) => {
    let m = covered;
    for (const [ei, gs] of byEdge) m += area.edges[ei].len * Math.max(...gs.map((i) => hits[i] / groups[i].n));
    return (100 * m) / total;
  };
  const before = hours.map((_, t) => pctAt(hit[t]));

  // kandidat lubang tanam: sedikit di luar garis trotoar, bebas bangunan & pohon lama
  const solid = new GridIndex(40);
  for (const b of scene.buildings) solid.insert(b.bbox, b.xy);
  const old = new GridIndex(20);
  for (const t of scene.trees) old.insert([t.xy[0], t.xy[1], t.xy[0], t.xy[1]], t.xy);
  const crowded = (x, y) => { for (const dx of [-5, 0, 5]) for (const dy of [-5, 0, 5]) if (old.at(x + dx, y + dy).some((q) => Math.hypot(q[0] - x, q[1] - y) < 5)) return true; return false; };
  const cand = [];
  for (const ei of ids) {
    const e = area.edges[ei];
    for (let k = 1; k < e.xy.length; k++) {
      const a = e.xy[k - 1], b = e.xy[k], L = dist(a, b);
      if (L < 3) continue;
      const nx = -(b[1] - a[1]) / L, ny = (b[0] - a[0]) / L;
      for (let d = Math.min(3, L / 2); d < L; d += 6) for (const s of [1, -1]) {
        const off = (e.w || 1.5) + 1.2;
        const x = a[0] + ((b[0] - a[0]) * d) / L + nx * off * s, y = a[1] + ((b[1] - a[1]) * d) / L + ny * off * s;
        if (solid.at(x, y).some((r) => pointInRing(x, y, r)) || crowded(x, y)) continue;
        cand.push({ xy: [x, y], street: e.n || '' });
      }
    }
  }
  const grid = new GridIndex(12);
  pts.forEach(([x, y], i) => grid.insert([x, y, x, y], i));
  for (const c of cand) {
    c.cover = hours.map((H) => {
      if (!H.shift) return [];
      const x = c.xy[0] + H.shift[0], y = c.xy[1] + H.shift[1], R = size.r, out = [];
      const seen = new Set();
      for (let gx = x - R; gx <= x + R + 12; gx += 12) for (let gy = y - R; gy <= y + R + 12; gy += 12) {
        const cell = grid.at(gx, gy);
        if (seen.has(cell)) continue;
        seen.add(cell);
        for (const i of cell) if (Math.hypot(pts[i][0] - x, pts[i][1] - y) <= R) out.push(i);
      }
      return out;
    });
  }

  const run = (choose, count) => {
    const st = state.map((a) => a.slice()), hs = hit.map((a) => a.slice()), picks = [];
    const gainOf = (c) => {
      let g = 0;
      hours.forEach((H, t) => {
        if (!H.I || !c.cover[t].length) return;
        const add = new Map();
        for (const i of c.cover[t]) if (!st[t][i]) add.set(pts[i][2], (add.get(pts[i][2]) || 0) + 1);
        const touched = new Set([...add.keys()].map((gi) => groups[gi].ei));
        for (const ei of touched) {
          const gs = byEdge.get(ei), len = area.edges[ei].len;
          const was = Math.max(...gs.map((i) => hs[t][i] / groups[i].n));
          const now = Math.max(...gs.map((i) => (hs[t][i] + (add.get(i) || 0)) / groups[i].n));
          let any = 0;
          for (const i of gs) any += (add.get(i) || 0) / groups[i].n;
          g += H.I * len * (now - was + 0.12 * any); // 0,12: hargai sisi yang belum unggul, agar pohon berikutnya menyambung
        }
      });
      return g;
    };
    for (let k = 0; k < count; k++) {
      const c = choose(k, gainOf, picks);
      if (!c) break;
      hours.forEach((_, t) => { for (const i of c.cover[t]) if (!st[t][i]) { st[t][i] = 1; hs[t][pts[i][2]]++; } });
      picks.push(c);
    }
    return { picks, pct: hours.map((_, t) => pctAt(hs[t])) };
  };
  const best = run((_, gainOf, picks) => {
    let b = null, bg = 1e-6;
    for (const c of cand) {
      if (picks.some((p) => dist(p.xy, c.xy) < size.r * 1.3)) continue;
      const g = gainOf(c);
      if (g > bg) { bg = g; b = c; }
    }
    return b;
  }, n);
  // pembanding: jumlah pohon sama, ditanam berjarak rata
  const even = run((k) => cand[Math.floor(((k + 0.5) / n) * cand.length)], cand.length ? n : 0);

  const w = hours.reduce((s, H) => s + H.I, 0) || 1;
  const mean = (a) => r1(a.reduce((s, v, i) => s + v * hours[i].I, 0) / w);
  return {
    candidates: cand.length,
    size,
    trees: best.picks.map((c) => ({ at: area.proj.inv(c.xy), street: c.street })),
    hours: hours.map((H, i) => ({ h: H.h, before: r1(before[i]), after: r1(best.pct[i]) })),
    meanBefore: mean(before), meanAfter: mean(best.pct), meanEven: mean(even.pct),
  };
}

// ------------------------------------------------------------ titik temu

/**
 * Titik yang meminimalkan beban orang yang paling kepanasan (minimax), bukan
 * titik tengah jarak. Titik yang sedang teduh diutamakan, karena ada yang menunggu.
 */
export function meetingPoint(area, a, b, slot, { alpha = 4, maxMeters = 2500 } = {}) {
  const { shade } = exposureAt(area, slot);
  const sun = sunAt(area, slot.date), I = sun.intensity;
  const index = shadeIndexAt(area, slot);
  const cost = (ei) => area.edges[ei].len * (1 + alpha * (1 - shade[ei]) * I);
  const A = spread(area, a, cost, maxMeters), B = spread(area, b, cost, maxMeters);
  let best = -1, bs = Infinity, mid = -1, ms = Infinity;
  for (let i = 0; i < area.nodeXY.length; i++) {
    if (!Number.isFinite(A.cost[i]) || !Number.isFinite(B.cost[i])) continue;
    const [x, y] = area.nodeXY[i];
    // teduh untuk menunggu: cukup ada naungan dalam 8 m
    const wait = index.isShaded(x, y) || [[8, 0], [-8, 0], [0, 8], [0, -8]].some(([dx, dy]) => index.isShaded(x + dx, y + dy));
    const s = Math.max(A.cost[i], B.cost[i]) + 0.15 * (A.cost[i] + B.cost[i]) + (wait ? 0 : 120 * I);
    if (s < bs) { bs = s; best = i; }
    const m = Math.max(A.meters[i], B.meters[i]) + 0.01 * (A.meters[i] + B.meters[i]);
    if (m < ms) { ms = m; mid = i; }
  }
  if (best < 0) return null;
  const legs = (node) => [[A, a], [B, b]].map(([S, from]) => describePath(area, pathTo(area, S.via, from, node) || [], shade));
  const nearestPoi = (node) => {
    let p = null, d = 90;
    for (const o of area.data.pois) { const q = dist(area.proj.fwd(o.p), area.nodeXY[node]); if (q < d) { d = q; p = { kind: o.k, name: o.n, meters: Math.round(q) }; } }
    return p;
  };
  const pack = (node) => {
    const [la, lb] = legs(node);
    return { at: area.data.graph.nodes[node], a: la, b: lb, worstSun: Math.max(la.sunMinutes, lb.sunMinutes) };
  };
  return { sun, best: { ...pack(best), poi: nearestPoi(best) }, middle: pack(mid), same: best === mid };
}

/** Nama jalan terdekat dari sebuah titik (untuk label). */
export function streetNear(area, lnglat, max = 60) {
  const p = area.proj.fwd(lnglat);
  let best = '', bd = max;
  for (const e of area.edges) {
    if (!e.n) continue;
    for (let i = 1; i < e.xy.length; i++) { const { d } = pointSegment(p, e.xy[i - 1], e.xy[i]); if (d < bd) { bd = d; best = e.n; } }
  }
  return best;
}
export { WALK_M_PER_MIN };
