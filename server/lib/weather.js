// Prakiraan hujan & peringatan dini.
//   • Open-Meteo: curah, peluang, awan, dan angin 7 hari ke depan (CC BY 4.0)
//   • BMKG: peringatan dini cuaca resmi beserta poligon wilayahnya
// Yang dikirim ke luar hanya titik yang dibulatkan ±5 km, tidak pernah letak pengguna.

import { LRU } from './lru.js';
import { pointInRing, bboxOf } from '../../shared/geo.js';
import { SLOT_MS } from '../../shared/rain.js';

const UA = 'teduh-gis/1.0 (proyek SIG; peta rute pejalan kaki teduh)';
const FRESH_MS = 15 * 60_000, STALE_MS = 6 * 3_600_000, ALERT_MS = 4 * 60_000;
const FEED = 'https://www.bmkg.go.id/alerts/nowcast/id';
const HOURLY = 'precipitation,precipitation_probability,weather_code,cloud_cover,temperature_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m';

/** Ubah jawaban Open-Meteo jadi slot 15 menit. Curah & peluang di sumbernya milik selang SEBELUM jamnya. */
export function toSlots({ hourly: h, minutely_15: m }) {
  const quarter = new Map((m?.time || []).map((t, i) => [t, m.precipitation[i]]));
  const at = new Map(h.time.map((t, i) => [t, i]));
  const slots = [];
  for (const t0 of h.time) {
    const i = at.get(t0), j = at.get(t0 + 3600);
    if (j === undefined || h.precipitation[j] == null) continue;
    for (let q = 0; q < 4; q++) {
      const s = t0 + q * 900, mm = quarter.get(s + 900);
      slots.push({
        t: s * 1000,
        p: h.precipitation_probability[j] ?? (h.precipitation[j] >= 0.1 ? 60 : 0),
        r: Math.round((mm != null ? mm * 4 : h.precipitation[j]) * 100) / 100,
        code: h.weather_code[j] ?? 0, cloud: h.cloud_cover[i] ?? 0, temp: h.temperature_2m[i] ?? null,
        wind: h.wind_speed_10m[i] ?? 0, dir: h.wind_direction_10m[i] ?? 0, gust: h.wind_gusts_10m[i] ?? 0,
      });
    }
  }
  return slots;
}

const tag = (xml, name) => xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1].trim() ?? '';
const plain = (s) => s.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');

/** Baca satu peringatan CAP 1.2 BMKG. */
export function parseCap(xml) {
  const rings = [...xml.matchAll(/<polygon>([^<]+)<\/polygon>/g)]
    .map(([, s]) => s.trim().split(/\s+/).map((p) => p.split(',').map(Number).reverse()))
    .filter((r) => r.length > 2 && r.every((p) => p.length === 2 && p.every(Number.isFinite)))
    .map((ring) => ({ ring, box: bboxOf(ring) }));
  const from = Date.parse(tag(xml, 'effective')), until = Date.parse(tag(xml, 'expires'));
  if (!rings.length || Number.isNaN(from) || Number.isNaN(until) || tag(xml, 'status') !== 'Actual' || tag(xml, 'msgType') === 'Cancel') return null;
  return { event: plain(tag(xml, 'event')), headline: plain(tag(xml, 'headline')), from, until, rings };
}

export function createWeather({ fetchImpl = fetch, now = Date.now, logger = console } = {}) {
  const cache = new LRU(400), pending = new Map();
  const get = async (url, timeout) => {
    const res = await fetchImpl(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(timeout) });
    if (!res.ok) throw new Error(`Cuaca HTTP ${res.status}`);
    return res;
  };

  /** @returns { slots, updatedAt, stale } untuk petak ±5 km yang memuat titik ini */
  async function forecast([lng, lat]) {
    const at = [lng, lat].map((v) => (Math.round(v * 20) / 20).toFixed(2));
    const key = at.join();
    const hit = cache.get(key);
    if (hit && now() - hit.updatedAt < FRESH_MS) return hit;
    if (!pending.has(key)) {
      pending.set(key, (async () => {
        const q = new URLSearchParams({
          latitude: at[1], longitude: at[0], timezone: 'GMT', timeformat: 'unixtime', wind_speed_unit: 'ms', past_days: 1, forecast_days: 8,
          hourly: HOURLY, minutely_15: 'precipitation',
        });
        const slots = toSlots(await (await get(`https://api.open-meteo.com/v1/forecast?${q}`, 9000)).json());
        if (!slots.length) throw new Error('Prakiraan kosong');
        return cache.set(key, { slots, updatedAt: now(), stale: false });
      })().finally(() => pending.delete(key)));
    }
    try {
      return await pending.get(key);
    } catch (err) {
      logger.warn?.(`[cuaca] ${err.message}`);
      if (hit && now() - hit.updatedAt < STALE_MS) return { ...hit, stale: true };
      throw err;
    }
  }

  let feed = { at: -Infinity, alerts: [] }, feedJob = null;
  const caps = new LRU(120);
  async function loadAlerts() {
    const xml = await (await get(FEED, 6000)).text();
    const links = [...new Set([...xml.matchAll(/<link>(https:\/\/www\.bmkg\.go\.id\/alerts\/nowcast\/id\/[A-Za-z0-9]+_alert\.xml)<\/link>/g)].map((m) => m[1]))].slice(0, 60);
    const got = await Promise.allSettled(links.map(async (url) => {
      if (!caps.get(url)) caps.set(url, { cap: parseCap(await (await get(url, 6000)).text()) });
      return caps.get(url).cap;
    }));
    return got.map((r) => r.value).filter(Boolean);
  }
  /** Peringatan BMKG yang wilayahnya memuat titik ini. null = layanan tak terjangkau. */
  async function alerts([lng, lat]) {
    if (now() - feed.at > ALERT_MS) {
      feedJob ??= loadAlerts()
        .then((list) => { feed = { at: now(), alerts: list, ok: true }; })
        .catch((err) => { logger.warn?.(`[bmkg] ${err.message}`); feed = { at: now() - ALERT_MS + 45_000, alerts: feed.alerts, ok: false }; })
        .finally(() => { feedJob = null; });
      await feedJob;
    }
    const list = feed.alerts
      .filter((a) => a.until > now() && a.rings.some(({ ring, box }) => lng >= box[0] && lng <= box[2] && lat >= box[1] && lat <= box[3] && pointInRing(lng, lat, ring)))
      .map(({ rings, ...a }) => a);
    return list.length || feed.ok ? list : null;
  }

  return { forecast, alerts };
}
