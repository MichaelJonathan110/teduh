import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRegistry } from '../server/index.js';
import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';

process.env.NODE_ENV = 'test';
let server, base, db, tmp;

// Overpass palsu: grid jalan 6×6 + blok bangunan di dalam bbox yang diminta.
function fakeOverpass([w, s, e, n]) {
  const elements = [];
  const N = 6, id = (i, j) => 1000 + i * N + j;
  const pt = (i, j) => ({ lon: w + ((e - w) * (i + 1)) / (N + 1), lat: s + ((n - s) * (j + 1)) / (N + 1) });
  for (let i = 0; i < N; i++) {
    elements.push({ type: 'way', tags: { highway: 'residential' }, nodes: [...Array(N).keys()].map((j) => id(i, j)), geometry: [...Array(N).keys()].map((j) => pt(i, j)) });
    elements.push({ type: 'way', tags: { highway: 'footway' }, nodes: [...Array(N).keys()].map((j) => id(j, i)), geometry: [...Array(N).keys()].map((j) => pt(j, i)) });
  }
  for (let i = 0; i < N - 1; i++) for (let j = 0; j < N - 1; j++) {
    const a = pt(i, j), b = pt(i + 1, j + 1);
    const cx = (a.lon + b.lon) / 2, cy = (a.lat + b.lat) / 2, d = 0.00075;
    elements.push({ type: 'way', tags: { building: 'yes', 'building:levels': '10' }, geometry: [[cx - d, cy - d], [cx + d, cy - d], [cx + d, cy + d], [cx - d, cy + d], [cx - d, cy - d]].map(([lon, lat]) => ({ lon, lat })) });
  }
  return { elements, fetchedAt: new Date().toISOString() };
}

before(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'teduh-test-'));
  const geocoder = { reverse: async () => ({ name: 'Kampung Uji', city: 'Makassar', province: 'Sulawesi Selatan' }), search: async (q) => [{ name: q, label: q, lng: 119.42, lat: -5.14 }] };
  const registry = await createRegistry({ cacheDir: tmp, geocoder, fetchOsm: async (bbox) => fakeOverpass(bbox), logger: {} });
  db = openDb(':memory:');
  server = http.createServer(createApp({ registry, db, geocoder, logger: {} }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server.close();
  db.close();
  await rm(tmp, { recursive: true, force: true });
});

const get = async (p) => {
  const r = await fetch(base + p);
  return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() };
};

test('health & daftar area', async () => {
  assert.equal((await get('/api/health')).body.ok, true);
  const { body } = await get('/api/areas');
  assert.ok(body.areas.some((a) => a.id === 'jakarta-sudirman'));
  assert.ok(body.reportKinds.pohon);
});

