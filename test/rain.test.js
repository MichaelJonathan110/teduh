// Hujan: model bersama, pembacaan Open-Meteo & CAP BMKG, dan endpoint-nya
// dengan cuaca buatan (tanpa jaringan).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRegistry } from '../server/index.js';
import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createWeather, toSlots, parseCap } from '../server/lib/weather.js';
import { rainState, rainClass, rainSpells, rainStory, rainTilt, soak, slotAt, SLOT_MS } from '../shared/rain.js';

process.env.NODE_ENV = 'test';
const H = 3_600_000;
const D0 = Date.parse('2026-12-13T17:00:00Z'); // 14 Desember 00.00 WIB
// hujan lebat 14.00–16.00, kemungkinan gerimis 16.00–17.00, selain itu kering; angin barat kencang
const slots = Array.from({ length: 192 }, (_, i) => {
  const h = (i / 4) % 24;
  const wet = h >= 14 && h < 16, maybe = h >= 16 && h < 17;
  return { t: D0 + i * SLOT_MS, p: wet ? 90 : maybe ? 40 : 5, r: wet ? 12 : 0, code: wet ? 95 : 3, cloud: 80, temp: 27, wind: 6, dir: 270, gust: 12 };
});

test('keadaan & kelas hujan', () => {
  assert.equal(rainState({ p: 10, r: 0 }), 'kering');
  assert.equal(rainState({ p: 45, r: 0 }), 'mungkin');
  assert.equal(rainState({ p: 45, r: 2 }), 'hujan');
  assert.equal(rainState({ p: 95, r: 0 }), 'hujan');
  assert.equal(rainClass(0.5).key, 'gerimis');
  assert.equal(rainClass(12).key, 'lebat');
});

test('cerita hujan: mulai, reda, dan rentang', () => {
  const s = rainStory(slots, D0 + 9 * H);
  assert.equal(s.now, 'kering');
  assert.equal(s.spell.start, D0 + 14 * H);
  assert.equal(s.spell.end, D0 + 17 * H);
  assert.ok(s.spell.thunder);
  assert.equal(rainSpells(slots.slice(0, 96), 'hujan')[0].end, D0 + 16 * H);
  assert.equal(slotAt(slots, D0 + 14 * H + 60_000).r, 12);
  assert.equal(slotAt(slots, D0 - 1), null);
});

test('fisika: angin memiringkan, hujan kecil lebih miring, air sebanding waktu', () => {
  assert.equal(rainTilt(5, 0), 0);
  assert.ok(rainTilt(5, 8) > rainTilt(5, 3));
  assert.ok(rainTilt(0.5, 5) > rainTilt(20, 5));
  assert.ok(Math.abs(soak(10, 600) - 2 * soak(10, 300)) < 1e-9);
  assert.equal(soak(0, 600), 0);
});

test('Open-Meteo: curah "jam sebelumnya" digeser ke slot yang benar', () => {
  const time = [0, 3600, 7200], z = [0, 0, 0];
  const out = toSlots({
    hourly: { time, precipitation: [0, 4, 0], precipitation_probability: [0, 80, 10], weather_code: [0, 63, 1], cloud_cover: z, temperature_2m: z, wind_speed_10m: z, wind_direction_10m: z, wind_gusts_10m: z },
    minutely_15: { time: [900, 1800, 2700, 3600], precipitation: [0, 0, 1, 3] },
  });
  assert.equal(out.length, 8);
  assert.deepEqual(out.slice(0, 4).map((s) => s.r), [0, 0, 4, 12]); // mm per 15 menit → mm/jam
  assert.ok(out.slice(0, 4).every((s) => s.p === 80));
  assert.ok(out.slice(4).every((s) => s.p === 10 && s.r === 0));
});

const cap = (poly, until = '2026-12-14T12:30:00+07:00') => `<alert><status>Actual</status><msgType>Alert</msgType><info><event>Hujan Lebat &amp; Petir</event><headline>x</headline>
  <effective>2026-12-14T10:15:00+07:00</effective><expires>${until}</expires><area><polygon>${poly}</polygon></area></info></alert>`;
const BOX = '-7.9,110.3 -7.7,110.3 -7.7,110.5 -7.9,110.5 -7.9,110.3';

test('BMKG: peringatan hanya untuk titik di dalam poligon dan selama berlaku', async () => {
  assert.equal(parseCap(cap(BOX)).event, 'Hujan Lebat & Petir');
  assert.equal(parseCap('<alert/>'), null);
  let now = Date.parse('2026-12-14T10:30:00+07:00'), hits = 0;
  const fetchImpl = async (url) => {
    hits++;
    return { ok: true, text: async () => (url.endsWith('_alert.xml') ? cap(BOX) : '<item><link>https://www.bmkg.go.id/alerts/nowcast/id/CYG1_alert.xml</link></item><link>https://jahat.example/a_alert.xml</link>') };
  };
  const w = createWeather({ fetchImpl, now: () => now, logger: {} });
  assert.equal((await w.alerts([110.4, -7.8])).length, 1);
  assert.equal((await w.alerts([106.8, -6.2])).length, 0);
  assert.equal(hits, 2); // satu umpan + satu peringatan, sisanya dari cache
  now = Date.parse('2026-12-14T12:31:00+07:00');
  assert.equal((await w.alerts([110.4, -7.8])).length, 0);
});

