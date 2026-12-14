import { test } from 'node:test';
import assert from 'node:assert/strict';
import { timezoneOf, cellOf, cellFromId, isCellId, inIndonesia } from '../shared/region.js';
import { horizonAt, skyViewFactor, elevationAt } from '../shared/horizon.js';

test('zona waktu Indonesia dari bujur', () => {
  assert.equal(timezoneOf([106.8, -6.2]).tzLabel, 'WIB'); // Jakarta
  assert.equal(timezoneOf([98.67, 3.59]).tzLabel, 'WIB'); // Medan
  assert.equal(timezoneOf([113.9, -2.2]).tzLabel, 'WIB'); // Palangka Raya
  assert.equal(timezoneOf([115.2, -8.65]).tzLabel, 'WITA'); // Denpasar
  assert.equal(timezoneOf([119.42, -5.14]).tzLabel, 'WITA'); // Makassar
  assert.equal(timezoneOf([116.85, -1.25]).tzLabel, 'WITA'); // Balikpapan
  assert.equal(timezoneOf([140.7, -2.53]).tzLabel, 'WIT'); // Jayapura
  assert.equal(timezoneOf([128.18, -3.69]).tzLabel, 'WIT'); // Ambon
});

test('sel jelajah: id bolak-balik & titik ada di dalam bbox', () => {
  for (const p of [[119.4221, -5.1477], [98.67, 3.59], [140.7, -2.53]]) {
    const c = cellOf(p);
    assert.ok(isCellId(c.id));
    assert.deepEqual(cellFromId(c.id), c);
    assert.ok(p[0] >= c.bbox[0] && p[0] <= c.bbox[2] && p[1] >= c.bbox[1] && p[1] <= c.bbox[3]);
  }
  assert.equal(inIndonesia([2.35, 48.85]), false);
  assert.equal(isCellId('../etc'), false);
});

test('lensa langit: ngarai bangunan menutup langit', () => {
  const open = horizonAt({ buildings: [], trees: [] }, [0, 0]);
  assert.equal(open.svf, 1);
  // dinding 30 m di timur & barat, 10 m dari pengamat
  const wall = (x) => ({ xy: [[x, -200], [x + 5, -200], [x + 5, 200], [x, 200]], h: 30 });
  const canyon = horizonAt({ buildings: [wall(10), wall(-15)], trees: [] }, [0, 0]);
  assert.ok(canyon.svf < 0.6, String(canyon.svf));
  assert.ok(elevationAt(canyon.elev, 90) > 65);
  assert.ok(elevationAt(canyon.elev, 0) < 10);
  assert.ok(Math.abs(skyViewFactor(new Float32Array(180).fill(90))) < 1e-9);
});
