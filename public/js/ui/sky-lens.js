// Lensa Langit: diagram fisheye (proyeksi ekuidistan) langit di satu titik.
// Pusat = zenit, tepi = cakrawala. Siluet gedung (tinta) & pohon (hijau)
// menutup langit; lintasan matahari hari itu digambar di atasnya — bagian
// emas = matahari langsung mengenai titik ini, abu-abu = terhalang.

import { sunPosition } from '/shared/solar.js';
import { fmtClock, fmtPct } from '../lib/format.js';

const R = 120, C = 140;
const DEG = Math.PI / 180;
const pt = (az, elev) => {
  const r = R * (1 - Math.max(0, Math.min(90, elev)) / 90);
  return [C + r * Math.sin(az * DEG), C - r * Math.cos(az * DEG)];
};
const f = (n) => n.toFixed(1);

function silhouette(elev, step) {
  const pts = Array.from(elev, (e, i) => pt(i * step, e));
  return 'M' + pts.map(([x, y]) => `${f(x)},${f(y)}`).join('L') + 'Z';
}
const outer = `M${C - R},${C}a${R},${R} 0 1,0 ${2 * R},0a${R},${R} 0 1,0 ${-2 * R},0Z`;

function fmtDur(min) {
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  return h ? `${h} j ${m} mnt` : `${m} mnt`;
}

export function windowsOf(timeline, step) {
  const out = [];
  let s = null;
  for (const [m, shaded] of timeline) {
    if (!shaded && s === null) s = m;
    if (shaded && s !== null) { out.push([s, m]); s = null; }
  }
  if (s !== null) out.push([s, timeline.at(-1)[0] + step]);
  return out;
}

/**
 * @param data respon /skyview
 * @param ctx { lat, lng, tz, ymd, nowMinutes }
 */
export function renderSkyLens(el, data, { lat, lng, tz, ymd, nowMinutes }) {
  const step = data.azStep;
  const base = Date.parse(`${ymd}T00:00:00Z`) - tz * 3_600_000;
  const sunAt = (m) => sunPosition(new Date(base + m * 60_000), lat, lng);

  // lintasan matahari tersegmentasi
  const segs = [];
  let cur = null;
  for (const [m, shaded] of data.timeline) {
    const s = sunAt(m);
    if (s.altitude < 0) continue;
    const p = pt(s.azimuth, s.altitude);
    if (!cur || cur.shaded !== shaded) {
      if (cur) cur.pts.push(p);
      cur = { shaded, pts: cur ? [cur.pts.at(-1), p] : [p] };
      segs.push(cur);
    } else cur.pts.push(p);
  }
  const now = sunAt(nowMinutes);
  const nowP = now.altitude > 0 ? pt(now.azimuth, now.altitude) : null;
  const nowShaded = data.timeline.reduce((best, r) => (Math.abs(r[0] - nowMinutes) < Math.abs(best[0] - nowMinutes) ? r : best), data.timeline[0])?.[1];
  const hourMarks = [];
  for (let h = 6; h <= 18; h += 2) {
    const s = sunAt(h * 60);
    if (s.altitude > 1) hourMarks.push({ h, p: pt(s.azimuth, s.altitude) });
  }
  const wins = windowsOf(data.timeline, data.timeline[1]?.[0] - data.timeline[0]?.[0] || 10);
  const svf = data.svf * 100;
  const verdict = svf > 75 ? 'Langit terbuka lebar, hampir tanpa naungan.' : svf > 50 ? 'Setengah terbuka, teduh hanya di jam tertentu.' : svf > 30 ? 'Seperti ngarai: gedung & pohon menaungi sebagian besar hari.' : 'Sangat tertutup, salah satu titik paling teduh di area ini.';

  el.innerHTML = `
    <div class="lens">
      <svg class="lens__svg" viewBox="0 0 280 280" role="img" aria-label="Diagram fisheye langit">
        <defs>
          <radialGradient id="lens-sky" cx="50%" cy="50%" r="50%">
            <stop offset="0" stop-color="#d5edf8"/><stop offset="1" stop-color="#8ac6e6"/>
          </radialGradient>
          <clipPath id="lens-clip"><circle cx="${C}" cy="${C}" r="${R}"/></clipPath>
        </defs>
        <circle cx="${C}" cy="${C}" r="${R}" fill="url(#lens-sky)"/>
        <g class="lens__rings">${[30, 60].map((e) => `<circle cx="${C}" cy="${C}" r="${R * (1 - e / 90)}"/>`).join('')}
          <line x1="${C - R}" y1="${C}" x2="${C + R}" y2="${C}"/><line x1="${C}" y1="${C - R}" x2="${C}" y2="${C + R}"/></g>
        <g clip-path="url(#lens-clip)">
          <path class="lens__trees" fill-rule="evenodd" d="${outer} ${silhouette(data.horizon, step)}"/>
          <path class="lens__bldg" fill-rule="evenodd" d="${outer} ${silhouette(data.horizonBuildings, step)}"/>
        </g>
        <circle cx="${C}" cy="${C}" r="${R}" class="lens__rim"/>
        ${segs.map((s) => `<polyline class="lens__path ${s.shaded ? 'is-blocked' : 'is-sun'}" points="${s.pts.map(([x, y]) => `${f(x)},${f(y)}`).join(' ')}"/>`).join('')}
        ${hourMarks.map(({ h, p }) => `<g class="lens__hour"><circle cx="${f(p[0])}" cy="${f(p[1])}" r="2"/><text x="${f(p[0])}" y="${f(p[1] - 6)}">${String(h).padStart(2, '0')}</text></g>`).join('')}
        ${nowP ? `<g class="lens__now ${nowShaded ? 'is-blocked' : ''}"><circle cx="${f(nowP[0])}" cy="${f(nowP[1])}" r="11" class="halo"/><circle cx="${f(nowP[0])}" cy="${f(nowP[1])}" r="5.5"/></g>` : ''}
        <g class="lens__compass"><text x="${C}" y="${C - R - 7}">U</text><text x="${C + R + 9}" y="${C + 3}">T</text><text x="${C}" y="${C + R + 14}">S</text><text x="${C - R - 9}" y="${C + 3}">B</text></g>
      </svg>
      <div class="lens__stats">
        <div><b>${fmtPct(svf)}</b><small>langit terlihat (sky view factor)</small></div>
        <div><b>${fmtDur(data.sunMinutes)}</b><small>matahari langsung, dari ${fmtDur(data.sunMinutes + data.shadeMinutes)} siang</small></div>
      </div>
      <p class="lens__verdict">${verdict}</p>
      ${wins.length ? `<div class="lens__wins"><span>Jam terik di titik ini</span><div class="lens__bar">${barHtml(data.timeline)}</div><p>${wins.map(([a, b]) => `<span>${fmtClock(a)}–${fmtClock(b)}</span>`).join('')}</p></div>` : '<p class="lens__wins">Titik ini terlindung sepanjang hari.</p>'}
      <p class="lens__legend"><i class="k-bldg"></i>Gedung <i class="k-tree"></i>Pohon <i class="k-sun"></i>Matahari terlihat <i class="k-blk"></i>Terhalang</p>
    </div>`;
}

function barHtml(tl) {
  const a = tl[0][0], b = tl.at(-1)[0];
  return tl.map(([m, s], i) => {
    const next = tl[i + 1]?.[0] ?? m + 10;
    return `<i style="left:${(100 * (m - a)) / (b - a + 10)}%;width:${(100 * (next - m)) / (b - a + 10)}%" class="${s ? '' : 'is-sun'}"></i>`;
  }).join('');
}
