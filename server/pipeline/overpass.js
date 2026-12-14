// Klien Overpass API: beberapa mirror + backoff eksponensial,
// karena server publik sering penuh.

const MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

export function buildQuery([w, s, e, n]) {
  const bb = `${s},${w},${n},${e}`;
  return `[out:json][timeout:90];
(
  way["building"](${bb});
  relation["building"]["type"="multipolygon"](${bb});
  way["highway"](${bb});
  node["natural"="tree"](${bb});
  way["natural"="tree_row"](${bb});
  way["natural"="wood"](${bb});
  way["landuse"="forest"](${bb});
  node["amenity"~"^(shelter|drinking_water|bench)$"](${bb});
  node["highway"="bus_stop"](${bb});
);
out body geom;`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param bbox [w,s,e,n]
 * @param opts.attempts jumlah percobaan total (bergiliran antar-mirror)
 * @param opts.onAttempt callback(attempt, host) untuk pelaporan progres
 */
export async function fetchOverpass(bbox, { attempts = 6, onAttempt, timeoutMs = 120_000 } = {}) {
  const body = 'data=' + encodeURIComponent(buildQuery(bbox));
  let wait = 2000;
  let lastErr;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const url = MIRRORS[attempt % MIRRORS.length];
    onAttempt?.(attempt + 1, new URL(url).host);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'teduh-gis/1.0' },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (!Array.isArray(json.elements)) throw new Error('respon tanpa elements');
      json.fetchedAt = new Date().toISOString();
      json.mirror = new URL(url).host;
      return json;
    } catch (err) {
      lastErr = err;
      await sleep(wait);
      wait = Math.min(wait * 2, 20_000);
    }
  }
  throw new Error(`Overpass tidak merespons (${lastErr?.message || 'galat'})`);
}
