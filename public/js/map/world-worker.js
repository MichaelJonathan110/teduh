// Pembangun kota 3D di luar kawasan analisis, berjalan di Web Worker supaya
// peta tidak tersendat. Sumbernya ubin vektor peta dasar (OpenStreetMap lewat
// OpenFreeMap), jadi gedung muncul di mana pun kamera berada di Indonesia.
//
// Tinggi, jenis, dan warna memakai modul yang sama dengan pipeline server.

import { decodeTile } from './mvt.js';
import { buildCityMesh } from './city-mesh.js';
import { lookTags } from '/shared/buildings.js';
import { estimateHeight, imputeHeights } from '/shared/heights.js';
import { ringArea, pointInRing } from '/shared/geo.js';

const Z = 14, N = 2 ** Z, SPLIT = 4;
const EARTH = 40075016.686;
const HEIGHT_UNKNOWN = 5; // nilai bawaan OpenMapTiles bila OSM tidak mencatat tinggi
const tiles = new Map();
let source = null;

const lngOf = (x) => (x / N) * 360 - 180;
const latOf = (y) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / N))) * 180) / Math.PI;

const SHOPS = ['shop', 'grocery', 'clothing_store', 'restaurant', 'fast_food', 'cafe', 'bakery', 'pharmacy'];
/** Titik tempat (POI) → tag bangunan yang memuatnya. Angka = prioritas. */
function poiTags({ class: c, subclass: s }) {
  if (c === 'place_of_worship') return [9, { building: { muslim: 'mosque', christian: 'church' }[s] || 'temple', religion: s }];
  if (c === 'hospital' || s === 'clinic') return [8, { building: 'hospital' }];
  if (['school', 'college', 'university'].includes(c)) return [7, { building: 'school', amenity: 'school' }];
  if (['town_hall', 'police', 'library', 'museum'].includes(c)) return [6, { building: 'public', amenity: 'townhall' }];
  if (c === 'lodging') return [5, { tourism: 'hotel' }];
  if (s === 'mall' || s === 'marketplace') return [5, { shop: 'mall' }];
  if (c === 'office' || c === 'bank') return [4, { office: 'yes' }];
  if (SHOPS.includes(c)) return [3, { shop: 'yes' }];
  return null;
}
const LANDUSE = { school: 'school', kindergarten: 'school', college: 'school', university: 'university', hospital: 'hospital', industrial: 'industrial', commercial: 'commercial', retail: 'retail' };

