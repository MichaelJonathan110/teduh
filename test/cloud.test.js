// Mode awan: dua instance berbagi satu Postgres (PGlite, Postgres asli dalam
// WASM). Dilewati bila dependensi pengembangan tidak dipasang.

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createRegistry } from '../server/index.js';
import { createApp, SECURITY_HEADERS } from '../server/app.js';
import { openCloud } from '../server/cloud.js';

let PGlite = null;
try { ({ PGlite } = await import('@electric-sql/pglite')); } catch { /* tidak dipasang */ }

test('vercel.json memakai header keamanan yang sama dengan server', () => {
  const conf = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.fromEntries(conf.headers[0].headers.map((h) => [h.key, h.value])), SECURITY_HEADERS);
});

test('mode awan: laporan dan sel jelajah terlihat dari instance lain', { skip: !PGlite && 'PGlite tidak dipasang' }, async (t) => {
  const pg = new PGlite();
  const query = async (text, params = []) => (await pg.query(text, params)).rows;
  const geocoder = { reverse: async () => ({ name: 'Kampung Uji', city: 'Parepare', province: 'Sulawesi Selatan' }), search: async () => [] };
  let downloads = 0;
  const fetchOsm = async ([w, s, e, n]) => {
    downloads++;
    await new Promise((r) => setTimeout(r, 150));
    const elements = [];
    for (let i = 1; i < 8; i++) {
      const x = w + ((e - w) * i) / 8, y = s + ((n - s) * i) / 8;
      const line = (pts) => pts.map(([lon, lat]) => ({ lon, lat }));
      elements.push({ type: 'way', id: i, tags: { highway: 'residential', name: `Jalan ${i}` }, nodes: Array.from({ length: 7 }, (_, j) => i * 10 + j + 1), geometry: line(Array.from({ length: 7 }, (_, j) => [x, s + ((n - s) * (j + 1)) / 8])) });
      elements.push({ type: 'way', id: 100 + i, tags: { highway: 'residential' }, nodes: Array.from({ length: 7 }, (_, j) => (j + 1) * 10 + i), geometry: line(Array.from({ length: 7 }, (_, j) => [w + ((e - w) * (j + 1)) / 8, y])) });
    }
    return { elements, fetchedAt: new Date().toISOString() };
  };
  const start = async () => {
    const { db, cells } = await openCloud(query);
    const registry = await createRegistry({ geocoder, cells, fetchOsm, logger: {} });
    const server = http.createServer(createApp({ registry, db, geocoder, logger: {} }));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    return async (p, body) => {
      const r = await fetch(base + p, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { status: r.status, body: await r.json() };
    };
  };
  const a = await start(), b = await start();
  t.after(() => pg.close());

  // laporan
  const made = await a('/api/areas/jakarta-sudirman/reports', { kind: 'pohon', size: 'besar', lng: 106.8228, lat: -6.201, note: 'trembesi' });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const seen = (await b('/api/areas/jakarta-sudirman/reports')).body.reports;
  assert.equal(seen[0].note, 'trembesi');
  assert.equal('author' in seen[0], false);
  assert.equal((await b(`/api/reports/${seen[0].id}/confirm`, {})).body.confirms, 1);
  assert.equal((await b('/api/reports/99999999999/confirm', {})).status, 404);
  assert.deepEqual((await b('/api/areas/jakarta-sudirman/meta')).body.community, { pohon: 1 });

  // jelajah: diminta bersamaan dari dua instance, hanya diolah sekali
  const p = { lng: 119.63, lat: -4.01 };
  const [x, y] = await Promise.all([a('/api/explore', p), b('/api/explore', p)]);
  assert.equal(x.status, 202);
  assert.equal(y.body.id, x.body.id);
  let st;
  for (let i = 0; i < 60; i++) {
    st = (await b('/api/explore/' + x.body.id)).body;
    if (st.status !== 'pending') break;
    await new Promise((r) => setTimeout(r, 60));
  }
  assert.equal(st.status, 'ready', JSON.stringify(st));
  assert.equal(downloads, 1);
  for (const inst of [a, b]) assert.equal((await inst(`/api/areas/${x.body.id}/meta`)).body.city, 'Parepare');
  const c = await start(); // instance baru langsung mengenal sel itu
  assert.ok((await c('/api/areas')).body.explored.some((e) => e.id === x.body.id));
  assert.equal((await c('/api/explore', p)).body.status, 'ready');
});
