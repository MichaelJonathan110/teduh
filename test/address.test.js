import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAddress, parseCoords, rankAddresses } from '../shared/address.js';
import { createGeocoder } from '../server/lib/nominatim.js';
import { spanOf, cellFromId, isCellId } from '../shared/region.js';

test('alamat Indonesia: singkatan, nomor, RT/RW, kode pos', () => {
  assert.deepEqual(parseAddress('Jl. Pemuda No.12 RT 03/RW 05, Surabaya 60271'), { base: 'Jalan Pemuda, Surabaya', number: '12', street: true, text: 'Jalan Pemuda 12, Surabaya' });
  assert.equal(parseAddress('jln tunjungan 65 surabaya').number, '65');
  assert.equal(parseAddress('jln tunjungan 65 surabaya').base, 'Jalan tunjungan surabaya');
  assert.equal(parseAddress('Masjid Istiqlal').number, null);
  assert.equal(parseAddress('Jl Jend Sudirman Kav 52').base, 'Jalan Jenderal Sudirman');
  assert.equal(parseAddress('Grand Indonesia').base, 'Grand Indonesia');
  assert.equal(parseAddress('Jl Kaliurang Km 5').number, null);
});

test('koordinat & tautan peta yang ditempel', () => {
  assert.deepEqual(parseCoords('-7.2640, 112.7378'), [112.7378, -7.264]);
  assert.deepEqual(parseCoords('https://www.google.com/maps/@-6.2088,106.8456,17z'), [106.8456, -6.2088]);
  assert.equal(parseCoords('48.8566, 2.3522'), null);
  assert.equal(parseCoords('Jalan Braga 99'), null);
});

test('peringkat alamat: nomor rumah dulu, lalu jalan terdekat tanpa duplikat', () => {
  const st = (name, lng, lat, area = 'Genteng, Surabaya') => ({ name, type: 'street', area, lng, lat });
  const rows = [
    { name: 'Ponten Umum 12', street: 'Jalan Gembong', type: 'house', area: 'Kapasan, Surabaya', lng: 112.75, lat: -7.24 },
    st('Jalan Pemuda', 112.747, -7.265), st('Jalan Pemuda', 112.744, -7.266),
    st('Jalan Pemuda', 110.41, -6.98, 'Semarang'),
  ];
  const near = [112.74, -7.26];
  const a = rankAddresses(rows, parseAddress('Jl Pemuda No 12'), near);
  assert.equal(a[0].name, 'Jalan Pemuda');
  assert.match(a[0].label, /Surabaya/);
  assert.equal(a[0].missing, '12');
  assert.equal(a.filter((r) => /Surabaya/.test(r.label) && r.name === 'Jalan Pemuda').length, 1);
  const b = rankAddresses([...rows, { name: 'Balai Pemuda', street: 'Jalan Pemuda', number: '12', type: 'house', area: 'Genteng, Surabaya', lng: 112.745, lat: -7.264 }], parseAddress('Jl Pemuda No 12'), near);
  assert.equal(b[0].name, 'Jalan Pemuda 12');
  assert.equal(b.some((r) => r.missing), false);
  // nomor yang cocok di kota lain tidak boleh mengalahkan jalan di sekitar, kecuali kotanya diketik
  const smg = { name: 'Toko', street: 'Jalan Pemuda', number: '12', type: 'house', area: 'Sekayu, Semarang', lng: 110.41, lat: -6.98 };
  assert.match(rankAddresses([...rows, smg], parseAddress('Jl Pemuda No 12'), near)[0].label, /Surabaya/);
  assert.match(rankAddresses([...rows, smg], parseAddress('Jl Pemuda No 12 Semarang'), near)[0].label, /Semarang/);
  assert.equal(rankAddresses([smg], parseAddress('Toko'), near)[0].far, true);
});

test('area dua titik: memuat keduanya, id bolak-balik, menolak yang terlalu jauh', () => {
  const A = [112.7405, -7.2599], B = [112.7517, -7.2654];
  const c = spanOf(A, B);
  for (const p of [A, B]) assert.ok(p[0] > c.bbox[0] + 0.0029 && p[0] < c.bbox[2] - 0.0029 && p[1] > c.bbox[1] + 0.0029 && p[1] < c.bbox[3] - 0.0029);
  assert.ok(isCellId(c.id));
  assert.deepEqual(cellFromId(c.id), c);
  assert.equal(spanOf(A, [112.80, -7.26]), null);
  assert.equal(isCellId('zs2421e37579-90x90'), false);
});

test('geocoder: sekitar dulu, seluruh Indonesia bila perlu, cadangan saat Photon macet', async () => {
  const calls = [];
  let down = false;
  const f = (name, lng, lat, city) => ({ properties: { name, countrycode: 'ID', type: 'house', city }, geometry: { coordinates: [lng, lat] } });
  const fetchImpl = async (url) => {
    const u = new URL(url);
    calls.push(u);
    const ok = (body) => ({ ok: true, json: async () => body });
    if (u.host === 'nominatim.openstreetmap.org') return ok([{ name: 'Jalan Braga', category: 'highway', type: 'tertiary', addresstype: 'tertiary', display_name: 'Jalan Braga, Bandung', address: { road: 'Jalan Braga', city: 'Bandung' }, lon: '107.609', lat: '-6.917' }]);
    if (down) throw new Error('penuh');
    const wide = u.searchParams.get('bbox').startsWith('9');
    return ok({ features: wide ? [f('Monas', 106.827, -6.175, 'Jakarta')] : /taman/i.test(u.searchParams.get('q')) ? [f('Taman Bungkul', 112.739, -7.291, 'Surabaya')] : [] });
  };
  const g = createGeocoder({ fetchImpl }), near = [112.74, -7.26];
  assert.equal((await g.search('taman bungkul', { near }))[0].name, 'Taman Bungkul');
  assert.equal(calls.length, 1); // ditemukan di sekitar: tidak perlu bertanya lagi
  const far = await g.search('monas', { near });
  assert.equal(far[0].name, 'Monas');
  assert.equal(far[0].far, true);
  down = true;
  const r = await g.search('jl braga bandung', { near });
  assert.equal(r[0].type, 'street');
  const before = calls.length;
  await g.search('jl braga', { near: [107.6, -6.9] });
  assert.equal(calls.length, before + 1); // Photon dilewati selama masih macet
  assert.equal(calls.at(-1).host, 'nominatim.openstreetmap.org');
});
