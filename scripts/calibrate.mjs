// Validasi silang estimasi tinggi bangunan (leave-one-out).
//
// Untuk setiap bangunan yang PUNYA tag tinggi/lantai: anggap tag-nya tidak
// ada, lalu tebak tingginya dengan (a) tipologi saja dan (b) imputasi spasial
// dari tetangga bertag lain. Bandingkan dengan nilai sebenarnya.
// Hasil ditulis ke data/calibration.json dan ditampilkan di halaman Metode.
//
//   node scripts/calibrate.mjs

import { readFile, readdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { taggedHeight, typologyHeight, imputedHeight, buildTaggedGrid } from '../shared/heights.js';
import { createProjection, ringArea } from '../shared/geo.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(await readFile(path.join(ROOT, 'data/areas.config.json'), 'utf8'));

function metrics(errs, truths) {
  if (!errs.length) return null;
  const abs = errs.map(Math.abs);
  const rel = abs.map((a, i) => a / truths[i]).sort((a, b) => a - b);
  return {
    mae: +(abs.reduce((s, v) => s + v, 0) / abs.length).toFixed(1),
    bias: +(errs.reduce((s, v) => s + v, 0) / errs.length).toFixed(1),
    medianRelErrPct: Math.round(100 * rel[rel.length >> 1]),
    within30Pct: Math.round((100 * rel.filter((r) => r <= 0.3).length) / rel.length),
  };
}

const results = {};
for (const f of (await readdir(path.join(ROOT, 'data/raw'))).filter((f) => f.endsWith('.json'))) {
  const id = f.replace('.json', '');
  const area = config.find((a) => a.id === id);
  if (!area) continue;
  const [w, s, e, n] = area.bbox;
  const proj = createProjection((w + e) / 2, (s + n) / 2);
  const raw = JSON.parse(await readFile(path.join(ROOT, 'data/raw', f), 'utf8'));

  const items = [];
  for (const el of raw.elements) {
    const t = el.tags || {};
    if (el.type !== 'way' || !t.building || !el.geometry) continue;
    const tag = taggedHeight(t);
    if (!tag) continue;
    const xy = el.geometry.map((g) => proj.fwd([g.lon, g.lat]));
    const area = ringArea(xy);
    if (area < 4) continue;
    const c = [xy.reduce((a, p) => a + p[0], 0) / xy.length, xy.reduce((a, p) => a + p[1], 0) / xy.length];
    items.push({ c, area, h: tag.h, s: tag.s, tags: t });
  }
  const grid = buildTaggedGrid(items);

  const eTypo = [], eBest = [], truths = [];
  let imputed = 0;
  for (const it of items) {
    const { height, 'building:levels': _l, ...rest } = it.tags;
    const typo = typologyHeight(rest, it.area);
    const nb = imputedHeight(it, grid, new Set([it]));
    if (nb) imputed++;
    truths.push(it.h);
    eTypo.push(typo - it.h);
    eBest.push((nb ?? typo) - it.h);
  }
  results[id] = {
    n: items.length,
    imputedShare: items.length ? Math.round((100 * imputed) / items.length) : 0,
    typology: metrics(eTypo, truths),
    spatial: metrics(eBest, truths),
  };
  const r = results[id];
  console.log(`${id.padEnd(22)} n=${String(r.n).padStart(5)}  tipologi MAE ${r.typology?.mae} m (bias ${r.typology?.bias})  →  spasial MAE ${r.spatial?.mae} m (bias ${r.spatial?.bias}), ±30%: ${r.typology?.within30Pct}% → ${r.spatial?.within30Pct}%`);
}

await writeFile(path.join(ROOT, 'data/calibration.json'), JSON.stringify({ generatedAt: new Date().toISOString(), method: 'leave-one-out', results }, null, 2));
