import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRegistry } from '../server/index.js';
import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { classify, appearance, parseColour } from '../shared/buildings.js';
import { buildCityMesh, triangulate, inset, cleanRing } from '../public/js/map/city-mesh.js';

process.env.NODE_ENV = 'test';
let server, base, db;
before(async () => {
  const geocoder = { reverse: async () => ({}), search: async () => [] };
  const registry = await createRegistry({ geocoder, logger: {} });
  db = openDb(':memory:');
  server = http.createServer(createApp({ registry, db, geocoder, logger: {} }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/api/areas/yogyakarta-malioboro`;
});
after(() => { server.close(); db.close(); });
const get = async (p) => { const r = await fetch(base + p); return { status: r.status, body: await r.json() }; };
const AB = 'from=110.365,-7.7895&to=110.365,-7.801';
const T = 't=2026-12-13T13:00:00%2B07:00';

test('pemandu sisi: langkah menyambung sepanjang rute & memuat arah', async () => {
  const { body } = await get(`/route?${AB}&t=2026-12-13T15:30:00%2B07:00&alpha=3`);
  const g = body.guide;
  assert.ok(g.steps.length > 0);
  const sum = g.steps.reduce((s, x) => s + x.meters, 0);
  assert.ok(Math.abs(sum - body.shadiest.distance) <= g.steps.length + 2, `${sum} vs ${body.shadiest.distance}`);
  for (const s of g.steps) if (s.kind === 'kiri' || s.kind === 'kanan') assert.ok(s.face);
  // pemandu tidak boleh menjanjikan lebih teduh daripada batas atas (sisi terbaik tiap ruas)
  assert.ok(g.sunMeters >= body.shadiest.sunMeters - 2);
  assert.equal(body.shadiest.path, undefined);
});

test('parkir: hasil terurut lebih baik dari rata-rata sekitar', async () => {
  const { status, body } = await get(`/parkir?at=110.3655,-7.7945&minutes=180&${T}`);
  assert.equal(status, 200);
  assert.ok(body.spots.length > 1);
  assert.ok(body.spots[0].sunMinutes <= body.average);
  assert.equal(body.spots[0].line.length, 18);
  assert.equal((await get(`/parkir?at=110.3655,-7.7945&minutes=5000&${T}`)).status, 400);
});

test('tanam: tidak pernah memperburuk, mengalahkan jarak rata, tidak di dalam bangunan', async () => {
  const { body } = await get(`/tanam?${AB}&${T}&n=6&size=sedang`);
  assert.equal(body.trees.length, 6);
  for (const h of body.hours) assert.ok(h.after >= h.before - 0.05);
  assert.ok(body.meanAfter > body.meanBefore);
  assert.ok(body.meanAfter >= body.meanEven, `${body.meanAfter} vs ${body.meanEven}`);
});

test('titik temu: beban terburuk tidak lebih buruk dari titik tengah jarak', async () => {
  const { status, body } = await get(`/temu?${AB}&${T}`);
  assert.equal(status, 200);
  assert.ok(body.best.at.length === 2);
  assert.ok(body.best.worstSun <= body.middle.worstSun + 1.5);
});

test('rupa bangunan: jenis, warna tag, dan sumbernya', () => {
  assert.equal(classify({ building: 'mosque' }), 'masjid');
  assert.equal(classify({ building: 'yes', name: 'Hotel Ibis' }, { h: 20, area: 600 }), 'hotel');
  assert.equal(classify({ building: 'yes' }, { h: 6, area: 80 }), 'rumah');
  assert.equal(parseColour('yellow;red'), '#e8c34f');
  const g = { area: 100, width: 8, seed: 0.3 };
  assert.equal(appearance({ h: 6, wc: '#112233' }, g).source, 'tag');
  assert.equal(appearance({ h: 262, n: 'Wisma 46', k: 'kaca' }, g).source, 'kurasi');
  assert.deepEqual(appearance({ h: 6 }, g), appearance({ h: 6 }, g)); // stabil
});

test('geometri kota: puncak bangunan sama dengan tinggi model bayangan', () => {
  const sq = [[0, 0], [12, 0], [12, 8], [0, 8]];
  for (const [k, rs] of [['rumah', 'h'], ['rumah', 'g'], ['rumah', 'p'], ['pendopo', 'j'], ['gudang', 'f'], ['atap', 'f']]) {
    const { mesh } = buildCityMesh([{ xy: sq, h: 7 }], [{ h: 7, k, rs, s: 'e' }]);
    const f = new Float32Array(mesh.vertices.slice().buffer);
    let top = 0;
    for (let i = 0; i < mesh.vertexCount; i++) top = Math.max(top, f[i * 12 + 2]);
    assert.ok(top >= 6.5 && top <= 10, `${k}/${rs}: ${top}`);
    if (rs !== 'f') assert.ok(Math.abs(top - 7) < 1e-4);
  }
  const L = [[0, 0], [10, 0], [10, 4], [4, 4], [4, 10], [0, 10]];
  assert.equal(triangulate(L).length, 4);
  assert.ok(inset(L, 1));
  assert.equal(inset([[0, 0], [10, 0], [10, 1], [0, 1]], 2), null);
  assert.equal(cleanRing([[0, 0], [0, 0], [1, 1]]), null);
});
