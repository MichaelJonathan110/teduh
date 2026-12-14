// Analisis cakrawala dari satu titik ("Lensa Langit").
//
// Dari titik pengamat, 180 sinar (tiap 2°) ditembakkan ke segala arah. Untuk
// setiap sinar dicari sudut elevasi tertinggi yang tertutup bangunan/pohon
// (β = atan(h / jarak)). Hasilnya:
//   • profil cakrawala (skyline) → diagram fisheye
//   • Sky View Factor (SVF) = 1 − (1/N) Σ sin²β    (Oke, 1981)
//   • isovist: jarak pandang terdekat ke dinding bangunan per arah
//   • garis waktu terik: matahari terlihat jika α_matahari > β(azimut matahari)

import { sunPosition, localDate, sunTimes } from './solar.js';

export const AZ_STEP = 2;
export const N_AZ = 360 / AZ_STEP;
const DEG = 180 / Math.PI;

const DIRS = Array.from({ length: N_AZ }, (_, i) => {
  const a = (i * AZ_STEP * Math.PI) / 180;
  return [Math.sin(a), Math.cos(a)]; // x = timur, y = utara; 0° = utara
});

/**
 * @param scene {buildings:{xy,h}[], trees:{xy,r,h}[]} dalam meter (proyeksi lokal)
 * @param p     [x, y] titik pengamat (meter)
 * @param opts.eye tinggi mata (m)
 */
export function horizonAt(scene, p, { radius = 300, eye = 1.6 } = {}) {
  const elevB = new Float32Array(N_AZ); // bangunan saja
  const elevT = new Float32Array(N_AZ); // pohon saja
  const reach = new Float32Array(N_AZ).fill(radius); // isovist
  const [px, py] = p;
  const r2 = (radius + 60) ** 2;

  for (const b of scene.buildings) {
    const ring = b.xy;
    // tolak cepat: titik pertama terlalu jauh
    const dx0 = ring[0][0] - px, dy0 = ring[0][1] - py;
    if (dx0 * dx0 + dy0 * dy0 > r2) continue;
    const h = b.h - eye;
    if (h <= 0) continue;
    for (let k = 0, j = ring.length - 1; k < ring.length; j = k++) {
      const ax = ring[j][0] - px, ay = ring[j][1] - py;
      const ex = ring[k][0] - ring[j][0], ey = ring[k][1] - ring[j][1];
      for (let i = 0; i < N_AZ; i++) {
        const [dx, dy] = DIRS[i];
        const den = dx * ey - dy * ex;
        if (Math.abs(den) < 1e-9) continue;
        const t = (ax * ey - ay * ex) / den;
        if (t < 0.3 || t > radius) continue;
        const u = (ax * dy - ay * dx) / den;
        if (u < 0 || u > 1) continue;
        const e = Math.atan2(h, t) * DEG;
        if (e > elevB[i]) elevB[i] = e;
        if (t < reach[i]) reach[i] = t;
      }
    }
  }

  for (const tr of scene.trees) {
    const cx = tr.xy[0] - px, cy = tr.xy[1] - py;
    const d2 = cx * cx + cy * cy;
    if (d2 > r2) continue;
    const h = tr.h - eye;
    if (h <= 0) continue;
    for (let i = 0; i < N_AZ; i++) {
      const [dx, dy] = DIRS[i];
      const proj = cx * dx + cy * dy;
      if (proj <= 0) continue;
      const perp2 = d2 - proj * proj;
      if (perp2 > tr.r * tr.r) continue;
      const t = Math.max(0.5, proj - Math.sqrt(tr.r * tr.r - perp2));
      const e = Math.atan2(h, t) * DEG;
      if (e > elevT[i]) elevT[i] = e;
    }
  }

  const elev = elevB.map((v, i) => Math.max(v, elevT[i]));
  return { elev, elevB, elevT, reach, svf: skyViewFactor(elev) };
}

export function skyViewFactor(elev) {
  let s = 0;
  for (const e of elev) s += Math.sin((e * Math.PI) / 180) ** 2;
  return 1 - s / elev.length;
}

/** Elevasi cakrawala pada azimut sembarang (interpolasi linier). */
export function elevationAt(elev, az) {
  const f = (((az % 360) + 360) % 360) / AZ_STEP;
  const i = Math.floor(f) % N_AZ, j = (i + 1) % N_AZ;
  return elev[i] + (elev[j] - elev[i]) * (f - Math.floor(f));
}

/** Garis waktu: tiap `step` menit dari terbit s.d. terbenam, apakah matahari terhalang? */
export function sunTimeline(horizon, ymd, lat, lng, tz, step = 5) {
  const { sunrise, sunset } = sunTimes(ymd, lat, lng, tz);
  const rows = [];
  for (let m = Math.ceil(sunrise / step) * step; m <= sunset; m += step) {
    const s = sunPosition(localDate(ymd, m, tz), lat, lng);
    const block = elevationAt(horizon.elev, s.azimuth);
    rows.push({ m, alt: s.altitude, az: s.azimuth, shaded: s.altitude <= block || s.altitude <= 2, byTree: s.altitude <= elevationAt(horizon.elevT, s.azimuth) && s.altitude > elevationAt(horizon.elevB, s.azimuth) });
  }
  const sunMin = rows.filter((r) => !r.shaded).length * step;
  return { sunrise, sunset, step, rows, sunMinutes: sunMin, shadeMinutes: rows.length * step - sunMin };
}

/** Rentang-rentang waktu terik ([mulai, selesai] menit) dari garis waktu. */
export function sunWindows(timeline) {
  const out = [];
  let start = null;
  for (const r of timeline.rows) {
    if (!r.shaded && start === null) start = r.m;
    if (r.shaded && start !== null) { out.push([start, r.m]); start = null; }
  }
  if (start !== null) out.push([start, timeline.rows.at(-1).m]);
  return out;
}
