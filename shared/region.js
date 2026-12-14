// Wilayah Indonesia: batas kotak, zona waktu, dan grid sel jelajah.

/** Kotak pembatas daratan & perairan Indonesia (dengan sedikit margin). */
export const INDONESIA_BBOX = [94.7, -11.2, 141.2, 6.3];

export const inIndonesia = ([lng, lat]) =>
  lng >= INDONESIA_BBOX[0] && lng <= INDONESIA_BBOX[2] && lat >= INDONESIA_BBOX[1] && lat <= INDONESIA_BBOX[3];

/**
 * Zona waktu dari bujur (pendekatan batas administratif):
 *   WIB  UTC+7 — Sumatra, Jawa, Kalimantan Barat & Tengah
 *   WITA UTC+8 — Bali, Nusa Tenggara, Kalimantan Selatan/Timur/Utara, Sulawesi
 *   WIT  UTC+9 — Maluku & Papua
 * Batas sebenarnya mengikuti provinsi; di sekitar garis batas hasilnya bisa meleset satu jam.
 */
export function timezoneOf([lng, lat]) {
  if (lng >= 126) return { tzOffset: 9, tzLabel: 'WIT' };
  // Kalimantan Tengah (WIB) menjorok sampai ±115,8°BT di utara Banjarmasin
  if (lng >= 114.4 && !(lng < 115.8 && lat > -2.6 && lat < 0.8)) return { tzOffset: 8, tzLabel: 'WITA' };
  return { tzOffset: 7, tzLabel: 'WIB' };
}

/** Ukuran sel jelajah: ±1,3 km × 1,3 km. Titik di sel yang sama memakai cache yang sama. */
export const CELL_DEG = 0.012;

export function cellOf([lng, lat]) {
  const cx = Math.round(lng / CELL_DEG);
  const cy = Math.round(lat / CELL_DEG);
  const lng0 = cx * CELL_DEG, lat0 = cy * CELL_DEG;
  const h = CELL_DEG / 2 + 0.0005;
  const r = (v) => Math.round(v * 1e5) / 1e5;
  return {
    id: `x${cy < 0 ? 's' : 'n'}${Math.abs(cy)}${cx < 0 ? 'w' : 'e'}${Math.abs(cx)}`,
    center: [r(lng0), r(lat0)],
    bbox: [r(lng0 - h), r(lat0 - h), r(lng0 + h), r(lat0 + h)],
  };
}

// Area memanjang untuk dua titik (A & B) yang tidak muat di satu sel. Tepinya
// dibulatkan ke kisi ±330 m supaya pasangan titik yang mirip memakai cache yang sama.
const SPAN_DEG = 0.003;
const SPAN_PAD = 0.003; // ruang untuk memutar di sekitar kedua titik
const SPAN_MIN = 4, SPAN_MAX = 13;
/** Jarak lurus A–B terjauh yang masih dianggap jalan kaki. */
export const MAX_WALK_M = 3000;

export const metersBetween = (a, b) => Math.hypot((a[0] - b[0]) * 111_320 * Math.cos((a[1] * Math.PI) / 180), (a[1] - b[1]) * 110_574);

function spanCell(x0, y0, w, h) {
  const r = (v) => Math.round(v * 1e5) / 1e5;
  return {
    id: `z${y0 < 0 ? 's' : 'n'}${Math.abs(y0)}${x0 < 0 ? 'w' : 'e'}${Math.abs(x0)}-${w}x${h}`,
    center: [r((x0 + w / 2) * SPAN_DEG), r((y0 + h / 2) * SPAN_DEG)],
    bbox: [r(x0 * SPAN_DEG), r(y0 * SPAN_DEG), r((x0 + w) * SPAN_DEG), r((y0 + h) * SPAN_DEG)],
  };
}

/** Area yang memuat kedua titik, atau null bila terlalu jauh untuk berjalan kaki. */
export function spanOf(a, b) {
  if (metersBetween(a, b) > MAX_WALK_M) return null;
  const axis = (p, q) => {
    let lo = Math.floor((Math.min(p, q) - SPAN_PAD) / SPAN_DEG), hi = Math.ceil((Math.max(p, q) + SPAN_PAD) / SPAN_DEG);
    while (hi - lo < SPAN_MIN) (hi - lo) % 2 ? lo-- : hi++;
    return [lo, hi - lo];
  };
  const [x, w] = axis(a[0], b[0]), [y, h] = axis(a[1], b[1]);
  return spanCell(x, y, w, h);
}

const SPAN_ID = /^z([ns])(\d{1,5})([we])(\d{1,6})-(\d{1,2})x(\d{1,2})$/;
const okSpan = (m) => m && [+m[5], +m[6]].every((v) => v >= SPAN_MIN && v <= SPAN_MAX);

export const isCellId = (id) => /^x[ns]\d{1,4}[we]\d{1,5}$/.test(id) || !!okSpan(SPAN_ID.exec(id));

export function cellFromId(id) {
  const z = SPAN_ID.exec(id);
  if (z) return okSpan(z) ? spanCell((z[3] === 'w' ? -1 : 1) * +z[4], (z[1] === 's' ? -1 : 1) * +z[2], +z[5], +z[6]) : null;
  const m = /^x([ns])(\d+)([we])(\d+)$/.exec(id);
  if (!m) return null;
  const cy = (m[1] === 's' ? -1 : 1) * +m[2];
  const cx = (m[3] === 'w' ? -1 : 1) * +m[4];
  return cellOf([cx * CELL_DEG, cy * CELL_DEG]);
}
