// Geocoding berbasis OpenStreetMap.
//   • Photon untuk mencari alamat, karena memang dibuat untuk saran saat mengetik
//   • Nominatim untuk nama tempat dari koordinat, dan cadangan bila Photon gagal
// Keduanya layanan publik: permintaan diantre berjeda dan hasilnya di-cache.

import { LRU } from './lru.js';
import { parseAddress, rankAddresses } from '../../shared/address.js';
import { INDONESIA_BBOX } from '../../shared/region.js';

const PHOTON = 'https://photon.komoot.io/api/';

const BASE = 'https://nominatim.openstreetmap.org';
const UA = 'teduh-gis/1.0 (proyek SIG; peta rute pejalan kaki teduh)';

export function createGeocoder({ fetchImpl = fetch } = {}) {
  const cache = new LRU(500);

  // Antrean serial dengan jeda antar-permintaan.
  const queue = (gap, timeout) => {
    let chain = Promise.resolve(), last = 0;
    return (url) => {
      const run = chain.then(async () => {
        const wait = last + gap - Date.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        last = Date.now();
        const res = await fetchImpl(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'id' }, signal: AbortSignal.timeout(timeout) });
        if (!res.ok) throw new Error(`Geocoder HTTP ${res.status}`);
        return res.json();
      });
      chain = run.catch(() => {});
      return run;
    };
  };
  const throttled = queue(1100, 10_000);
  let photonDown = 0;
  const photonQueue = queue(250, 2500);

  async function photon(q, near, around = false) {
    const bbox = around ? [near[0] - 0.2, near[1] - 0.2, near[0] + 0.2, near[1] + 0.2].map((v) => v.toFixed(2)) : INDONESIA_BBOX;
    const p = new URLSearchParams({ q, limit: 12, bbox: bbox.join(',') });
    if (near) { p.set('lon', near[0].toFixed(2)); p.set('lat', near[1].toFixed(2)); }
    const { features = [] } = await photonQueue(`${PHOTON}?${p}`);
    return features.filter((f) => f.properties.countrycode === 'ID').map(({ properties: r, geometry }) => ({
      name: r.name, street: r.street, number: r.housenumber, type: r.type,
      area: [...new Set([r.district || r.locality, r.city || r.county, r.state].filter(Boolean))].join(', '),
      lng: geometry.coordinates[0], lat: geometry.coordinates[1],
    }));
  }

  const BROAD = /^(city|town|village|suburb|state|county|municipality|neighbourhood|quarter|hamlet|city_district|region|province|island|postcode)$/;
  async function nominatim(q, near) {
    const view = near ? `&viewbox=${near[0] - 0.15},${near[1] + 0.15},${near[0] + 0.15},${near[1] - 0.15}` : '';
    const rows = await throttled(`${BASE}/search?format=jsonv2&countrycodes=id&limit=10&addressdetails=1${view}&q=${encodeURIComponent(q)}`);
    return rows.map((r) => {
      const a = r.address || {}, kind = r.category === 'highway' && r.name && r.name === a.road ? 'road' : r.addresstype || r.type;
      return {
        name: r.name || a.road || r.display_name.split(',')[0], street: kind === 'road' ? undefined : a.road, number: a.house_number,
        type: kind === 'road' ? 'street' : BROAD.test(kind) ? kind : 'house',
        area: [...new Set([a.suburb || a.village || a.neighbourhood, a.city || a.town || a.county, a.state].filter(Boolean))].join(', '),
        lng: +r.lon, lat: +r.lat,
      };
    });
  }

  /** Cari alamat atau nama tempat. near = [lng, lat] yang sedang dilihat, agar hasil sekitar didahulukan. */
  async function search(q, { near = null } = {}) {
    const parsed = parseAddress(q);
    const key = `s:${parsed.text.toLowerCase()}@${near ? near.map((v) => v.toFixed(1)) : ''}`;
    const hit = cache.get(key);
    if (hit) return hit;
    let rows = null;
    if (Date.now() > photonDown) {
      try {
        // nomor rumah jarang tercatat: cari juga jalannya saja
        const ask = async (around) => (await Promise.all([...new Set([parsed.text, parsed.base])].map((t) => photon(t, near, around)))).flat();
        // sekitar yang dilihat dulu (±20 km): tempat populer di kota lain tidak boleh menutupinya
        rows = near ? await ask(true) : [];
        if (!rankAddresses(rows, parsed, near).some((r) => r.full)) rows = [...rows, ...(await ask(false))];
      } catch {
        rows = rows?.length ? rows : null;
        photonDown = Date.now() + 60_000; // sedang penuh: jangan membuat pengguna menunggu terus
      }
    }
    rows ??= await nominatim(parsed.base, near);
    return cache.set(key, rankAddresses(rows, parsed, near));
  }

  async function reverse([lng, lat]) {
    const key = `r:${lng.toFixed(3)},${lat.toFixed(3)}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const url = `${BASE}/reverse?format=jsonv2&zoom=16&addressdetails=1&lat=${lat}&lon=${lng}`;
    const r = await throttled(url);
    const a = r.address || {};
    const out = {
      name: a.suburb || a.village || a.neighbourhood || a.quarter || a.road || a.city_district || a.town || a.city || 'Lokasi tanpa nama',
      city: a.city || a.town || a.regency || a.county || a.municipality || a.state || 'Indonesia',
      province: a.state || '',
    };
    return cache.set(key, out);
  }

  return { search, reverse };
}
