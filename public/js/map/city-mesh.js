// Geometri kota: tapak bangunan → dinding, atap (datar, limas, pelana, joglo,
// kubah), parapet, dan perabot atap (toren air, mesin AC). Fungsi murni tanpa
// WebGL, sehingga bisa diuji di Node dan dipakai ulang di beranda.
//
// Satuan: meter lokal, x = timur, y = utara, z = atas. Puncak setiap bangunan
// tetap sama dengan tinggi yang dipakai analisis bayangan.

import { appearance, hash } from '../../../shared/buildings.js';

export const PART = { wall: 0, flat: 1, pitched: 2, prop: 3, dome: 4 };
export const STRIDE = 48; // byte per verteks

const rgb = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const QUALITY_RGB = { t: [22, 110, 98], l: [104, 170, 140], n: [246, 184, 60], e: [190, 196, 190] };

class Builder {
  constructor(nv = 1 << 16, ni = 1 << 17) {
    this.buf = new ArrayBuffer(nv * STRIDE);
    this.f = new Float32Array(this.buf);
    this.b = new Uint8Array(this.buf);
    this.s = new Int8Array(this.buf);
    this.idx = new Uint32Array(ni);
    this.n = 0;
    this.m = 0;
  }
  #grow() {
    const old = this.b;
    this.buf = new ArrayBuffer(old.length * 2);
    this.b = new Uint8Array(this.buf);
    this.b.set(old);
    this.f = new Float32Array(this.buf);
    this.s = new Int8Array(this.buf);
  }
  /** ctx: { wall, accent, q, style, seed, id } · sec: { base, top } */
  v(x, y, z, nx, ny, nz, part, u, w, sec, col, ctx) {
    if ((this.n + 1) * STRIDE > this.buf.byteLength) this.#grow();
    const o = this.n * STRIDE, f = o >> 2;
    this.f[f] = x; this.f[f + 1] = y; this.f[f + 2] = z;
    this.s[o + 12] = nx * 127; this.s[o + 13] = ny * 127; this.s[o + 14] = nz * 127; this.s[o + 15] = part;
    this.f[f + 4] = u; this.f[f + 5] = w; this.f[f + 6] = sec[0]; this.f[f + 7] = sec[1];
    this.b[o + 32] = col[0]; this.b[o + 33] = col[1]; this.b[o + 34] = col[2]; this.b[o + 35] = ctx.style;
    this.b[o + 36] = ctx.accent[0]; this.b[o + 37] = ctx.accent[1]; this.b[o + 38] = ctx.accent[2]; this.b[o + 39] = ctx.seed * 255;
    this.b[o + 40] = ctx.q[0]; this.b[o + 41] = ctx.q[1]; this.b[o + 42] = ctx.q[2]; this.b[o + 43] = 255;
    this.f[f + 11] = ctx.id;
    return this.n++;
  }
  tri(a, b, c) {
    if (this.m + 3 > this.idx.length) { const o = this.idx; this.idx = new Uint32Array(o.length * 2); this.idx.set(o); }
    this.idx[this.m++] = a; this.idx[this.m++] = b; this.idx[this.m++] = c;
  }
  finish() {
    return { vertices: new Uint8Array(this.buf, 0, this.n * STRIDE), indices: this.idx.subarray(0, this.m), vertexCount: this.n, indexCount: this.m };
  }
}

// ---------------------------------------------------------------- geometri 2D

const signedArea = (p) => {
  let s = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) s += p[j][0] * p[i][1] - p[i][0] * p[j][1];
  return s / 2;
};

/** Ring berlawanan jarum jam tanpa titik ganda/segaris. */
export function cleanRing(ring) {
  let p = ring.filter((a, i) => { const b = ring[(i + 1) % ring.length]; return Math.hypot(a[0] - b[0], a[1] - b[1]) > 0.05; });
  if (p.length < 3) return null;
  if (signedArea(p) < 0) p = p.reverse();
  const out = p.filter((b, i) => {
    const a = p[(i + p.length - 1) % p.length], c = p[(i + 1) % p.length];
    const ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - b[0], vy = c[1] - b[1];
    return Math.abs(ux * vy - uy * vx) > 0.015 * Math.hypot(ux, uy) * Math.hypot(vx, vy);
  });
  return out.length >= 3 ? out : null;
}