const box = (r) => r.reduce((b, p) => [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])], [Infinity, Infinity, -Infinity, -Infinity]);
const inside = (b, x, y) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3];
/** Cincin luar pada MVT berluas positif (sumbu y ke bawah). */
const outer = (r) => r.reduce((s, p, i) => { const q = r[(i + 1) % r.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) > 0;

async function loadTile(x, y) {
  source ??= fetch('https://tiles.openfreemap.org/planet').then((r) => r.json()).then((j) => j.tiles[0]);
  let url;
  try { url = await source; } catch (e) { source = null; throw e; }
  const res = await fetch(url.replace('{z}', Z).replace('{x}', x).replace('{y}', y));
  if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
  const raw = res.status === 200 ? await res.arrayBuffer() : new ArrayBuffer(0);
  const t = decodeTile(raw, ['building', 'poi', 'landuse', 'landcover']);
  const extent = t.building?.extent || 4096;
  const unit = (EARTH * Math.cos((latOf(y + 0.5) * Math.PI) / 180)) / N / extent; // meter per satuan ubin

  const zones = (t.landuse?.features || []).filter((f) => LANDUSE[f.props.class])
    .flatMap((f) => f.geom.map((r) => ({ r, b: box(r), k: LANDUSE[f.props.class] })));
  const G = 128, grid = new Map();
  for (const f of t.poi?.features || []) {
    const p = f.geom[0]?.[0], tags = poiTags(f.props);
    if (!p || !tags) continue;
    const k = `${Math.floor(p[0] / G)}:${Math.floor(p[1] / G)}`;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push({ p, t: tags, n: f.props.name });
  }

  const items = [];
  for (const f of t.building?.features || []) {
    if (f.type !== 3 || f.props.hide_3d) continue;
    for (const r of f.geom) {
      if (r.length < 3 || !outer(r)) continue;
      const b = box(r), cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
      if (cx < 0 || cy < 0 || cx >= extent || cy >= extent) continue; // milik ubin tetangga
      const area = ringArea(r) * unit * unit;
      if (area < 6) continue;
      const tags = { building: 'yes' };
      let best = 0;
      for (let i = Math.floor(b[0] / G); i <= Math.floor(b[2] / G); i++) for (let j = Math.floor(b[1] / G); j <= Math.floor(b[3] / G); j++) {
        for (const o of grid.get(`${i}:${j}`) || []) {
          if (o.t[0] <= best || !inside(b, o.p[0], o.p[1]) || !pointInRing(o.p[0], o.p[1], r)) continue;
          best = o.t[0];
          Object.assign(tags, o.t[1], { name: o.n });
        }
      }
      if (best < 6) {
        const z = zones.find((q) => inside(q.b, cx, cy) && pointInRing(cx, cy, q.r));
        const civic = z && ['school', 'university', 'hospital'].includes(z.k);
        if (z && (civic || (best === 0 && area > 300))) tags.building = z.k;
      }
      if (f.props.render_height && f.props.render_height !== HEIGHT_UNKNOWN) tags.height = String(f.props.render_height);
      if (f.props.colour) tags['building:colour'] = f.props.colour;
      items.push({ r, b, c: [cx * unit, cy * unit], area, tags, ...estimateHeight(tags, area) });
    }
  }
  imputeHeights(items);
  for (const it of items) { Object.assign(it, lookTags(it.tags, it)); it.n = it.tags.name; }

  const green = (t.landcover?.features || [])
    .filter((f) => f.geom.length && (f.props.class === 'wood' || /park|garden|recreation/.test(f.props.subclass || '')))
    .map((f) => ({ rings: f.geom, b: box(f.geom.flat()), wood: f.props.class === 'wood' }));
  return { items, green, extent, unit };
}

function getTile(x, y) {
  const k = `${x}/${y}`;
  let p = tiles.get(k);
  if (p) { tiles.delete(k); tiles.set(k, p); return p; }
  p = loadTile(x, y);
  p.catch(() => tiles.delete(k));
  tiles.set(k, p);
  if (tiles.size > 10) tiles.delete(tiles.keys().next().value);
  return p;
}

const rnd = (a, b) => Math.abs(Math.sin(a * 127.1 + b * 311.7) * 43758.5453) % 1;
const MAX_TREES = 300;

async function buildChunk({ x, y, i, j, lite }, exclude) {
  const { items, green, extent, unit } = await getTile(x, y);
  const S = extent / SPLIT, x0 = i * S, y0 = j * S, cx = x0 + S / 2, cy = y0 + S / 2;
  const fwd = ([a, b]) => [(a - cx) * unit, (cy - b) * unit];
  const ll = (a, b) => [lngOf(x + a / extent), latOf(y + b / extent)];
  // bangunan yang menyentuh kawasan analisis sudah digambar dari data lengkapnya
  let ex = null;
  if (exclude) {
    const tx = (lng) => (((lng + 180) / 360) * N - x) * extent;
    const ty = (lat) => (((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * N - y) * extent;
    ex = [tx(exclude[0]), ty(exclude[3]), tx(exclude[2]), ty(exclude[1])];
  }
  const own = items.filter(({ b }) => {
    const mx = (b[0] + b[2]) / 2, my = (b[1] + b[3]) / 2;
    if (mx < x0 || my < y0 || mx >= x0 + S || my >= y0 + S) return false;
    return !(ex && b[2] >= ex[0] && b[0] <= ex[2] && b[3] >= ex[1] && b[1] <= ex[3]);
  });
  const { mesh } = buildCityMesh(own.map((it) => ({ xy: it.r.map(fwd), h: it.h })), own, { lite });

  const trees = [];
  for (const g of green) {
    const bx0 = Math.max(g.b[0], x0), by0 = Math.max(g.b[1], y0), bx1 = Math.min(g.b[2], x0 + S), by1 = Math.min(g.b[3], y0 + S);
    if (bx0 >= bx1 || by0 >= by1) continue;
    const gap = Math.max(g.wood ? 11 : 17, Math.sqrt(((bx1 - bx0) * (by1 - by0) * unit * unit) / MAX_TREES)) / unit;
    const big = Math.min(1.7, (gap * unit) / 14 + 0.3);
    for (let a = bx0; a < bx1; a += gap) for (let b = by0; b < by1 && trees.length < MAX_TREES * 6; b += gap) {
      const r1 = rnd(a, b), r2 = rnd(b, a), px = a + r1 * gap * 0.8, py = b + r2 * gap * 0.8;
      if (ex && px >= ex[0] && px <= ex[2] && py >= ex[1] && py <= ex[3]) continue;
      if (!g.rings.reduce((s, r) => s !== pointInRing(px, py, r), false)) continue;
      trees.push(...fwd([px, py]), (3.4 + r1 * 2.4) * big, (8 + r2 * 6) * Math.min(1.35, big), r1, 0);
    }
  }
  return {
    origin: ll(cx, cy), probe: ll(cx + 1000 / unit, cy - 1000 / unit), radius: S * unit * 0.75,
    top: own.reduce((m, it) => Math.max(m, it.h), 16), buildings: own.length,
    vertices: mesh.vertices.slice(), indices: mesh.indices.slice(), trees: new Float32Array(trees),
  };
}

let queue = [], exclude = null, running = false;
async function run() {
  if (running) return;
  running = true;
  while (queue.length) {
    const job = queue.shift(), ex = exclude;
    try {
      const out = await buildChunk(job, ex);
      postMessage({ job, ex, ...out }, [out.vertices.buffer, out.indices.buffer, out.trees.buffer]);
    } catch (err) {
      postMessage({ job, ex, error: String(err?.message || err) });
    }
    await new Promise((r) => setTimeout(r)); // beri giliran pesan baru mengganti antrean
  }
  running = false;
}
onmessage = ({ data }) => { queue = data.jobs; exclude = data.exclude; run(); };
