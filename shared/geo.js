// Geometri dasar dalam sistem koordinat lokal (meter).
//
// Area kajian berukuran ±2 km, jadi proyeksi equirectangular yang berpusat di
// tengah area cukup: distorsi jarak < 0,05 %. Semua analisis (bayangan,
// sampling trotoar, jarak) dilakukan dalam meter, lalu dikembalikan ke WGS84
// hanya untuk ditampilkan.

const M_PER_DEG_LAT = 110_574;
const M_PER_DEG_LNG_EQ = 111_320;

export function createProjection(lng0, lat0) {
  const kx = M_PER_DEG_LNG_EQ * Math.cos((lat0 * Math.PI) / 180);
  const ky = M_PER_DEG_LAT;
  return {
    origin: [lng0, lat0],
    fwd: ([lng, lat]) => [(lng - lng0) * kx, (lat - lat0) * ky],
    inv: ([x, y]) => [lng0 + x / kx, lat0 + y / ky],
  };
}

export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function polylineLength(pts) {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += dist(pts[i - 1], pts[i]);
  return s;
}

/** Luas poligon (shoelace), meter persegi, selalu positif. */
export function ringArea(ring) {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    s += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
  }
  return Math.abs(s / 2);
}

/** Convex hull (monotone chain, Andrew 1979). Mengembalikan ring berlawanan jarum jam tanpa titik penutup. */
export function convexHull(points) {
  const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

/** Uji titik-dalam-poligon (ray casting). */
export function pointInRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function bboxOf(ring) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

/** Indeks spasial grid seragam: cepat, tanpa dependensi, cocok untuk objek berukuran mirip. */
export class GridIndex {
  constructor(cellSize = 40) {
    this.cell = cellSize;
    this.cells = new Map();
  }
  key(cx, cy) {
    return cx * 100_003 + cy;
  }
  insert(bbox, item) {
    const c = this.cell;
    for (let cx = Math.floor(bbox[0] / c); cx <= Math.floor(bbox[2] / c); cx++) {
      for (let cy = Math.floor(bbox[1] / c); cy <= Math.floor(bbox[3] / c); cy++) {
        const k = this.key(cx, cy);
        let bucket = this.cells.get(k);
        if (!bucket) this.cells.set(k, (bucket = []));
        bucket.push(item);
      }
    }
  }
  at(x, y) {
    return this.cells.get(this.key(Math.floor(x / this.cell), Math.floor(y / this.cell))) || EMPTY;
  }
}
const EMPTY = Object.freeze([]);

/** Jarak titik ke segmen, plus parameter t (0..1) titik terdekat. */
export function pointSegment(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const q = [a[0] + t * dx, a[1] + t * dy];
  return { d: dist(p, q), t, q };
}
