// Pipeline pengolahan data OSM mentah (respon Overpass) → dataset area Teduh:
//   - bangunan + estimasi tinggi (sumber datanya dicatat)
//   - pohon & kanopi
//   - graf jaringan pejalan kaki (simpul = persimpangan, sisi ≤ 50 m)
//   - titik fasilitas (air minum, halte, bangku)
// Dipakai oleh CLI (scripts/build-area.mjs) dan oleh server saat menjelajah
// lokasi baru secara on-demand.

import { createProjection, dist, ringArea } from '../../shared/geo.js';
import { lookTags } from '../../shared/buildings.js';
import { estimateHeight, imputeHeights, parseMeters } from '../../shared/heights.js';

/** Naikkan bila bentuk data berubah; sel jelajah versi lama diperbarui sendiri. */
export const DATA_VERSION = 2;

const MAX_EDGE_M = 50;
const round6 = (v) => Math.round(v * 1e6) / 1e6;
const ll = (g) => [round6(g.lon), round6(g.lat)];

const WALKABLE = {
  // jenis: [kode, offset trotoar (m dari as jalan)]
  trunk: ['P', 11], trunk_link: ['P', 6], primary: ['P', 10], primary_link: ['P', 6],
  secondary: ['S', 8], secondary_link: ['S', 6], tertiary: ['T', 6], tertiary_link: ['T', 5],
  unclassified: ['R', 4], residential: ['R', 4], living_street: ['L', 3], service: ['V', 3],
  pedestrian: ['F', 0], footway: ['F', 0], path: ['F', 0], steps: ['F', 0], cycleway: ['F', 0],
  corridor: ['F', 0], track: ['R', 2],
};

function isWalkable(t) {
  if (!WALKABLE[t.highway]) return false;
  if (t.foot === 'no' || t.access === 'no' || t.access === 'private') return t.foot === 'yes';
  if (t.area === 'yes') return false;
  return true;
}

const isCovered = (t) =>
  t.highway === 'corridor' || t.covered === 'yes' || t.covered === 'arcade' || t.indoor === 'yes' ||
  t.tunnel === 'yes' || t.tunnel === 'building_passage';

function buildGraph(ways, proj) {
  const use = new Map();
  for (const w of ways) w.nodes.forEach((id, i) => {
    const end = i === 0 || i === w.nodes.length - 1;
    use.set(id, (use.get(id) || 0) + (end ? 2 : 1));
  });

  const vIndex = new Map();
  const vertices = [];
  const vertex = (id, g) => {
    if (!vIndex.has(id)) { vIndex.set(id, vertices.length); vertices.push(ll(g)); }
    return vIndex.get(id);
  };

  const edges = [];
  for (const w of ways) {
    if (!w.nodes || w.nodes.length !== w.geometry.length) continue;
    const [k, off] = WALKABLE[w.tags.highway];
    const covered = isCovered(w.tags) ? 1 : 0;
    const name = w.tags.name || '';
    let start = 0;
    let acc = 0;
    for (let i = 1; i < w.nodes.length; i++) {
      if (!w.geometry[i] || !w.geometry[i - 1]) continue;
      acc += dist(proj.fwd(ll(w.geometry[i - 1])), proj.fwd(ll(w.geometry[i])));
      const last = i === w.nodes.length - 1;
      if (last || use.get(w.nodes[i]) > 1 || acc >= MAX_EDGE_M) {
        edges.push({
          a: vertex(w.nodes[start], w.geometry[start]),
          b: vertex(w.nodes[i], w.geometry[i]),
          len: Math.round(acc * 10) / 10,
          k, w: off, c: covered, n: name, g: w.geometry.slice(start, i + 1).map(ll),
        });
        start = i;
        acc = 0;
      }
    }
  }

  // Komponen terhubung terbesar agar rute selalu bisa ditemukan.
  const adj = vertices.map(() => []);
  edges.forEach((e, i) => { adj[e.a].push(i); adj[e.b].push(i); });
  const comp = new Int32Array(vertices.length).fill(-1);
  let best = -1, bestSize = 0;
  for (let s = 0, c = 0; s < vertices.length; s++) {
    if (comp[s] !== -1) continue;
    let size = 0;
    const stack = [s];
    comp[s] = c;
    while (stack.length) {
      const v = stack.pop(); size++;
      for (const ei of adj[v]) {
        const o = edges[ei].a === v ? edges[ei].b : edges[ei].a;
        if (comp[o] === -1) { comp[o] = c; stack.push(o); }
      }
    }
    if (size > bestSize) { bestSize = size; best = c; }
    c++;
  }
  const keep = edges.filter((e) => comp[e.a] === best && e.len > 0.3);
  const remap = new Map();
  const nodes = [];
  const idx = (v) => { if (!remap.has(v)) { remap.set(v, nodes.length); nodes.push(vertices[v]); } return remap.get(v); };
  for (const e of keep) { e.a = idx(e.a); e.b = idx(e.b); }
  return { nodes, edges: keep };
}

