// Atmosfer peta yang mengikuti matahari sungguhan:
//   • cahaya 3D (MapLibre light) datang dari azimut & ketinggian matahari,
//     sehingga sisi gedung yang menghadap matahari benar-benar terang
//   • langit & kabut (MapLibre sky) berganti warna: fajar, siang, senja, malam
//   • lapisan warna di atas peta (CSS var) untuk suasana golden hour / malam

const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (t) => Math.max(0, Math.min(1, t));
const hex = (c) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
const mix = (a, b, t) => a.map((v, i) => lerp(v, b[i], clamp01(t)));
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

// Titik kunci menurut ketinggian matahari (derajat). `sun` = warna × kekuatan
// cahaya langsung (linier) untuk lapisan kota 3D; `night` menyalakan jendela.
const KEYS = [
  { alt: -12, sky: '#101d3d', horizon: '#2c4066', light: '#7d8fc4', li: 0.18, tint: [34, 46, 92, 0.5], sun: [0.05, 0.07, 0.14], night: 1 },
  { alt: -3, sky: '#2d4374', horizon: '#d98a78', light: '#b39ad0', li: 0.25, tint: [74, 70, 124, 0.34], sun: [0.12, 0.1, 0.16], night: 0.9 },
  { alt: 3, sky: '#6f9fce', horizon: '#ffb27a', light: '#ffd2a8', li: 0.4, tint: [255, 178, 118, 0.16], sun: [1.0, 0.5, 0.22], night: 0.35 },
  { alt: 14, sky: '#83bbe3', horizon: '#ffe1b8', light: '#ffeacc', li: 0.5, tint: [255, 222, 170, 0.07], sun: [1.22, 0.86, 0.5], night: 0 },
  { alt: 35, sky: '#7cc0ea', horizon: '#e9f3f2', light: '#fff6e6', li: 0.55, tint: [255, 255, 255, 0], sun: [1.15, 1.0, 0.8], night: 0 },
  { alt: 90, sky: '#74bdec', horizon: '#eff6f4', light: '#ffffff', li: 0.6, tint: [255, 255, 255, 0], sun: [1.12, 1.04, 0.9], night: 0 },
];

export function atmosphereAt(altitude) {
  let i = 0;
  while (i < KEYS.length - 2 && altitude > KEYS[i + 1].alt) i++;
  const a = KEYS[i], b = KEYS[i + 1];
  const t = clamp01((altitude - a.alt) / (b.alt - a.alt));
  const tint = a.tint.map((v, k) => lerp(v, b.tint[k], t));
  return {
    sky: hex(mix(rgb(a.sky), rgb(b.sky), t)),
    horizon: hex(mix(rgb(a.horizon), rgb(b.horizon), t)),
    light: hex(mix(rgb(a.light), rgb(b.light), t)),
    intensity: lerp(a.li, b.li, t),
    tint: `rgba(${tint.slice(0, 3).map(Math.round).join(',')},${tint[3].toFixed(3)})`,
    isNight: altitude < -2,
    sun: a.sun.map((v, k) => lerp(v, b.sun[k], t)),
    night: lerp(a.night, b.night, t),
  };
}

/** Mendung: cahaya langsung meredup (bayangan ikut pudar), langit dan kabut mengelabu. */
export function overcast(a, cloud, rate) {
  const c = clamp01(cloud / 100) * 0.75 + clamp01(rate / 8) * 0.25, dark = a.night > 0.3 ? 0.45 : 1;
  const grey = [142, 158, 166].map((v) => v * dark), haze = [190, 201, 203].map((v) => v * dark);
  return {
    ...a,
    sky: hex(mix(rgb(a.sky), grey, c)),
    horizon: hex(mix(rgb(a.horizon), haze, c)),
    sun: a.sun.map((v) => v * (1 - 0.72 * c)),
    tint: a.isNight ? a.tint : `rgba(150,172,184,${(0.34 * c).toFixed(3)})`,
  };
}

/**
 * @param sun { altitude, azimuth } derajat (azimut kompas)
 * @param tintEl elemen yang menampung lapisan warna (opsional)
 */
export function applyAtmosphere(map, sun, tintEl, a = atmosphereAt(sun.altitude)) {
  // polar: 0° = tepat di atas; dibatasi agar dinding gedung tetap terbaca
  const polar = Math.max(8, Math.min(85, 90 - Math.max(sun.altitude, 4)));
  map.setLight({ anchor: 'map', position: [1.5, sun.azimuth, polar], color: a.light, intensity: a.intensity });
  if (typeof map.setSky === 'function') {
    try {
      map.setSky({
        'sky-color': a.sky,
        'horizon-color': a.horizon,
        'fog-color': a.horizon,
        'sky-horizon-blend': 0.6,
        'horizon-fog-blend': 0.7,
        'fog-ground-blend': 0.8,
        'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 12, 0.6, 16, 0.25],
      });
    } catch { /* versi MapLibre tanpa sky */ }
  }
  if (tintEl) {
    tintEl.style.setProperty('--tint', a.tint);
    tintEl.classList.toggle('is-night', a.isNight);
  }
  return a;
}
