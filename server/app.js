// Merakit aplikasi: API + file statis. Dipisah dari index.js agar bisa diuji
// tanpa membuka port sungguhan.

import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Router, HttpError, sendJson, sendPrecompressed, readJsonBody, serveStatic, rateLimiter, clientIp } from './lib/http.js';
import { slotOf, sunAt, exposureAt, shadeIndexAt, route, dayProfile, reach, annualMatrix } from './domain/analysis.js';
import { sideGuide, parking, plantTrees, meetingPoint, streetNear } from './domain/ideas.js';
import { sunTimes, zeroShadowDays } from '../shared/solar.js';
import { horizonAt, sunTimeline } from '../shared/horizon.js';
import { inIndonesia, isCellId, cellFromId } from '../shared/region.js';
import { coverAt, rainRoute, nearestRefuge } from './domain/rain.js';
import { createWeather } from './lib/weather.js';
import { slotAt } from '../shared/rain.js';
import { REPORT_KINDS, SHADE_KINDS, fresh } from './db.js';
import { TREE_SIZES } from './domain/area.js';
import { LRU } from './lib/lru.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const SHARED = path.join(ROOT, 'shared');
const PAGES = { '/': 'index.html', '/peta': 'peta.html', '/metode': 'metode.html' };

export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'SAMEORIGIN',
  'Permissions-Policy': 'geolocation=(self), camera=(), microphone=()',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self' https://unpkg.com",
    "style-src 'self' 'unsafe-inline' https://unpkg.com https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob: https://tiles.openfreemap.org",
    "connect-src 'self' https://tiles.openfreemap.org https://unpkg.com",
    "worker-src 'self' blob:",
    "child-src blob:",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; '),
};

// ----------------------------------------------------------------- validasi

function parseTime(v) {
  if (!v) return new Date();
  const d = new Date(v);
  if (Number.isNaN(d.valueOf())) throw new HttpError(400, 'Parameter t harus waktu ISO 8601, mis. 2026-12-11T12:00:00+07:00');
  return d;
}

function parseLngLat(v, name) {
  const parts = String(v ?? '').split(',').map(Number);
  if (parts.length !== 2 || !parts.every(Number.isFinite) || Math.abs(parts[0]) > 180 || Math.abs(parts[1]) > 90) {
    throw new HttpError(400, `Parameter ${name} harus "lng,lat"`);
  }
  return parts;
}

function parseYmd(v) {
  if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new HttpError(400, 'Tanggal harus YYYY-MM-DD');
  return v;
}

function parseNum(q, key, def, min, max) {
  if (!q.has(key)) return def;
  const v = Number(q.get(key));
  if (!Number.isFinite(v) || v < min || v > max) throw new HttpError(400, `${key} harus ${min}–${max}`);
  return v;
}

const round = (v, d = 1) => Math.round(v * 10 ** d) / 10 ** d;
const sunJson = (s) => ({ altitude: round(s.altitude, 2), azimuth: round(s.azimuth, 2), intensity: round(s.intensity, 2) });

function readCalibration() {
  try {
    return JSON.parse(readFileSync(path.join(ROOT, 'data/calibration.json'), 'utf8'));
  } catch {
    return null;
  }
}

// ----------------------------------------------------------------- aplikasi