/** Triangulasi ear clipping; cukup untuk tapak bangunan (≤ beberapa puluh titik). */
export function triangulate(p) {
  const n = p.length, out = [];
  if (n < 3) return out;
  const V = [...Array(n).keys()];
  const cross = (a, b, c) => (p[b][0] - p[a][0]) * (p[c][1] - p[a][1]) - (p[b][1] - p[a][1]) * (p[c][0] - p[a][0]);
  let guard = n * n;
  while (V.length > 3 && guard-- > 0) {
    let cut = false;
    for (let i = 0; i < V.length; i++) {
      const a = V[(i + V.length - 1) % V.length], b = V[i], c = V[(i + 1) % V.length];
      if (cross(a, b, c) <= 1e-9) continue;
      let ok = true;
      for (const q of V) {
        if (q === a || q === b || q === c) continue;
        if (cross(a, b, q) >= -1e-9 && cross(b, c, q) >= -1e-9 && cross(c, a, q) >= -1e-9) { ok = false; break; }
      }
      if (!ok) continue;
      out.push([a, b, c]);
      V.splice(i, 1);
      cut = true;
      break;
    }
    if (!cut) V.splice(0, 1); // ring berpotongan sendiri: lewati satu titik
  }
  if (V.length === 3) out.push([V[0], V[1], V[2]]);
  return out;
}

/** Geser semua sisi ke dalam sejauh d (negatif = ke luar). null bila bentuknya rusak. */
export function inset(p, d) {
  const n = p.length;
  const L = p.map((a, i) => {
    const b = p[(i + 1) % n], len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
    return { ux, uy, x: a[0] - uy * d, y: a[1] + ux * d };
  });
  const out = [];
  for (let i = 0; i < n; i++) {
    const A = L[(i + n - 1) % n], B = L[i];
    const den = A.ux * B.uy - A.uy * B.ux;
    if (Math.abs(den) < 0.08) { out.push([B.x, B.y]); continue; }
    const t = ((B.x - A.x) * B.uy - (B.y - A.y) * B.ux) / den;
    out.push([A.x + A.ux * t, A.y + A.uy * t]);
  }
  for (let i = 0; i < n; i++) {
    const a = out[i], b = out[(i + 1) % n];
    if ((b[0] - a[0]) * L[i].ux + (b[1] - a[1]) * L[i].uy <= 0.02) return null;
    if (Math.hypot(a[0] - p[i][0], a[1] - p[i][1]) > Math.abs(d) * 4) return null;
  }
  return out;
}

const centroid = (p) => {
  let x = 0, y = 0, s = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const c = p[j][0] * p[i][1] - p[i][0] * p[j][1];
    x += (p[j][0] + p[i][0]) * c; y += (p[j][1] + p[i][1]) * c; s += c;
  }
  return s ? [x / (3 * s), y / (3 * s)] : p[0];
};
const inRadius = (p, c) => {
  let r = Infinity;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const ex = p[i][0] - p[j][0], ey = p[i][1] - p[j][1];
    r = Math.min(r, Math.abs((c[0] - p[j][0]) * ey - (c[1] - p[j][1]) * ex) / (Math.hypot(ex, ey) || 1));
  }
  return r;
};

// ---------------------------------------------------------------- bagian bangunan

