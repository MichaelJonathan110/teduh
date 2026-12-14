// Gaya peta: basemap vektor OpenFreeMap dibuat monokrom & hangat, lalu lapisan
// analisis Teduh di atasnya. Warna diambil dari token CSS supaya konsisten.

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export const COLORS = {
  get paper() { return css('--paper'); },
  get ink() { return css('--ink'); },
  get sun() { return css('--sun'); },
  get sun2() { return css('--sun-2'); },
  get shade() { return css('--shade'); },
  get shade2() { return css('--shade-2'); },
  get leaf() { return css('--leaf'); },
};

const STYLE_URL = 'https://tiles.openfreemap.org/styles/positron';

/** Style vektor yang sangat minim: dipakai bila basemap luar tidak bisa dimuat (offline). */
const FALLBACK_STYLE = () => ({
  version: 8,
  sources: {},
  layers: [{ id: 'paper', type: 'background', paint: { 'background-color': COLORS.paper } }],
});

/**
 * Basemap OpenFreeMap (vektor, tanpa API key) yang dicat ulang ke palet Teduh.
 * Mengembalikan { style, beforeId } — lapisan analisis disisipkan di bawah label.
 */
export async function loadBaseStyle() {
  let style;
  try {
    const res = await fetch(STYLE_URL, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) throw new Error(res.status);
    style = await res.json();
  } catch {
    return { style: FALLBACK_STYLE(), beforeId: undefined };
  }
  const paint = {
    background: { 'background-color': '#e3e6df' },
    park: { 'fill-color': '#bcd9a6', 'fill-opacity': 0.9 },
    landcover_wood: { 'fill-color': '#a9cf98', 'fill-opacity': 0.85 },
    water: { 'fill-color': '#8fc9dc' },
    waterway: { 'line-color': '#8fc9dc' },
    landuse_residential: { 'fill-color': '#e8e6da', 'fill-opacity': 0.7 },
  };
  style.layers = style.layers
    .filter((l) => l.id !== 'building' && !l.id.startsWith('highway-shield') && l.id !== 'road_shield_us')
    .map((l) => {
      if (paint[l.id]) l.paint = { ...l.paint, ...paint[l.id] };
      if (l.type === 'symbol' && l.paint) {
        l.paint = { ...l.paint, 'text-color': '#33504e', 'text-halo-color': '#f3f6f1', 'text-halo-width': 1.5 };
      }
      if (/^highway_(minor|path|major_inner|major_subtle)/.test(l.id)) l.paint = { ...l.paint, 'line-color': '#c9ceca' };
      if (/casing/.test(l.id)) l.paint = { ...l.paint, 'line-color': '#f7f8f4' };
      return l;
    });
  const beforeId = style.layers.find((l) => l.type === 'symbol')?.id;
  return { style, beforeId };
}

/** Topeng di luar area kajian: dunia dikurangi bbox, diberi warna kertas. */
export function maskFeature([w, s, e, n]) {
  return {
    type: 'Feature',
    properties: {},
    geometry: {
      type: 'Polygon',
      coordinates: [
        [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]],
        [[w, s], [w, n], [e, n], [e, s], [w, s]],
      ],
    },
  };
}

/** Terik → teduh: oranye, kuning, netral, tosca, tosca tua. Aman untuk buta warna merah-hijau. */
export const RAMP = [[0, '#f4511e'], [30, '#ffab2e'], [55, '#d8dcb4'], [80, '#2fa392'], [100, '#07544f']];

/** Warna ruas jalan menurut % teduh (0 = terik penuh, 100 = teduh penuh). */
export const shadeRamp = () => [
  'interpolate', ['linear'], ['get', 's'],
  -1, '#a9b2ad',
  ...RAMP.flat(),
];

/** Kena hujan (biru) ke terlindung (kuning). */
export const coverRamp = () => ['interpolate', ['linear'], ['get', 's'], -1, '#a9b2ad', 0, '#1f6fb2', 25, '#7fb0d6', 50, '#d5dcd6', 75, '#ffd35c', 100, '#f2a900'];

export const BUILDING_QUALITY = { t: '#166e62', l: '#68aa8c', n: '#f6b83c', e: '#bec4be' };
export const QUALITY_LABEL = { t: 'Tinggi dari tag', l: 'Dari jumlah lantai', n: 'Imputasi tetangga', e: 'Estimasi tipologi' };

export const EMPTY = { type: 'FeatureCollection', features: [] };