export function createApp({ registry, db, geocoder, weather = createWeather(), logger = console }) {
  const router = new Router();
  const calibration = readCalibration();
  let notFoundPage = 'Not found';
  try { notFoundPage = readFileSync(path.join(PUBLIC, '404.html')); } catch {}
  const apiLimit = rateLimiter({ capacity: 300, perMinute: 300 });
  const writeLimit = rateLimiter({ capacity: 8, perMinute: 2 });
  const exploreLimit = rateLimiter({ capacity: 6, perMinute: 3 });
  const geocodeLimit = rateLimiter({ capacity: 40, perMinute: 60 }); // saran muncul saat mengetik
  const heavyCache = new LRU(64);
  const startedAt = Date.now();

  // Laporan warga ikut dihitung dalam bayangan. Diperiksa ulang tiap 15 detik karena
  // di hosting awan laporan bisa masuk lewat instance lain; diterapkan hanya bila berubah.
  const communitySeen = new WeakMap();
  const refreshCommunity = async (area, force = false) => {
    const seen = communitySeen.get(area);
    if (!force && seen && Date.now() - seen.at < 15_000) return;
    const entry = { at: Date.now(), key: seen?.key ?? '' };
    communitySeen.set(area, entry);
    try {
      const reports = (await db.listReports(area.id)).filter((r) => SHADE_KINDS.has(r.kind));
      const key = reports.map((r) => r.id).join();
      if (key === entry.key) return;
      area.applyCommunity(reports);
      entry.key = key;
    } catch (err) {
      logger.error?.(err); // peta tetap berguna tanpa laporan warga
    }
  };

  const areaOr404 = async (id) => {
    const a = await registry.get(id);
    if (!a) {
      const st = await registry.status(id);
      if (st.status === 'pending') throw new HttpError(409, 'Area sedang disiapkan');
      throw new HttpError(404, `Area "${id}" tidak ditemukan`);
    }
    await refreshCommunity(a);
    return a;
  };

  const routeNodes = (area, q) => {
    const from = parseLngLat(q.get('from'), 'from');
    const to = parseLngLat(q.get('to'), 'to');
    if (!area.contains(from) || !area.contains(to)) throw new HttpError(422, 'Titik awal/tujuan berada di luar area kajian');
    const a = area.nearestNode(from);
    const b = area.nearestNode(to);
    if (!a || !b) throw new HttpError(422, 'Tidak ada jalan yang cukup dekat dengan titik yang dipilih');
    if (a.node === b.node) throw new HttpError(422, 'Titik awal dan tujuan terlalu dekat');
    return { a, b };
  };

  const areaSummary = async (a) => ({
    ...a.summary(),
    community: await db.countByKind(a.id),
    calibration: calibration?.results?.[a.id] ?? null,
  });

  // ------------------------------------------------------------- umum

  router.get('/api/health', (req, res) =>
    sendJson(req, res, 200, { ok: true, storage: registry.cells ? 'postgres' : 'disk', featured: [...registry.featured.keys()], explored: registry.index.size, uptimeSec: Math.round((Date.now() - startedAt) / 1000) }));

  router.get('/api/areas', async (req, res) => {
    await registry.sync();
    sendJson(req, res, 200, {
      areas: await Promise.all([...registry.featured.values()].map(areaSummary)),
      explored: registry.exploredList(),
      reportKinds: REPORT_KINDS,
      treeSizes: TREE_SIZES,
    });
  });

  router.get('/api/areas/:id', async (req, res, { id }) => sendPrecompressed(req, res, (await areaOr404(id)).payload));

  router.get('/api/areas/:id/meta', async (req, res, { id }) => sendJson(req, res, 200, await areaSummary(await areaOr404(id))));

  // ------------------------------------------------------------- jelajah Indonesia

  router.post('/api/explore', async (req, res) => {
    const body = await readJsonBody(req);
    const canStart = () => exploreLimit(clientIp(req));
    if (body.id != null) {
      // tautan ke area yang belum ada di server ini
      const cell = isCellId(String(body.id)) ? cellFromId(String(body.id)) : null;
      if (!cell || !inIndonesia(cell.center)) throw new HttpError(422, 'Area tidak dikenal');
      const st = await registry.exploreCell(cell, { canStart });
      if (st.status === 'limited') throw new HttpError(429, 'Terlalu banyak permintaan jelajah. Tunggu sebentar.');
      return sendJson(req, res, st.status === 'ready' ? 200 : 202, st);
    }
    const p = [Number(body.lng), Number(body.lat)];
    if (!p.every(Number.isFinite)) throw new HttpError(400, 'lng & lat wajib diisi');
    const to = Array.isArray(body.to) ? body.to.map(Number) : null;
    if (to && (to.length !== 2 || !to.every(Number.isFinite))) throw new HttpError(400, 'to harus [lng, lat]');
    if (!inIndonesia(p) || (to && !inIndonesia(to))) throw new HttpError(422, 'Teduh hanya mencakup wilayah Indonesia');
    // Hanya pekerjaan baru (unduh + olah) yang dihitung terhadap batas laju.
    const pre = await registry.explore(p, { to, canStart });
    if (pre.status === 'limited') throw new HttpError(429, 'Terlalu banyak permintaan jelajah. Tunggu sebentar.');
    if (pre.status === 'error') throw new HttpError(422, pre.error);
    sendJson(req, res, pre.status === 'ready' ? 200 : 202, pre);
  });

  router.get('/api/explore/:id', async (req, res, { id }) => sendJson(req, res, 200, await registry.status(id)));

  router.get('/api/geocode', async (req, res, _p, q) => {
    const text = String(q.get('q') || '').trim().slice(0, 120);
    if (text.length < 3) throw new HttpError(400, 'Kata kunci minimal 3 huruf');
    const near = q.get('near') ? parseLngLat(q.get('near'), 'near') : null;
    if (!geocodeLimit(clientIp(req))) throw new HttpError(429, 'Terlalu banyak pencarian');
    try {
      sendJson(req, res, 200, { results: await geocoder.search(text, { near }) });
    } catch (err) {
      throw new HttpError(502, 'Layanan pencarian tempat sedang tidak tersedia');
    }
  });

  // ------------------------------------------------------------- analisis

  router.get('/api/areas/:id/sun', async (req, res, { id }, q) => {
    const area = await areaOr404(id);
    const [lng, lat] = area.meta.center;
    const date = parseTime(q.get('t'));
    const ymd = parseYmd(q.get('date')) || slotOf(area, date).ymd;
    sendJson(req, res, 200, {
      t: date.toISOString(),
      ...sunJson(sunAt(area, date)),
      times: sunTimes(ymd, lat, lng, area.meta.tzOffset),
      zeroShadowDays: zeroShadowDays(Number(ymd.slice(0, 4)), lat, lng, area.meta.tzOffset),
    });
  });

  router.get('/api/areas/:id/exposure', async (req, res, { id }, q) => {
    const area = await areaOr404(id);
    const slot = slotOf(area, parseTime(q.get('t')));
    const { shade, networkShadePct } = exposureAt(area, slot);
    sendJson(req, res, 200, {
      t: slot.date.toISOString(),
      sun: sunJson(sunAt(area, slot.date)),
      networkShadePct: round(networkShadePct),
      shade: Array.from(shade, (v) => Math.round(v * 100)),
    });
  });

  router.get('/api/areas/:id/route', async (req, res, { id }, q) => {
    const area = await areaOr404(id);
    const { a, b } = routeNodes(area, q);
    const alpha = parseNum(q, 'alpha', 3, 0, 10);
    const slot = slotOf(area, parseTime(q.get('t')));
    const result = route(area, a.node, b.node, slot, alpha);
    if (!result) throw new HttpError(422, 'Rute tidak ditemukan');
    const profile = dayProfile(area, slot.ymd, { fastest: result.fastest, shadiest: result.shadiest });
    const guide = sideGuide(area, result.shadiest.path, shadeIndexAt(area, slot), result.sun);
    const clean = ({ edges, path, ...r }) => ({ ...r, minutes: round(r.minutes), shadePct: round(r.shadePct), sunMinutes: round(r.sunMinutes) });
    sendJson(req, res, 200, {
      t: slot.date.toISOString(),
      alpha,
      sun: sunJson(result.sun),
      snapped: { from: area.data.graph.nodes[a.node], to: area.data.graph.nodes[b.node], fromDistance: round(a.distance), toDistance: round(b.distance) },
      same: result.same,
      fastest: clean(result.fastest),
      shadiest: clean(result.shadiest),
      guide,
      profile,
    });
  });

  router.get('/api/areas/:id/annual', async (req, res, { id }, q) => {
    const area = await areaOr404(id);
    const { a, b } = routeNodes(area, q);
    const alpha = parseNum(q, 'alpha', 3, 0, 10);
    const slot = slotOf(area, parseTime(q.get('t')));
    const year = Number(slot.ymd.slice(0, 4));
    const key = `${area.id}|${area.version}|${a.node}|${b.node}|${alpha}|${slot.ymd}|${slot.minutes}`;
    const data = heavyCache.get(key) ?? heavyCache.set(key, (() => {
      const r = route(area, a.node, b.node, slot, alpha);
      if (!r) throw new HttpError(422, 'Rute tidak ditemukan');
      return { same: r.same, ...annualMatrix(area, r.same ? { shadiest: r.shadiest } : { shadiest: r.shadiest, fastest: r.fastest }, year) };
    })());
    sendJson(req, res, 200, data);
  });

  router.get('/api/areas/:id/reach', async (req, res, { id }, q) => {
    const area = await areaOr404(id);
    const from = parseLngLat(q.get('from'), 'from');
    if (!area.contains(from)) throw new HttpError(422, 'Titik berada di luar area kajian');
    const minutes = parseNum(q, 'minutes', 10, 2, 20);
    const n = area.nearestNode(from);
    if (!n) throw new HttpError(422, 'Tidak ada jalan yang cukup dekat');
    const slot = slotOf(area, parseTime(q.get('t')));
    const r = reach(area, n.node, slot, { maxMeters: minutes * 75 });
    sendJson(req, res, 200, {
      t: slot.date.toISOString(), minutes, origin: area.data.graph.nodes[n.node],
      sun: sunJson(r.sun), totalMeters: r.totalMeters, coolMeters: r.coolMeters, edges: r.edges,
    });
  });

  router.get('/api/areas/:id/skyview', async (req, res, { id }, q) => {
    const area = await areaOr404(id);
    const at = parseLngLat(q.get('at'), 'at');
    if (!area.contains(at)) throw new HttpError(422, 'Titik berada di luar area kajian');
    const date = parseTime(q.get('t'));
    const { ymd } = slotOf(area, date);
    const hz = horizonAt(area.scene, area.proj.fwd(at));
    const [lng, lat] = area.meta.center;
    const tl = sunTimeline(hz, ymd, lat, lng, area.meta.tzOffset, 10);
    sendJson(req, res, 200, {
      at, ymd, svf: round(hz.svf, 3), azStep: 2,
      horizon: Array.from(hz.elev, (v) => round(v, 1)),
      horizonTrees: Array.from(hz.elevT, (v) => round(v, 1)),
      horizonBuildings: Array.from(hz.elevB, (v) => round(v, 1)),
      isovist: Array.from(hz.reach, (v) => Math.round(v)),
      sunMinutes: tl.sunMinutes, shadeMinutes: tl.shadeMinutes,
      timeline: tl.rows.map((r) => [r.m, r.shaded ? 1 : 0]),
    });
  });

  // ------------------------------------------------------------- alat sehari-hari

  router.get('/api/areas/:id/parkir', async (req, res, { id }, q) => {
    const area = await areaOr404(id);
    const at = parseLngLat(q.get('at'), 'at');
    if (!area.contains(at)) throw new HttpError(422, 'Titik berada di luar area kajian');
    const minutes = parseNum(q, 'minutes', 120, 30, 600);
    const slot = slotOf(area, parseTime(q.get('t')));
    const key = `parkir|${area.id}|${area.version}|${at.map((v) => v.toFixed(5))}|${minutes}|${slot.ymd}|${slot.minutes}`;
    const data = heavyCache.get(key) ?? heavyCache.set(key, parking(area, at, slot, { minutes }));
    if (!data.spots.length) throw new HttpError(422, 'Tidak ada tepi jalan kecil yang terpetakan di sekitar titik ini');
    sendJson(req, res, 200, { minutes, ...data });
  });

  router.get('/api/areas/:id/tanam', async (req, res, { id }, q) => {
    const area = await areaOr404(id);
    const { a, b } = routeNodes(area, q);
    const alpha = parseNum(q, 'alpha', 3, 0, 10);
    const n = Math.round(parseNum(q, 'n', 5, 1, 20));
    const size = TREE_SIZES[q.get('size')] || TREE_SIZES.sedang;
    const slot = slotOf(area, parseTime(q.get('t')));
    const key = `tanam|${area.id}|${area.version}|${a.node}|${b.node}|${alpha}|${n}|${size.r}|${slot.ymd}|${slot.minutes}`;
    const data = heavyCache.get(key) ?? heavyCache.set(key, (() => {
      const r = route(area, a.node, b.node, slot, alpha);
      if (!r) throw new HttpError(422, 'Rute tidak ditemukan');
      return plantTrees(area, r.shadiest.edges, slot.ymd, { n, size });
    })());
    sendJson(req, res, 200, data);
  });

  router.get('/api/areas/:id/temu', async (req, res, { id }, q) => {
    const area = await areaOr404(id);
    const { a, b } = routeNodes(area, q);
    const slot = slotOf(area, parseTime(q.get('t')));
    const r = meetingPoint(area, a.node, b.node, slot);
    if (!r) throw new HttpError(422, 'Kedua titik tidak terhubung jalan kaki');
    const leg = ({ edges, path, ...l }) => ({ ...l, minutes: round(l.minutes), shadePct: round(l.shadePct), sunMinutes: round(l.sunMinutes) });
    const side = (s) => ({ at: s.at, street: streetNear(area, s.at), a: leg(s.a), b: leg(s.b), poi: s.poi ?? null, worstSun: round(s.worstSun) });
    sendJson(req, res, 200, { sun: sunJson(r.sun), same: r.same, best: side(r.best), middle: side(r.middle) });
  });

  // ------------------------------------------------------------- hujan

  const forecastFor = async (area) => {
    try {
      return await weather.forecast(area.meta.center);
    } catch {
      throw new HttpError(503, 'Prakiraan cuaca sedang tidak bisa diambil. Coba lagi beberapa menit lagi.');
    }
  };
  const weatherAt = (fc, date) => {
    const s = slotAt(fc.slots, date.valueOf());
    if (!s) throw new HttpError(422, 'Prakiraan hujan hanya tersedia sampai 7 hari ke depan');
    return s;
  };

  router.get('/api/areas/:id/cuaca', async (req, res, { id }) => {
    const area = await areaOr404(id);
    const [fc, alerts] = await Promise.all([forecastFor(area), weather.alerts(area.meta.center)]);
    // di hosting awan, CDN menyimpan jawaban ini supaya sumber cuaca gratisnya tidak terbebani
    sendJson(req, res, 200, { updatedAt: fc.updatedAt, stale: fc.stale, slots: fc.slots, alerts }, { 'Cache-Control': 'public, max-age=60, s-maxage=240' });
  });

  router.get('/api/areas/:id/hujan', async (req, res, { id }, q) => {
    const area = await areaOr404(id);
    const s = weatherAt(await forecastFor(area), parseTime(q.get('t')));
    const { cover, pct } = coverAt(area, s);
    sendJson(req, res, 200, { weather: s, networkCoverPct: round(pct), cover: Array.from(cover, (v) => Math.round(v * 100)) });
  });

  router.get('/api/areas/:id/hujan/rute', async (req, res, { id }, q) => {
    const area = await areaOr404(id);
    const { a, b } = routeNodes(area, q);
    const date = parseTime(q.get('t'));
    const [fc, reports] = await Promise.all([forecastFor(area), db.listReports(id)]);
    const s = weatherAt(fc, date);
    // jam berangkat dibandingkan sampai pukul 23.00 waktu setempat
    const tz = area.meta.tzOffset * 3_600_000, until = Math.floor((date.valueOf() + tz) / 86_400_000) * 86_400_000 + 23 * 3_600_000 - tz;
    const r = rainRoute(area, a.node, b.node, s, fc.slots, reports, { at: date.valueOf(), until });
    if (!r) throw new HttpError(422, 'Rute tidak ditemukan');
    const { path, cover, ...out } = r;
    sendJson(req, res, 200, { t: date.toISOString(), weather: s, ...out });
  });

  router.get('/api/areas/:id/berteduh', async (req, res, { id }, q) => {
    const area = await areaOr404(id);
    const at = parseLngLat(q.get('at'), 'at');
    if (!area.contains(at)) throw new HttpError(422, 'Titik berada di luar area kajian');
    const n = area.nearestNode(at);
    if (!n) throw new HttpError(422, 'Tidak ada jalan yang cukup dekat');
    sendJson(req, res, 200, { at, places: nearestRefuge(area, n.node, await db.listReports(id)) });
  });

  // ------------------------------------------------------------- laporan warga

  router.get('/api/areas/:id/reports', async (req, res, { id }) => {
    await areaOr404(id);
    sendJson(req, res, 200, { reports: (await db.listReports(id)).filter(fresh) });
  });

  router.post('/api/areas/:id/reports', async (req, res, { id }) => {
    const area = await areaOr404(id);
    const author = db.anonymize(clientIp(req));
    if (!writeLimit(author) || (await db.recentCount(author)) >= 20) throw new HttpError(429, 'Terlalu banyak laporan. Coba lagi nanti.');
    const body = await readJsonBody(req);
    const kind = String(body.kind || '');
    if (!REPORT_KINDS[kind]) throw new HttpError(400, 'Jenis laporan tidak dikenal', { allowed: Object.keys(REPORT_KINDS) });
    const lng = Number(body.lng), lat = Number(body.lat);
    if (!Number.isFinite(lng) || !Number.isFinite(lat) || !area.contains([lng, lat], 0)) throw new HttpError(422, 'Lokasi di luar area kajian');
    const size = kind === 'pohon' ? (TREE_SIZES[body.size] ? body.size : 'sedang') : null;
    const note = String(body.note ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 280);
    const report = await db.addReport({ area: id, kind, size, lng: round(lng, 6), lat: round(lat, 6), note, author });
    if (SHADE_KINDS.has(kind)) await refreshCommunity(area, true);
    logger.info?.(`[laporan] ${id} ${kind} #${report.id}`);
    sendJson(req, res, 201, { report, affectsShade: SHADE_KINDS.has(kind) });
  });

  router.post('/api/reports/:id/confirm', async (req, res, { id }) => {
    const author = db.anonymize(clientIp(req));
    if (!writeLimit(author)) throw new HttpError(429, 'Terlalu banyak permintaan');
    const report = await db.getReport(Number(id));
    if (!report) throw new HttpError(404, 'Laporan tidak ditemukan');
    sendJson(req, res, 200, { id: report.id, confirms: await db.confirm(report.id, author) });
  });

  // ------------------------------------------------------------- dispatcher

  return async function handle(req, res) {
    const t0 = performance.now();
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      res.writeHead(400).end();
      return;
    }
    const { pathname } = url;
    try {
      if (pathname.startsWith('/api/')) {
        if (!apiLimit(clientIp(req))) throw new HttpError(429, 'Terlalu banyak permintaan');
        const m = router.match(req.method, pathname);
        if (!m) throw new HttpError(404, 'Endpoint tidak ditemukan');
        if (m.notAllowed) throw new HttpError(405, 'Metode tidak diizinkan');
        await m.handler(req, res, m.params, url.searchParams);
      } else if (req.method === 'GET' || req.method === 'HEAD') {
        const served = PAGES[pathname]
          ? await serveStatic(req, res, PUBLIC, PAGES[pathname])
          : pathname.startsWith('/shared/')
            ? await serveStatic(req, res, SHARED, pathname.slice('/shared/'.length))
            : await serveStatic(req, res, PUBLIC, decodeURIComponent(pathname));
        if (!served) {
          res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
          res.end(req.method === 'HEAD' ? undefined : notFoundPage);
        }
      } else {
        throw new HttpError(405, 'Metode tidak diizinkan');
      }
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) logger.error?.(err);
      if (!res.headersSent) sendJson(req, res, status, { error: status === 500 ? 'Kesalahan server' : err.message, details: err.details });
      else res.end();
    } finally {
      if (pathname.startsWith('/api/') && process.env.NODE_ENV !== 'test') {
        logger.info?.(`${req.method} ${pathname} ${res.statusCode} ${(performance.now() - t0).toFixed(1)}ms`);
      }
    }
  };
}