function walls(B, ring, z0, z1, ctx, col = ctx.wall, part = PART.wall, sec = [z0, z1]) {
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (L < 0.05) continue;
    const nx = (b[1] - a[1]) / L, ny = -(b[0] - a[0]) / L;
    const v0 = B.v(a[0], a[1], z0, nx, ny, 0, part, 0, L, sec, col, ctx);
    const v1 = B.v(b[0], b[1], z0, nx, ny, 0, part, L, L, sec, col, ctx);
    const v2 = B.v(b[0], b[1], z1, nx, ny, 0, part, L, L, sec, col, ctx);
    const v3 = B.v(a[0], a[1], z1, nx, ny, 0, part, 0, L, sec, col, ctx);
    B.tri(v0, v1, v2); B.tri(v0, v2, v3);
  }
}

function cap(B, ring, z, ctx, col, c, rad, tris) {
  const at = ring.map((p) => B.v(p[0], p[1], z, 0, 0, 1, PART.flat, p[0] - c[0], p[1] - c[1], [rad, z], col, ctx));
  for (const [i, j, k] of tris || triangulate(ring)) B.tri(at[i], at[j], at[k]);
}

/** Bidang miring (segi-3/4): u di sepanjang teritis, w = jarak naik lereng. */
function slope(B, pts, col, ctx, part = PART.pitched) {
  const [a, b, c] = pts;
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const nl = Math.hypot(nx, ny, nz) || 1;
  nx /= nl; ny /= nl; nz /= nl;
  const el = Math.hypot(ux, uy, uz) || 1;
  const ex = ux / el, ey = uy / el, ez = uz / el;
  const sx = ny * ez - nz * ey, sy = nz * ex - nx * ez, sz = nx * ey - ny * ex;
  const at = pts.map((p) => {
    const dx = p[0] - a[0], dy = p[1] - a[1], dz = p[2] - a[2];
    return B.v(p[0], p[1], p[2], nx, ny, nz, part, dx * ex + dy * ey + dz * ez, dx * sx + dy * sy + dz * sz, [a[2], c[2]], col, ctx);
  });
  for (let i = 2; i < at.length; i++) B.tri(at[0], at[i - 1], at[i]);
}

function box(B, cx, cy, z, sx, sy, h, ang, col, ctx) {
  if (B.lite && sx < 1.6) return; // perabot kecil tak terlihat dari jauh
  const c = Math.cos(ang), s = Math.sin(ang);
  const ring = [[-sx, -sy], [sx, -sy], [sx, sy], [-sx, sy]].map(([x, y]) => [cx + x * c - y * s, cy + x * s + y * c]);
  walls(B, ring, z, z + h, ctx, col, PART.prop);
  const at = ring.map((p) => B.v(p[0], p[1], z + h, 0, 0, 1, PART.prop, 0, 0, [z, z + h], col, ctx));
  B.tri(at[0], at[1], at[2]); B.tri(at[0], at[2], at[3]);
}

function drum(B, cx, cy, z, r, h, col, ctx, n = 8) {
  if (B.lite && r < 1) return;
  const ring = Array.from({ length: n }, (_, i) => [cx + Math.cos((i / n) * 6.2832) * r, cy + Math.sin((i / n) * 6.2832) * r]);
  walls(B, ring, z, z + h, ctx, col, PART.prop);
  const top = B.v(cx, cy, z + h + r * 0.35, 0, 0, 1, PART.prop, 0, 0, [z, z + h], col, ctx);
  const at = ring.map((p) => B.v(p[0], p[1], z + h, 0, 0, 1, PART.prop, 0, 0, [z, z + h], col, ctx));
  for (let i = 0; i < n; i++) B.tri(top, at[i], at[(i + 1) % n]);
}