export function addAreaLayers(map, { beforeId, withEdges = true, city = null } = {}) {
  const empty = EMPTY;
  for (const id of ['mask', 'shadows', 'buildings', 'trees', 'edges', 'pois', 'reports', 'route-fast', 'route-shady']) {
    map.addSource(id, { type: 'geojson', data: empty, tolerance: 0.2 });
  }

  map.addLayer({
    id: 'shadows', type: 'fill', source: 'shadows',
    paint: { 'fill-color': '#0b3a4a', 'fill-opacity': 0.3, 'fill-antialias': false },
  }, beforeId);

  if (withEdges) {
    map.addLayer({
      id: 'edges', type: 'line', source: 'edges',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': shadeRamp(),
        'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 14, ['match', ['get', 'k'], ['P', 'S'], 2.2, 1.2], 18, ['match', ['get', 'k'], ['P', 'S'], 9, 5]],
        'line-opacity': ['interpolate', ['linear'], ['zoom'], 13, 0.55, 16, 0.9],
      },
    }, beforeId);
  }

  map.addLayer({
    id: 'trees', type: 'circle', source: 'trees',
    ...(city ? { maxzoom: 13.7 } : {}),
    paint: {
      'circle-color': COLORS.leaf,
      'circle-opacity': 0.75,
      'circle-radius': ['interpolate', ['exponential', 2], ['zoom'], 14, 1.2, 18, ['*', ['get', 'r'], 2.6]],
      'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 15, 0, 17, 1],
      'circle-stroke-color': 'rgba(255,255,255,0.7)',
    },
  }, beforeId);

  // Topeng di atas jalan/pohon, di bawah gedung: membingkai area kajian.
  map.addLayer({ id: 'mask', type: 'fill', source: 'mask', paint: { 'fill-color': '#e9ede7', 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 12.5, 0.5, 14.2, 0.22] } }, beforeId);

  // Gedung digambar oleh CityLayer (WebGL). Lapisan ekstrusi ini tetap ada,
  // tak terlihat, sebagai sasaran klik/hover — dan cadangan bila WebGL2 gagal.
  map.addLayer({
    id: 'buildings', type: 'fill-extrusion', source: 'buildings',
    paint: {
      'fill-extrusion-color': ['interpolate', ['linear'], ['get', 'h'], 0, '#ece6d8', 20, '#d9d6cc', 60, '#a9bcc4', 150, '#7f9fb0'],
      'fill-extrusion-height': ['get', 'h'],
      'fill-extrusion-opacity': city ? 0 : 1,
    },
  });
  if (city) {
    try {
      map.addLayer(city);
    } catch (err) {
      console.warn('Lapisan kota 3D tidak tersedia, memakai ekstrusi polos.', err);
      map.setPaintProperty('buildings', 'fill-extrusion-opacity', 1);
      city = null;
    }
  }
  // Batas kawasan analisis di atas gedung: kota 3D berlanjut di luarnya, tetapi rute tidak.
  map.addLayer({
    id: 'mask-edge', type: 'line', source: 'mask', minzoom: 12,
    paint: { 'line-color': COLORS.ink, 'line-width': 2, 'line-dasharray': [3, 2.5], 'line-opacity': 0.6 },
  });
  return city;
}

/** Lapisan analisis tambahan: jangkauan teduh, lensa langit (isovist), pemindaian, tempat. */
export function addAnalysisLayers(map, { beforeId } = {}) {
  for (const id of ['reach', 'isovist', 'scan', 'places', 'lens']) map.addSource(id, { type: 'geojson', data: EMPTY });

  map.addLayer({
    id: 'isovist-fill', type: 'fill', source: 'isovist',
    paint: { 'fill-color': '#ffc928', 'fill-opacity': 0.22 },
  }, beforeId);
  map.addLayer({
    id: 'isovist-line', type: 'line', source: 'isovist',
    paint: { 'line-color': '#0d2b2c', 'line-width': 1.4, 'line-dasharray': [2, 2] },
  }, beforeId);

  map.addLayer({
    id: 'reach-glow', type: 'line', source: 'reach',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    filter: ['<=', ['get', 'd'], 0],
    paint: {
      'line-color': ['interpolate', ['linear'], ['get', 'sun'], 0, '#2fa392', 75, '#2fa392', 76, '#ffab2e', 250, '#f4511e'],
      'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 14, 6, 18, 22],
      'line-opacity': 0.18, 'line-blur': 4,
    },
  }, beforeId);
  map.addLayer({
    id: 'reach', type: 'line', source: 'reach',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    filter: ['<=', ['get', 'd'], 0],
    paint: {
      'line-color': ['interpolate', ['linear'], ['get', 'sun'], 0, '#07544f', 75, '#2fa392', 76, '#ffab2e', 250, '#f4511e'],
      'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 14, 2.4, 18, 8],
    },
  }, beforeId);

  map.addLayer({
    id: 'scan-fill', type: 'fill', source: 'scan',
    paint: { 'fill-color': COLORS.sun, 'fill-opacity': 0.06 },
  });
  map.addLayer({
    id: 'scan-line', type: 'line', source: 'scan',
    paint: { 'line-color': COLORS.sun, 'line-width': 2, 'line-dasharray': [2, 2] },
  });

  map.addLayer({
    id: 'places', type: 'circle', source: 'places',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, ['case', ['get', 'featured'], 5, 3.5], 12, ['case', ['get', 'featured'], 9, 7]],
      'circle-color': ['case', ['get', 'featured'], '#ffc928', '#ffffff'],
      'circle-stroke-color': COLORS.ink,
      'circle-stroke-width': 2,
      'circle-opacity': ['case', ['get', 'current'], 0, 1],
      'circle-stroke-opacity': ['case', ['get', 'current'], 0, 1],
    },
  });
  map.addLayer({
    id: 'places-label', type: 'symbol', source: 'places', minzoom: 4.5,
    filter: ['!', ['get', 'current']],
    layout: {
      'text-field': ['get', 'label'], 'text-size': 11.5, 'text-offset': [0, 1.3], 'text-anchor': 'top',
      'text-font': ['Noto Sans Regular'], 'text-optional': true,
    },
    paint: { 'text-color': COLORS.ink, 'text-halo-color': COLORS.paper, 'text-halo-width': 1.5 },
  });
}