test('payload area dikompres & mendukung ETag', async () => {
  const r = await fetch(base + '/api/areas/jakarta-sudirman', { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(r.status, 200);
  const etag = r.headers.get('etag');
  const data = await r.json();
  assert.ok(data.buildings.length > 1000 && data.edges.length > 1000);
  const again = await fetch(base + '/api/areas/jakarta-sudirman', { headers: { 'if-none-match': etag } });
  assert.equal(again.status, 304);
});

test('paparan: siang ada ruas terik, malam semua teduh', async () => {
  const noon = await get('/api/areas/jakarta-sudirman/exposure?t=2026-12-11T12:00:00%2B07:00');
  assert.equal(noon.status, 200);
  assert.ok(noon.body.networkShadePct < 80, `siang ${noon.body.networkShadePct}`);
  assert.ok(noon.body.shade.some((s) => s < 50));
  const night = await get('/api/areas/jakarta-sudirman/exposure?t=2026-12-11T21:00:00%2B07:00');
  assert.equal(night.body.networkShadePct, 100);
});

test('rute: versi teduh tidak lebih terik dari versi tercepat', async () => {
  const q = 'from=106.8228,-6.2010&to=106.8205,-6.2105&t=2026-12-11T15:30:00%2B07:00&alpha=4';
  const { status, body } = await get('/api/areas/jakarta-sudirman/route?' + q);
  assert.equal(status, 200, JSON.stringify(body));
  assert.ok(body.fastest.distance > 500);
  assert.ok(body.shadiest.distance >= body.fastest.distance);
  assert.ok(body.shadiest.sunMeters <= body.fastest.sunMeters);
  assert.ok(body.profile.rows.length > 15);
});

test('validasi input rute', async () => {
  assert.equal((await get('/api/areas/jakarta-sudirman/route?from=1,2&to=3,4')).status, 422);
  assert.equal((await get('/api/areas/jakarta-sudirman/route?from=x&to=3,4')).status, 400);
  assert.equal((await get('/api/areas/tidak-ada/route')).status, 404);
  assert.equal((await get('/api/areas/jakarta-sudirman/exposure?t=kemarin')).status, 400);
});

test('laporan warga: pohon baru menambah keteduhan', async () => {
  const t = 't=2026-12-11T13:00:00%2B07:00';
  const before = (await get('/api/areas/bandung-braga/exposure?' + t)).body.networkShadePct;
  const post = (body) => fetch(base + '/api/areas/bandung-braga/reports', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const bad = await post({ kind: 'ufo', lng: 107.608, lat: -6.918 });
  assert.equal(bad.status, 400);
  // tanam beberapa pohon besar di sepanjang Jl. Braga
  let created;
  for (let i = 0; i < 5; i++) {
    const r = await post({ kind: 'pohon', size: 'besar', lng: 107.6093, lat: -6.9175 + i * 0.0002, note: 'trembesi' });
    assert.equal(r.status, 201);
    created = (await r.json()).report;
  }
  const afterPct = (await get('/api/areas/bandung-braga/exposure?' + t)).body.networkShadePct;
  assert.ok(afterPct >= before, `${afterPct} >= ${before}`);
  const list = (await get('/api/areas/bandung-braga/reports')).body.reports;
  assert.equal(list.length, 5);
  const c = await fetch(`${base}/api/reports/${created.id}/confirm`, { method: 'POST' });
  assert.equal((await c.json()).confirms, 1);
});

test('halaman & keamanan file statis', async () => {
  const home = await fetch(base + '/');
  assert.equal(home.status, 200);
  assert.ok(home.headers.get('content-security-policy'));
  assert.equal((await fetch(base + '/shared/solar.js')).status, 200);
  assert.equal((await fetch(base + '/../server/db.js')).status, 404);
  assert.equal((await fetch(base + '/%2e%2e/server/db.js')).status, 404);
});

test('analisis lanjutan: jangkauan teduh, matriks tahunan, lensa langit', async () => {
  const t = 't=2026-12-11T15:30:00%2B07:00';
  const r = await get('/api/areas/jakarta-sudirman/reach?from=106.8228,-6.2010&minutes=8&' + t);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.edges.length > 20);
  assert.ok(r.body.edges.every(([, d]) => d <= 600));
  assert.ok(r.body.coolMeters <= r.body.totalMeters);

  const a = await get('/api/areas/jakarta-sudirman/annual?from=106.8228,-6.2010&to=106.8205,-6.2105&' + t);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(a.body.months.length, 12);
  assert.equal(a.body.months[0].cells.length, 13);
  assert.ok(a.body.months.every((m) => m.cells.every((c) => c.shadiest >= 0 && c.shadiest <= 100)));

  const s = await get('/api/areas/jakarta-sudirman/skyview?at=106.8228,-6.2010&' + t);
  assert.equal(s.status, 200);
  assert.equal(s.body.horizon.length, 180);
  assert.ok(s.body.svf > 0 && s.body.svf <= 1);
  assert.ok(s.body.timeline.length > 50);
});

test('jelajah: lokasi mana pun di Indonesia dibuat on-demand', async () => {
  const post = (body) => fetch(base + '/api/explore', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post({ lng: 2.35, lat: 48.85 })).status, 422); // Paris
  const inFeatured = await (await post({ lng: 106.822, lng2: 0, lat: -6.2 })).json();
  assert.equal(inFeatured.id, 'jakarta-sudirman');

  const res = await post({ lng: 119.4221, lat: -5.1477 }); // Makassar
  assert.equal(res.status, 202);
  const { id } = await res.json();
  assert.match(id, /^xs\d+e\d+$/);
  let st;
  for (let i = 0; i < 50; i++) {
    st = (await get('/api/explore/' + id)).body;
    if (st.status !== 'pending') break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(st.status, 'ready', JSON.stringify(st));
  const meta = (await get('/api/areas/' + id + '/meta')).body;
  assert.equal(meta.tzLabel, 'WITA');
  assert.equal(meta.city, 'Makassar');
  assert.ok(meta.stats.buildings >= 20 && meta.stats.edges > 20);
  const list = (await get('/api/areas')).body;
  assert.ok(list.explored.some((e) => e.id === id));
  const ex = await get('/api/areas/' + id + '/exposure?t=2026-12-11T15:00:00%2B08:00');
  assert.equal(ex.status, 200);
  assert.ok(ex.body.networkShadePct > 0 && ex.body.networkShadePct < 100);
  assert.equal((await get('/api/geocode?q=ab')).status, 400);
  assert.equal((await get('/api/geocode?q=Makassar')).body.results[0].lng, 119.42);
});