function dome(B, cx, cy, z, r, h, col, ctx) {
  const N = 14, M = 6, rows = [];
  for (let j = 0; j <= M; j++) {
    const t = (j / M) * (Math.PI / 2);
    const rr = r * Math.cos(t) * (1 + 0.07 * Math.sin(t * 2)), zz = z + h * 0.86 * Math.sin(t);
    rows.push(Array.from({ length: N }, (_, i) => {
      const a = (i / N) * 6.2832;
      return B.v(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr, zz, Math.cos(a) * Math.cos(t), Math.sin(a) * Math.cos(t), Math.sin(t), PART.dome, (i / N) * 16, j, [z, z + h], col, ctx);
    }));
  }
  for (let j = 0; j < M; j++) for (let i = 0; i < N; i++) {
    const k = (i + 1) % N;
    B.tri(rows[j][i], rows[j][k], rows[j + 1][k]); B.tri(rows[j][i], rows[j + 1][k], rows[j + 1][i]);
  }
  box(B, cx, cy, z + h * 0.84, r * 0.04 + 0.05, r * 0.04 + 0.05, h * 0.16, 0, [214, 178, 84], ctx);
}

/** Sisi terpanjang segi-4 menjadi sisi 0, supaya bubungan mengikuti sumbu panjang. */
function longSideFirst(q) {
  const L = (i) => Math.hypot(q[(i + 1) % 4][0] - q[i][0], q[(i + 1) % 4][1] - q[i][1]);
  return L(0) + L(2) >= L(1) + L(3) ? q : [q[1], q[2], q[3], q[0]];
}
const mid = (a, b, t = 0.5) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

function ridgeRoof(B, q, z0, z1, ctx, col, hipRatio) {
  const p = longSideFirst(q);
  const m0 = mid(p[3], p[0]), m1 = mid(p[1], p[2]); // tengah dua sisi pendek
  const len = Math.hypot(m1[0] - m0[0], m1[1] - m0[1]) || 1;
  const w = (Math.hypot(p[3][0] - p[0][0], p[3][1] - p[0][1]) + Math.hypot(p[2][0] - p[1][0], p[2][1] - p[1][1])) / 2;
  const t = Math.min(0.49, (w * 0.5 * hipRatio) / len);
  const r0 = [...mid(m0, m1, t), z1], r1 = [...mid(m0, m1, 1 - t), z1];
  const P = p.map((v) => [v[0], v[1], z0]);
  slope(B, [P[0], P[1], r1, r0], col, ctx);
  slope(B, [P[2], P[3], r0, r1], col, ctx);
  const end = hipRatio > 0.05 ? [PART.pitched, col] : [PART.prop, ctx.wall]; // pelana: sopi-sopi dinding
  slope(B, [P[1], P[2], r1], end[1], ctx, end[0]);
  slope(B, [P[3], P[0], r0], end[1], ctx, end[0]);
}

const pyramid = (B, ring, c, z0, z1, ctx, col) => ring.forEach((a, i) => {
  const b = ring[(i + 1) % ring.length];
  slope(B, [[a[0], a[1], z0], [b[0], b[1], z0], [c[0], c[1], z1]], col, ctx);
});

function skirt(B, outer, inner, z0, z1, ctx, col) {
  outer.forEach((a, i) => {
    const j = (i + 1) % outer.length, b = outer[j];
    slope(B, [[a[0], a[1], z0], [b[0], b[1], z0], [inner[j][0], inner[j][1], z1], [inner[i][0], inner[i][1], z1]], col, ctx);
  });
}

// ---------------------------------------------------------------- perakitan

const TANK = [[236, 118, 38], [236, 118, 38], [44, 108, 176], [206, 210, 208]]; // toren oranye paling umum
const MECH = [168, 170, 166];