/**
 * @param raw  respon Overpass ({ elements, fetchedAt })
 * @param area { id, name, city, bbox:[w,s,e,n], tzOffset, tzLabel, ... }
 */
export function buildAreaData(raw, area) {
  const [w, s, e, n] = area.bbox;
  const proj = createProjection((w + e) / 2, (s + n) / 2);

  const buildings = [], trees = [], canopies = [], pois = [], highways = [];
  const addBuilding = (geom, tags) => {
    let ring = geom.filter(Boolean).map(ll);
    if (ring.length > 1 && ring[0][0] === ring.at(-1)[0] && ring[0][1] === ring.at(-1)[1]) ring = ring.slice(0, -1);
    if (ring.length < 3) return;
    const xy = ring.map(proj.fwd);
    const areaM2 = ringArea(xy);
    if (areaM2 < 4) return;
    const { h, s: src } = estimateHeight(tags, areaM2);
    const c = [xy.reduce((a, p) => a + p[0], 0) / xy.length, xy.reduce((a, p) => a + p[1], 0) / xy.length];
    buildings.push({ h, s: src, r: ring, n: tags.name || undefined, c, area: areaM2, tags });
  };

  for (const el of raw.elements) {
    const t = el.tags || {};
    if (el.type === 'way' && t.building && t.building !== 'no' && el.geometry) addBuilding(el.geometry, t);
    else if (el.type === 'relation' && t.building) {
      for (const m of el.members || []) if (m.role === 'outer' && m.geometry) addBuilding(m.geometry, t);
    } else if (el.type === 'way' && t.highway && el.geometry && isWalkable(t)) highways.push(el);
    else if (el.type === 'node' && t.natural === 'tree') {
      trees.push([round6(el.lon), round6(el.lat), parseMeters(t.diameter_crown) / 2 || 4, parseMeters(t.height) || 9]);
    } else if (el.type === 'way' && t.natural === 'tree_row' && el.geometry) {
      const pts = el.geometry.filter(Boolean).map(ll);
      for (let i = 1; i < pts.length; i++) {
        const a = proj.fwd(pts[i - 1]), b = proj.fwd(pts[i]);
        const L = dist(a, b);
        for (let d = 0; d < L; d += 8) {
          const p = proj.inv([a[0] + ((b[0] - a[0]) * d) / L, a[1] + ((b[1] - a[1]) * d) / L]);
          trees.push([round6(p[0]), round6(p[1]), 3.5, 8]);
        }
      }
    } else if (el.type === 'way' && (t.natural === 'wood' || t.landuse === 'forest') && el.geometry) {
      canopies.push(el.geometry.filter(Boolean).map(ll));
    } else if (el.type === 'node') {
      const kind =
        t.amenity === 'drinking_water' ? 'air' :
        t.amenity === 'shelter' || (t.highway === 'bus_stop' && t.shelter === 'yes') ? 'naungan' :
        t.amenity === 'bench' ? 'duduk' :
        t.highway === 'bus_stop' ? 'halte' : null;
      if (kind) pois.push({ k: kind, p: [round6(el.lon), round6(el.lat)], n: t.name || '' });
    }
  }

  imputeHeights(buildings);
  const hsrc = { t: 0, l: 0, n: 0, e: 0 };
  for (const b of buildings) {
    hsrc[b.s]++;
    b.h = Math.round(b.h * 10) / 10;
    Object.assign(b, lookTags(b.tags, b)); // jenis, warna, & atap untuk model 3D
    delete b.c; delete b.area; delete b.tags;
  }

  const graph = buildGraph(highways, proj);
  const km = graph.edges.reduce((sum, ed) => sum + ed.len, 0) / 1000;

  return {
    id: area.id,
    meta: {
      ...area,
      version: DATA_VERSION,
      center: proj.origin,
      source: 'OpenStreetMap contributors (ODbL)',
      fetchedAt: raw.fetchedAt,
      builtAt: new Date().toISOString(),
      stats: {
        buildings: buildings.length,
        heightFromTag: hsrc.t,
        heightFromLevels: hsrc.l,
        heightImputed: hsrc.n,
        heightEstimated: hsrc.e,
        trees: trees.length,
        canopyAreas: canopies.length,
        streetKm: Math.round(km * 10) / 10,
        edges: graph.edges.length,
        nodes: graph.nodes.length,
        coveredEdges: graph.edges.filter((ed) => ed.c).length,
      },
    },
    buildings, trees, canopies, pois, graph,
  };
}