test('prakiraan: dibulatkan, di-cache, dan bertahan saat sumbernya mati', async () => {
  let now = 1e12, up = true, urls = [];
  const z = [0, 0];
  const hourly = { time: [0, 3600], precipitation: z, precipitation_probability: z, weather_code: z, cloud_cover: z, temperature_2m: z, wind_speed_10m: z, wind_direction_10m: z, wind_gusts_10m: z };
  const w = createWeather({ now: () => now, logger: {}, fetchImpl: async (u) => { urls.push(u); if (!up) throw new Error('mati'); return { ok: true, json: async () => ({ hourly }) }; } });
  await Promise.all([w.forecast([110.36571, -7.79375]), w.forecast([110.3612, -7.7991])]);
  assert.equal(urls.length, 1);
  assert.ok(!urls[0].includes('36571'), 'titik persis tidak boleh dikirim keluar');
  up = false;
  now += 20 * 60_000;
  assert.equal((await w.forecast([110.36571, -7.79375])).stale, true);
  now += 7 * H;
  await assert.rejects(w.forecast([110.36571, -7.79375]));
});

let server, base, db, broken = false;
before(async () => {
  const geocoder = { reverse: async () => ({}), search: async () => [] };
  const registry = await createRegistry({ geocoder, logger: {} });
  db = openDb(':memory:');
  const weather = { forecast: async () => { if (broken) throw new Error('mati'); return { slots, updatedAt: D0, stale: false }; }, alerts: async () => [] };
  server = http.createServer(createApp({ registry, db, geocoder, weather, logger: {} }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/api/areas/yogyakarta-malioboro`;
});
after(() => { server.close(); db.close(); });
const get = async (p) => { const r = await fetch(base + p); return { status: r.status, body: await r.json() }; };
const AB = 'from=110.365,-7.7895&to=110.365,-7.801';
const T = (h) => `t=2026-12-14T${h}:00%2B07:00`;

test('rute hujan: lebih terlindung, jam berangkat masuk akal', async () => {
  const { status, body } = await get(`/hujan/rute?${AB}&${T('14:30')}`);
  assert.equal(status, 200);
  const { driest, fastest, departures } = body;
  assert.ok(driest.coverPct >= fastest.coverPct);
  assert.ok(driest.distance >= fastest.distance);
  assert.ok(driest.trip.ifMl <= fastest.trip.ifMl);
  assert.equal(driest.trip.state, 'hujan');
  assert.ok(driest.trip.thunder);
  assert.ok(driest.list.every((h, i, a) => !i || h.meters >= a[i - 1].meters));
  assert.ok(driest.gap <= driest.distance);
  assert.equal(departures.at(-1).t, D0 + 23 * H);
  assert.equal(departures.find((d) => d.t === D0 + 18 * H).state, 'kering');
  // berangkat 13.50 masih kering di awal, tetapi hujannya menyusul di jalan
  assert.equal((await get(`/hujan/rute?${AB}&${T('13:50')}`)).body.driest.trip.state, 'hujan');
  assert.equal((await get(`/hujan/rute?${AB}&${T('09:00')}`)).body.driest.trip.ml, 0);
});

test('genangan yang dilaporkan dihindari atau diberi tahu', async () => {
  const before = (await get(`/hujan/rute?${AB}&${T('14:30')}`)).body.driest;
  const mid = before.segments[Math.floor(before.segments.length / 2)].coords[0];
  db.addReport({ area: 'yogyakarta-malioboro', kind: 'genangan', lng: mid[0], lat: mid[1], note: '', author: 'uji' });
  const after = (await get(`/hujan/rute?${AB}&${T('14:30')}`)).body.driest;
  assert.ok(after.puddles > 0 || JSON.stringify(after.segments) !== JSON.stringify(before.segments));
});

test('perlindungan jaringan, tempat berteduh, dan batas prakiraan', async () => {
  const { body } = await get(`/hujan?${T('14:30')}`);
  assert.ok(body.cover.every((v) => v >= 0 && v <= 100));
  assert.ok(body.networkCoverPct > 0 && body.networkCoverPct < 100);
  const { body: near } = await get('/berteduh?at=110.3655,-7.7945');
  assert.ok(near.places.length > 0);
  assert.ok(near.places.every((p) => p.meters <= 780 && p.coords.length > 1));
  assert.equal((await get(`/hujan?t=2027-03-01T10:00:00%2B07:00`)).status, 422);
  assert.equal((await get('/berteduh?at=100,-1')).status, 422);
});

test('kabar hujan warga kedaluwarsa setelah satu jam; cuaca mati tidak merusak peta', async () => {
  db.addReport({ area: 'yogyakarta-malioboro', kind: 'hujan', lng: 110.365, lat: -7.79, note: '', author: 'uji' });
  assert.ok((await get('/reports')).body.reports.some((r) => r.kind === 'hujan'));
  broken = true;
  assert.equal((await get('/cuaca')).status, 503);
  assert.equal((await get(`/exposure?${T('12:00')}`)).status, 200);
  broken = false;
  const real = Date.now; // terakhir: jam palsu juga memengaruhi pembatas laju
  Date.now = () => real() + 61 * 60_000;
  try { assert.ok(!(await get('/reports')).body.reports.some((r) => r.kind === 'hujan')); } finally { Date.now = real; }
});