function addBuilding(B, ring, b, id) {
  const area = Math.abs(signedArea(ring));
  const c = centroid(ring);
  const rad = inRadius(ring, c);
  let per = 0;
  ring.forEach((a, i) => { const d = ring[(i + 1) % ring.length]; per += Math.hypot(a[0] - d[0], a[1] - d[1]); });
  const width = Math.max(2, per / 4 - Math.sqrt(Math.max(0, (per * per) / 16 - area))); // sisi pendek persegi setara
  const seed = hash(ring[0][0] * 0.37, ring[0][1] * 0.53);
  const look = appearance(b, { area, width, seed });
  const R = (i) => hash(seed * 311.1, i);
  const ctx = { wall: rgb(look.wall), accent: rgb(look.accent), q: QUALITY_RGB[b.s] || QUALITY_RGB.e, style: look.style, seed, id };
  const roofCol = rgb(look.roof.color);
  const h = Math.max(2.2, b.h);
  const tris = triangulate(ring);
  const ang = Math.atan2(ring[1][1] - ring[0][1], ring[1][0] - ring[0][0]);

  // kanopi: hanya pelat atap + tiang
  if (look.kind === 'atap') {
    const t = Math.min(0.5, h * 0.15);
    walls(B, ring, h - t, h, ctx, roofCol, PART.prop);
    cap(B, ring, h, ctx, roofCol, c, rad, tris);
    const posts = ring.length <= 8 ? ring : ring.filter((_, i) => i % Math.ceil(ring.length / 8) === 0);
    for (const p of posts) box(B, p[0] + (c[0] - p[0]) * 0.04, p[1] + (c[1] - p[1]) * 0.04, 0, 0.12, 0.12, h - t, ang, [150, 154, 154], ctx);
    return look;
  }

  const shape = look.roof.shape;
  if ('hgpmj'.includes(shape) && look.roof.rise > 0.5) {
    const z = h - look.roof.rise;
    const eaves = inset(ring, -Math.min(0.55, width * 0.08)) || ring;
    walls(B, ring, 0, z + 0.05, ctx);
    if (shape === 'p' || (shape === 'h' && ring.length === 3)) pyramid(B, eaves, c, z, h, ctx, roofCol);
    else if (shape === 'j') {
      // joglo: serambi landai lalu soko guru yang curam
      const inner = inset(eaves, rad * 0.52);
      if (inner) {
        const zm = z + (h - z) * 0.38;
        skirt(B, eaves, inner, z, zm, ctx, roofCol);
        if (inner.length === 4) ridgeRoof(B, inner, zm, h, ctx, roofCol, 0.8);
        else pyramid(B, inner, c, zm, h, ctx, roofCol);
      } else pyramid(B, eaves, c, z, h, ctx, roofCol);
    } else if (ring.length === 4 && shape !== 'm') ridgeRoof(B, eaves, z, h, ctx, roofCol, shape === 'g' ? 0 : 0.95);
    else {
      // tapak tak beraturan: limasan terpancung yang mengikuti bentuk denah
      let inner = null;
      for (const k of [0.82, 0.6, 0.4, 0.22, 0.1]) if ((inner = inset(eaves, Math.max(0.4, width * 0.5 * k)))) break;
      if (inner) {
        skirt(B, eaves, inner, z, h, ctx, roofCol);
        cap(B, inner, h, ctx, roofCol, c, 0);
      } else cap(B, eaves, z, ctx, roofCol, c, 0);
    }
    return look;
  }

  // --- menara bermahkota
  const inner = look.crown && rad > 7 ? inset(ring, Math.min(rad * 0.22, 6)) : null;
  if (inner && look.crown === 'mundur') {
    const z = h * 0.9;
    walls(B, ring, 0, z, ctx, ctx.wall, PART.wall, [0, h]);
    cap(B, ring, z, ctx, [176, 178, 174], c, 0, tris);
    walls(B, inner, z, h, ctx, ctx.wall, PART.wall, [0, h]);
    cap(B, inner, h - 0.8, ctx, roofCol, c, rad * 0.7);
    return look;
  }
  if (look.crown === 'miring' || look.crown === 'pena') {
    // puncak miring: tinggi tiap sudut mengikuti posisinya sepanjang sumbu
    const pen = look.crown === 'pena', low = h * (pen ? 0.74 : 0.92), hi = pen ? h * 0.87 : h;
    const a = ang + (R(8) > 0.5 ? Math.PI : 0), dx = Math.cos(a), dy = Math.sin(a);
    const pr = ring.map((p) => (p[0] - c[0]) * dx + (p[1] - c[1]) * dy);
    const lo = Math.min(...pr), span = Math.max(...pr) - lo || 1;
    walls(B, ring, 0, low, ctx, ctx.wall, PART.wall, [0, h]);
    const top = ring.map((p, i) => [p[0], p[1], low + (hi - low) * ((pr[i] - lo) / span)]);
    ring.forEach((p, i) => {
      const j = (i + 1) % ring.length, q = ring[j], L = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      const nx = (q[1] - p[1]) / L, ny = -(q[0] - p[0]) / L, sec = [0, h];
      const at = [[p[0], p[1], low, 0], [q[0], q[1], low, L], [...top[j], L], [...top[i], 0]].map(([x, y, z, u]) => B.v(x, y, z, nx, ny, 0, PART.wall, u, L, sec, ctx.wall, ctx));
      B.tri(at[0], at[1], at[2]); B.tri(at[0], at[2], at[3]);
    });
    const nl = Math.hypot((hi - low) / span, 1), s = (hi - low) / span / nl;
    const at = top.map((p) => B.v(p[0], p[1], p[2], -dx * s, -dy * s, 1 / nl, PART.flat, p[0] - c[0], p[1] - c[1], [0, p[2]], ctx.accent, ctx));
    for (const [i, j, k] of tris) B.tri(at[i], at[j], at[k]);
    if (pen) box(B, c[0] + dx * rad * 0.5, c[1] + dy * rad * 0.5, low, 0.7, 0.7, h - low, ang, [226, 230, 230], ctx);
    return look;
  }

  // --- atap datar + parapet + perabot
  if (look.dome) {
    const z = h * (area > 250 ? 0.55 : 0.6), r = Math.min(rad * 0.62, 11);
    walls(B, ring, 0, z, ctx);
    cap(B, ring, z - 0.4, ctx, roofCol, c, 0, tris);
    drum(B, c[0], c[1], z - 0.4, r * 1.04, Math.min(1.4, h * 0.1), ctx.wall, ctx, 14);
    dome(B, c[0], c[1], z + Math.min(1.4, h * 0.1) - 0.4, r, h - z - Math.min(1.4, h * 0.1) + 0.4, rgb(look.dome), ctx);
    if (rad > 7) for (const p of ring.length === 4 ? ring : []) dome(B, c[0] + (p[0] - c[0]) * 0.82, c[1] + (p[1] - c[1]) * 0.82, z - 0.4, 1.5, Math.min(3.4, (h - z) * 0.6), rgb(look.dome), ctx);
    return look;
  }
  const par = h > 60 ? 1.6 : h > 7 ? 0.9 : 0.45;
  walls(B, ring, 0, h, ctx);
  cap(B, ring, h - par, ctx, roofCol, c, h > 90 && R(9) < 0.55 ? rad : 0, tris);
  const z = h - par;
  if (h < 17) {
    if (area > 45 && R(10) < 0.62) {
      const p = [c[0] + (ring[0][0] - c[0]) * 0.5, c[1] + (ring[0][1] - c[1]) * 0.5];
      box(B, p[0], p[1], z, 0.75, 0.75, 1.0, ang, [150, 148, 142], ctx);
      drum(B, p[0], p[1], z + 1.0, 0.62, 1.1, TANK[Math.floor(R(11) * TANK.length)], ctx);
    }
    if (area > 160 && R(12) < 0.6) box(B, c[0], c[1], z, 1.5, 1.2, 2.2, ang, ctx.wall, ctx);
  } else {
    const k = Math.min(rad * 0.38, 9);
    if (k > 1.2) box(B, c[0] + Math.cos(ang) * rad * (h > 90 ? 0 : 0.3), c[1] + Math.sin(ang) * rad * 0.3, z, k, k * 0.6, Math.min(4.5, 1.6 + h * 0.03), ang, MECH, ctx);
    for (let i = 0; i < 4 && rad > 5; i++) {
      const a = ang + 0.8 + i * 1.5708;
      box(B, c[0] + Math.cos(a) * rad * 0.68, c[1] + Math.sin(a) * rad * 0.68, z, 1.1, 0.8, 1.3, ang, [206, 208, 204], ctx);
    }
  }
  return look;
}

