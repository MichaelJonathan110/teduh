// Alamat gaya Indonesia: "Jl. Pemuda No.12 RT 03/RW 05, Surabaya 60271".
// Dipakai server untuk memeringkat hasil geocoder, dan browser untuk mencari
// di antara nama jalan & gedung kawasan yang sedang terbuka.

const ABBR = [
  [/\b(jl|jln|jalan)\b\.?\s*/gi, 'Jalan '], [/\b(gg|gang)\b\.?\s*/gi, 'Gang '], [/\bkel\b\.\s*/gi, 'Kelurahan '],
  [/\bkec\b\.\s*/gi, 'Kecamatan '], [/\bkab\b\.\s*/gi, 'Kabupaten '], [/\bstsn?\b\.\s*/gi, 'Stasiun '],
  [/\bjend\b\.?\s*/gi, 'Jenderal '], [/\bsudriman\b/gi, 'Sudirman'],
];
const STOP = new Set(['jalan', 'gang', 'no', 'nomor', 'kota', 'kabupaten', 'kecamatan', 'kelurahan', 'di', 'dekat']);

export const tokens = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/).filter(Boolean);
const keyTokens = (s) => tokens(s).filter((t) => !STOP.has(t));

/** @returns { text, base, number, street } · base = alamat tanpa nomor rumah, RT/RW, dan kode pos */
export function parseAddress(q) {
  let s = ` ${String(q).trim()} `;
  for (const [re, to] of ABBR) s = s.replace(re, to);
  s = s.replace(/\brt\b\.?\s*\d+\s*[/,-]?\s*(rw\b\.?\s*\d+)?/gi, ' ').replace(/\brw\b\.?\s*\d+/gi, ' ').replace(/(?<=\s)\d{5}(?=\s*,|\s*$)/g, ' ');
  s = s.replace(/,\s*indonesia\s*$/i, ' ');
  let number = null;
  s = s.replace(/\b(?:no|nomor|kav|kavling)\b\.?\s*(\d+\s?[a-z]?)\b/i, (_, n) => { number = n; return ' '; });
  // "Jalan Tunjungan 65 Surabaya": angka tepat setelah nama jalan
  if (!number) s = s.replace(/^(\s*(?:Jalan|Gang)\s+[^,\d]+?)(?<!\bkm\.?)\s+(\d{1,4}[a-z]?)(?=\s|,)/i, (_, a, n) => { number = n; return a; });
  const base = s.replace(/\s+/g, ' ').replace(/\s*,[\s,]*/g, ', ').replace(/^[,\s]+|[,\s]+$/g, '');
  number = number ? number.replace(/\s/g, '').toUpperCase() : null;
  const street = /^(Jalan|Gang)\s/i.test(base);
  return { base, number, street, text: number ? base.replace(/^([^,]+)/, `$1 ${number}`) : base };
}

/** Koordinat yang ditempel, termasuk dari tautan Google Maps. @returns [lng, lat] | null */
export function parseCoords(q) {
  const m = /(-?\d{1,2}\.\d{3,})\s*[,; ]\s*(-?\d{2,3}\.\d{3,})/.exec(q);
  if (!m) return null;
  const lat = +m[1], lng = +m[2];
  return lat >= -11.5 && lat <= 6.5 && lng >= 94 && lng <= 142 ? [lng, lat] : null;
}

/** Bagian kata kunci yang ditemukan di teks (0..1); awalan kata dihitung karena pengguna masih mengetik. */
export function coverage(query, text) {
  const want = keyTokens(query), have = tokens(text);
  if (!want.length) return 0;
  return want.filter((w) => have.some((h) => h === w || (w.length > 1 && h.startsWith(w)))).length / want.length;
}

const km = (a, b) => Math.hypot((a[0] - b[0]) * 111.3 * Math.cos((a[1] * Math.PI) / 180), (a[1] - b[1]) * 110.6);

/**
 * Urutkan hasil geocoder menurut kecocokan alamat, bukan popularitas.
 * @param rows [{ name, street, number, area, type, lng, lat }]
 * @returns [{ name, label, type, precise, missing?, lng, lat }] · missing = nomor rumah yang tidak tercatat
 */
export function rankAddresses(rows, parsed, near, limit = 7) {
  const { base, number, street } = parsed;
  const scored = rows.map((r, i) => {
    const full = [r.name, r.street, r.number, r.area].filter(Boolean).join(' ');
    const cov = coverage(base, full);
    // jauh dari yang sedang dilihat hanya wajar bila kotanya ikut diketik
    const d = near ? km(near, [r.lng, r.lat]) : 0;
    const named = keyTokens(base).some((t) => t.length > 2 && tokens(r.area).includes(t) && !tokens(`${r.name || ''} ${r.street || ''}`).includes(t));
    const local = d < 25 || named;
    const hit = local && !!number && tokens(`${r.number || ''} ${/no/i.test(r.street || '') ? r.street : ''}`).includes(number.toLowerCase())
      && coverage(base.split(',')[0], `${r.street || ''} ${r.area || ''}`) >= 0.6;
    const isStreet = r.type === 'street';
    const own = coverage(base.split(',')[0], isStreet ? r.name : `${r.name || ''} ${r.street || ''}`);
    const score = cov * 10 + own * 4 + (hit ? 8 : 0) + (street && isStreet ? 4 : 0) - (named ? Math.min(2, d / 8) : Math.min(8, d / 8)) - i * 0.05;
    return { r, cov, hit, isStreet, local, score };
  }).filter((x) => x.cov >= 0.5 || (near == null && x.cov > 0)).sort((a, b) => b.score - a.score);
  // ada yang cocok di sekitar: jalan & gedung senama di kota lain hanya mengganggu
  const nearby = scored.some((x) => x.local && x.cov === 1);

  const out = [], anyHit = scored.some((x) => x.hit);
  for (const { r, hit, isStreet, local, cov } of scored) {
    if (nearby && !local && (isStreet || r.type === 'house')) continue;
    const at = [r.lng, r.lat];
    const address = r.street && !isStreet ? `${r.street}${r.number && !tokens(r.street).includes(String(r.number).toLowerCase()) ? ` ${r.number}` : ''}` : '';
    const name = hit && address ? address : r.name || address;
    if (!name) continue;
    // satu jalan terpecah menjadi banyak ruas di OSM: cukup satu yang terdekat
    if (out.some((o) => o.name.toLowerCase() === name.toLowerCase() && km([o.lng, o.lat], at) < (isStreet ? 4 : 0.15))) continue;
    const label = [hit && r.name !== name ? r.name : null, !hit && address !== name ? address : null, r.area].filter(Boolean).join(', ');
    const o = { name, label, type: r.type, precise: r.type === 'house' || isStreet, lng: r.lng, lat: r.lat };
    if (hit) o.exact = true;
    if (!local) o.far = true;
    if (cov === 1) o.full = true; // semua kata yang diketik cocok
    if (number && isStreet && !anyHit) o.missing = number;
    out.push(o);
    if (out.length >= limit) break;
  }
  return out;
}
