import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sunPosition, sunTimes, localDate, zeroShadowDays } from '../shared/solar.js';
import { convexHull, pointInRing, ringArea, createProjection } from '../shared/geo.js';
import { shadowVector, buildingShadow, ShadeIndex, castShadows } from '../shared/shadow.js';
import { decodeTile } from '../public/js/map/mvt.js';
import { estimateHeight, imputeHeights } from '../shared/heights.js';

const JKT = { lat: -6.2, lng: 106.82 };

test('matahari Jakarta: tengah hari tinggi, malam di bawah cakrawala', () => {
  const noon = sunPosition(localDate('2026-12-11', 11 * 60 + 50, 7), JKT.lat, JKT.lng);
  assert.ok(noon.altitude > 70 && noon.altitude < 80, `alt ${noon.altitude}`);
  // Desember: matahari di belahan selatan → tengah hari di arah selatan (azimut ~180°).
  assert.ok(noon.azimuth > 150 && noon.azimuth < 210, `az ${noon.azimuth}`);
  const night = sunPosition(localDate('2026-12-11', 23 * 60, 7), JKT.lat, JKT.lng);
  assert.ok(night.altitude < -30);
});

test('pagi matahari di timur, sore di barat', () => {
  const am = sunPosition(localDate('2026-06-01', 8 * 60, 7), JKT.lat, JKT.lng);
  const pm = sunPosition(localDate('2026-06-01', 16 * 60, 7), JKT.lat, JKT.lng);
  assert.ok(am.azimuth > 45 && am.azimuth < 90, `am ${am.azimuth}`);
  assert.ok(pm.azimuth > 270 && pm.azimuth < 315, `pm ${pm.azimuth}`);
});

test('terbit & terbenam Jakarta wajar (±05.30 / ±18.00 WIB)', () => {
  const { sunrise, sunset, noon } = sunTimes('2026-12-11', JKT.lat, JKT.lng, 7);
  assert.ok(sunrise > 5 * 60 + 15 && sunrise < 5 * 60 + 45, `rise ${sunrise}`);
  assert.ok(sunset > 17 * 60 + 50 && sunset < 18 * 60 + 25, `set ${sunset}`);
  assert.ok(noon.minutes > 11 * 60 + 30 && noon.minutes < 12 * 60);
});

test('hari tanpa bayangan Jakarta jatuh awal Maret & awal Oktober', () => {
  const days = zeroShadowDays(2026, JKT.lat, JKT.lng, 7);
  assert.equal(days.length, 2);
  assert.match(days[0].ymd, /^2026-03-0\d$/);
  assert.match(days[1].ymd, /^2026-10-(0\d|1[0-2])$/);
});

test('convex hull & titik-dalam-poligon', () => {
  const hull = convexHull([[0, 0], [10, 0], [10, 10], [0, 10], [5, 5], [3, 7]]);
  assert.equal(hull.length, 4);
  assert.equal(ringArea(hull), 100);
  assert.ok(pointInRing(5, 5, hull));
  assert.ok(!pointInRing(11, 5, hull));
});

test('proyeksi lokal bolak-balik', () => {
  const p = createProjection(106.82, -6.2);
  const [x, y] = p.fwd([106.83, -6.19]);
  assert.ok(Math.abs(x - 1107) < 5 && Math.abs(y - 1106) < 5, `${x},${y}`);
  const back = p.inv([x, y]);
  assert.ok(Math.abs(back[0] - 106.83) < 1e-9 && Math.abs(back[1] + 6.19) < 1e-9);
});

test('panjang bayangan = h / tan(alt), berlawanan arah matahari', () => {
  const v = shadowVector({ altitude: 45, azimuth: 90 }, 20); // matahari di timur
  assert.ok(Math.abs(v[0] + 20) < 1e-9 && Math.abs(v[1]) < 1e-9, `${v}`);
  assert.equal(shadowVector({ altitude: 1, azimuth: 90 }, 20), null);
});

test('bayangan gedung menutupi titik di baliknya, bukan di depannya', () => {
  const box = [[0, 0], [10, 0], [10, 10], [0, 10]];
  const sun = { altitude: 45, azimuth: 90 }; // timur → bayangan ke barat
  const ring = buildingShadow(box, 20, sun);
  const idx = new ShadeIndex([{ ring }]);
  assert.ok(idx.isShaded(-10, 5));
  assert.ok(!idx.isShaded(15, 5));
  const scene = { buildings: [{ xy: box, h: 20 }], trees: [], canopies: [] };
  assert.equal(castShadows(scene, { altitude: -5, azimuth: 0 }).length, 0);
  assert.ok(new ShadeIndex(null).isShaded(1e6, 1e6), 'malam = teduh di mana-mana');
});

test('estimasi tinggi: tag > lantai > jenis & luas', () => {
  assert.deepEqual(estimateHeight({ height: '45 m' }, 100), { h: 45, s: 't' });
  assert.equal(estimateHeight({ 'building:levels': '3' }, 100).s, 'l');
  const e = estimateHeight({ building: 'office' }, 5000);
  assert.equal(e.s, 'e');
  assert.ok(e.h >= 45);
  assert.ok(estimateHeight({ building: 'yes' }, 80).h <= 6);
});

test('imputasi spasial: bangunan tanpa tag di tengah klaster gedung tinggi ikut tinggi', () => {
  const tower = (x, y) => ({ c: [x, y], area: 2000, h: 120, s: 't', tags: { building: 'office' } });
  const items = [tower(0, 0), tower(60, 0), tower(0, 60), tower(60, 60)];
  const unknown = { c: [30, 30], area: 1800, h: 18, s: 'e', tags: { building: 'yes' } };
  const farAway = { c: [2000, 2000], area: 1800, h: 18, s: 'e', tags: { building: 'yes' } };
  imputeHeights([...items, unknown, farAway]);
  assert.equal(unknown.s, 'n');
  assert.equal(unknown.h, 120);
  assert.equal(farAway.s, 'e', 'tanpa tetangga → tetap tipologi');
});

test('ubin vektor: poligon gedung dan atributnya terbaca', () => {
  // ubin buatan tangan: lapisan "building", satu kotak 10×10 dengan render_height 12
  const str = (s) => [...Buffer.from(s)];
  const field = (n, bytes) => [(n << 3) | 2, bytes.length, ...bytes];
  const zz = (v) => (v << 1) ^ (v >> 31);
  const geom = [9, zz(5), zz(5), 26, zz(10), zz(0), zz(0), zz(10), zz(-10), zz(0), 15];
  const feature = [...field(2, [0, 0]), 0x18, 3, ...field(4, geom)];
  const layer = [...field(1, str('building')), ...field(2, feature), ...field(3, str('render_height')), ...field(4, [0x28, 12]), 0x28, 0x80, 0x20];
  const t = decodeTile(new Uint8Array(field(3, layer)), ['building']);
  assert.equal(t.building.extent, 4096);
  assert.deepEqual(t.building.features[0].props, { render_height: 12 });
  assert.deepEqual(t.building.features[0].geom, [[[5, 5], [15, 5], [15, 15], [5, 15]]]);
  assert.deepEqual(decodeTile(new Uint8Array(0), ['building']), {});
});