/** @param buildings [{ xy, h, ... }] · opts.lite tanpa perabot atap kecil · @returns { mesh, looks } */
export function buildCityMesh(buildings, meta, { lite = false } = {}) {
  const B = new Builder();
  B.lite = lite;
  const looks = new Array(buildings.length);
  buildings.forEach((g, i) => {
    const ring = cleanRing(g.xy);
    if (ring) looks[i] = addBuilding(B, ring, meta[i], i);
  });
  return { mesh: B.finish(), looks };
}

// ---------------------------------------------------------------- pohon

/** Satu pohon satuan (jari-jari tajuk 1, tinggi 1): batang + gumpalan daun. */
export function treeMesh() {
  const pos = [], nor = [], leaf = [], idx = [];
  const push = (p, n, k) => { pos.push(...p); nor.push(...n); leaf.push(k); return leaf.length - 1; };
  // batang bercabang tiga
  const limb = (x0, y0, z0, x1, y1, z1, r0, r1) => {
    const a = [], b = [];
    for (let i = 0; i < 6; i++) {
      const t = (i / 6) * 6.2832, c = Math.cos(t), s = Math.sin(t);
      a.push(push([x0 + c * r0, y0 + s * r0, z0], [c, s, 0], 0));
      b.push(push([x1 + c * r1, y1 + s * r1, z1], [c, s, 0], 0));
    }
    for (let i = 0; i < 6; i++) { const j = (i + 1) % 6; idx.push(a[i], a[j], b[j], a[i], b[j], b[i]); }
  };
  limb(0, 0, 0, 0, 0, 0.42, 0.1, 0.07);
  limb(0, 0, 0.38, 0.42, 0.1, 0.66, 0.06, 0.03);
  limb(0, 0, 0.38, -0.28, 0.36, 0.68, 0.06, 0.03);
  limb(0, 0, 0.38, -0.12, -0.44, 0.64, 0.06, 0.03);
  // gumpalan: bola UV kecil yang digembungkan tak rata
  const blob = (cx, cy, cz, rx, rz, sd) => {
    const N = 9, M = 6, rows = [];
    for (let j = 0; j <= M; j++) {
      const t = (j / M) * Math.PI, row = [];
      for (let i = 0; i < N; i++) {
        const a = ((i + (j % 2) * 0.5) / N) * 6.2832;
        const n = [Math.cos(a) * Math.sin(t), Math.sin(a) * Math.sin(t), Math.cos(t)];
        const w = 0.88 + 0.2 * hash(sd + i * 3.7, j * 1.9);
        row.push(push([cx + n[0] * rx * w, cy + n[1] * rx * w, cz + n[2] * rz * w], n, 0.4 + 0.6 * (cz + n[2] * rz)));
      }
      rows.push(row);
    }
    for (let j = 0; j < M; j++) for (let i = 0; i < N; i++) {
      const k = (i + 1) % N;
      idx.push(rows[j][i], rows[j + 1][i], rows[j + 1][k], rows[j][i], rows[j + 1][k], rows[j][k]);
    }
  };
  blob(0.02, 0, 0.78, 0.62, 0.22, 1);
  blob(0.46, 0.14, 0.68, 0.5, 0.19, 2);
  blob(-0.32, 0.42, 0.69, 0.5, 0.2, 3);
  blob(-0.2, -0.48, 0.66, 0.5, 0.18, 4);
  blob(0.34, -0.42, 0.63, 0.42, 0.16, 5);
  const data = new Float32Array(leaf.length * 7);
  for (let i = 0; i < leaf.length; i++) data.set([pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2], nor[i * 3], nor[i * 3 + 1], nor[i * 3 + 2], leaf[i]], i * 7);
  return { data, indices: new Uint16Array(idx) };
}
