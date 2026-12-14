// Dari atribut OSM → rupa bangunan.
//
// `classify`   : tag + nama + ukuran → jenis (dipakai pipeline server)
// `appearance` : jenis + tag warna/atap → palet, gaya fasad, dan bentuk atap
//
// Sumber warna selalu dicatat supaya UI bisa jujur:
//   'tag'      warna/material tertulis di OpenStreetMap
//   'kurasi'   bangunan dikenal, rupanya disusun manual (LANDMARKS)
//   'perkiraan' dipilih dari palet jenis bangunan, stabil per lokasi

export const KINDS = {
  rumah: 'Rumah', ruko: 'Ruko / toko', kantor: 'Kantor', kaca: 'Menara kaca', apartemen: 'Apartemen',
  hotel: 'Hotel', mal: 'Pusat belanja', publik: 'Sekolah / layanan publik', heritage: 'Bangunan lama',
  masjid: 'Masjid', gereja: 'Gereja', gudang: 'Gudang / parkir', stasiun: 'Stasiun / terminal',
  atap: 'Atap / kanopi', konstruksi: 'Dalam konstruksi', pendopo: 'Pendopo / bangsal',
};

const RX = {
  masjid: /\b(masjid|mesjid|musholl?a|mushalla|langgar|surau|mosque)\b/i,
  gereja: /\b(gereja|katedral|gpib|hkbp|church|cathedral)\b/i,
  pendopo: /\b(pendopo|bangsal|siti hinggil|keraton|kraton|joglo)\b/i,
  stasiun: /\b(stasiun|terminal|halte|transport hub|station)\b/i,
  hotel: /\b(hotel|losmen|homestay|guest ?house|inn|suites?|reddoorz|oyo|penginapan|wisma tamu)\b/i,
  apartemen: /\b(apart(e)?ment?s?|apartemen|residences?|residential|rusun\w*|kos|condominium|lofts?)\b/i,
  mal: /\b(mall?|plaza (malioboro|indonesia)|shopping|supermarket|pasar|thamrin city|teras malioboro|grand yogya|matahari|ramayana)\b/i,
  publik: /\b(sekolah|sd|sdn|smp|smpn|sma|sman|smk|tk|paud|universitas|akademi|kampus|puskesmas|rumah sakit|rs|klinik|kantor (pos|lurah|kelurahan|camat|polisi|pelayanan)|polsek|polres|dinas|balai|museum|perpustakaan|library|kementerian|dprd)\b/i,
  kantor: /\b(menara|tower|gedung|wisma|graha|bank|bri|bca|bni|mandiri|kantor|office|building|centre|center|plaza)\b/i,
};

/** @returns kode jenis (kunci KINDS) */
export function classify(tags = {}, { name = tags.name || '', h = 6, area = 100 } = {}) {
  const b = tags.building || 'yes';
  if (['roof', 'carport'].includes(b)) return 'atap';
  if (b === 'construction') return 'konstruksi';
  if (b === 'mosque' || tags.religion === 'muslim' || RX.masjid.test(name)) return 'masjid';
  if (['church', 'cathedral', 'chapel'].includes(b) || tags.religion === 'christian' || RX.gereja.test(name)) return 'gereja';
  if (RX.pendopo.test(name)) return 'pendopo';
  if (['train_station', 'bus_station', 'transportation'].includes(b) || RX.stasiun.test(name)) return 'stasiun';
  if (tags.historic || tags.heritage) return 'heritage';
  if (b === 'hotel' || /hotel|hostel|guest_house/.test(tags.tourism || '')) return 'hotel';
  if (['apartments', 'dormitory', 'residential'].includes(b) && (h > 12 || b !== 'residential')) return h > 9 ? 'apartemen' : 'rumah';
  if (['warehouse', 'industrial', 'hangar', 'parking', 'power_substation', 'garage', 'garages'].includes(b) || tags.amenity === 'parking') return 'gudang';
  if (b === 'mall' || tags.shop === 'mall' || tags.amenity === 'marketplace' || (['retail', 'supermarket'].includes(b) && area > 1200)) return 'mal';
  if (['school', 'kindergarten', 'university', 'hospital', 'clinic', 'government', 'government_office', 'civic', 'public', 'village_office', 'community_group_office', 'embassy'].includes(b)
    || /school|college|university|hospital|clinic|library|townhall|police|post_office|kindergarten|community_centre|arts_centre/.test(tags.amenity || '')) return h > 45 ? 'kantor' : 'publik';
  if (b === 'house' || b === 'detached' || b === 'terrace') return 'rumah';
  if (RX.hotel.test(name)) return 'hotel';
  if (RX.apartemen.test(name) && h > 9) return 'apartemen';
  if (RX.mal.test(name) && area > 500) return 'mal';
  if (RX.publik.test(name)) return 'publik';
  if (h >= 70) return 'kaca';
  if (b === 'office' || tags.office || b === 'bank' || tags.amenity === 'bank' || RX.kantor.test(name)) return 'kantor';
  if (h >= 24) return 'kantor';
  if (b === 'commercial' || b === 'retail' || b === 'kiosk' || tags.shop || /restaurant|cafe|fast_food/.test(tags.amenity || '')) return 'ruko';
  if (name) return 'ruko';
  if (area > 2200) return 'gudang';
  if (area > 420) return 'ruko';
  return 'rumah';
}

const ROOF_SHAPES = { hipped: 'h', 'half-hipped': 'h', gabled: 'g', gambrel: 'g', pyramidal: 'p', mansard: 'm', flat: 'f', skillion: 'f', round: 'm', dome: 'd' };
const ROOF_MATS = { tile: 't', roof_tiles: 't', tin: 's', metal: 's', asbestos: 'a', concrete: 'c' };
const NAMED = { white: '#f2f1ec', red: '#b5402f', brown: '#8a5f43', grey: '#9a9c9d', gray: '#9a9c9d', yellow: '#e8c34f', green: '#5c9a78', blue: '#4e7fae', cream: '#efe4c8', beige: '#e3d6bb', orange: '#dd8542', black: '#2a2d30', pink: '#dfa8a4' };
const MATERIAL = { glass: '#7d9fb3', brick: '#b06a4b', concrete: '#b9b8b1', wood: '#9c7450' };

export function parseColour(v) {
  if (!v) return null;
  const s = String(v).split(/[;,]/)[0].trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return '#' + [...s.slice(1)].map((c) => c + c).join('');
  return NAMED[s] || null;
}

/** Atribut rupa yang disimpan pipeline per bangunan (hanya yang benar-benar ada). */
export function lookTags(tags, { h, area }) {
  const out = { k: classify(tags, { h, area }) };
  const wall = parseColour(tags['building:colour'] || tags.colour) || MATERIAL[tags['building:material'] || tags.material];
  if (wall) out.wc = wall;
  if (tags['building:material'] === 'glass') out.k = h > 24 ? 'kaca' : 'kantor';
  const rs = ROOF_SHAPES[tags['roof:shape']];
  if (rs) out.rs = rs;
  const rm = ROOF_MATS[tags['building:roof'] || tags['roof:material']];
  if (rm) out.rm = rm;
  const rc = parseColour(tags['roof:colour']);
  if (rc) out.rc = rc;
  const rh = parseFloat(tags['roof:height']);
  if (rh > 0 && rh < 15) out.rh = rh;
  return out;
}

// ---------------------------------------------------------------- palet

/** Gaya fasad: indeks ini dibaca langsung oleh shader (city-layer.js). */
export const STYLE = { rumah: 0, ruko: 1, kantor: 2, kaca: 3, apartemen: 4, hotel: 5, mal: 6, publik: 7, heritage: 8, masjid: 9, gudang: 10, konstruksi: 11, stasiun: 12, gereja: 8, pendopo: 8, atap: 10 };

// Cat tembok yang umum di kota-kota Indonesia: putih & krem mendominasi,
// diselingi hijau tosca, biru muda, kuning, dan merah muda kampung.
const WALLS = {
  rumah: ['#f1ede2', '#ece3cf', '#f5f3ee', '#e6dcc6', '#efe0bd', '#dfe6dc', '#a9cfc2', '#b9d3dd', '#f0cf8e', '#e9bfa6', '#d9d6cd', '#c9c3b4', '#8fc0b0', '#ecd9d0'],
  ruko: ['#f2eee4', '#e8dcc2', '#dcd8cf', '#f4e3b4', '#c5d8d4', '#e7c3a0', '#cfd6dc', '#f0efe9', '#d8a78c', '#b7c9b4'],
  kantor: ['#d8d4c9', '#c8c6bf', '#e6e1d5', '#b9b3a6', '#d2bfa6', '#c3cbd0', '#e9e7e1', '#a99f90'],
  kaca: ['#6f93a8', '#5d8297', '#7ea3ad', '#4f7186', '#8aa7a5', '#6a7f93', '#97a9ac', '#57808a', '#83705c', '#3f5b70'],
  apartemen: ['#ece7db', '#e2d3bb', '#dcdedd', '#f0ebe0', '#d9c2a3', '#cfd8d9', '#e8dccb'],
  hotel: ['#eadcc3', '#e0cdaf', '#f0e9dc', '#d7b998', '#cfc8bc', '#e9d2b0'],
  mal: ['#e9e3d6', '#d9cdb9', '#f0ebe2', '#d0cfca', '#e2c9a7'],
  publik: ['#f3f0e7', '#e9e4d2', '#dfe8dd', '#f4e9c9', '#d5e2e6'],
  heritage: ['#f5f2e9', '#f1ead8', '#ece2cb', '#f7f5ef', '#e9dcc0'],
  masjid: ['#f6f4ec', '#e7efe4', '#f2ead2', '#dcebe3'],
  gereja: ['#f4f2ea', '#e4e0d6', '#eee6d6'],
  pendopo: ['#efe7d0', '#dfe6d2', '#f2ecdb'],
  gudang: ['#c9ccca', '#b7c0c2', '#d6d2c6', '#a9b3ad'],
  stasiun: ['#eceae3', '#d9dedf', '#f1e7cb'],
  atap: ['#b9c2c4', '#9fb0b4', '#c9c4b7'],
  konstruksi: ['#b4b1a9', '#a8a59c'],
};
const ACCENTS = {
  ruko: ['#d8342b', '#1f66b0', '#f2b01e', '#1c8a5a', '#e8691d', '#5b3b8c', '#0f8f8c', '#c2185b'],
  apartemen: ['#c8643c', '#4f7f96', '#8a9a5b', '#d39b3e', '#6d6a66', '#a5523f'],
  kaca: ['#dfe5e6', '#c7cfd2', '#b8ab95', '#8f9aa0', '#eceeee'],
  heritage: ['#3f6f55', '#5b4532', '#2f5d66', '#7a3b2c'],
  masjid: ['#1f8a5b', '#2a8f86', '#c79a32', '#2f6fa3'],
  default: ['#7c8a8f', '#a5523f', '#5d7d6a', '#b58a4a', '#54708a'],
};
const ROOF = {
  t: ['#c98162', '#bb7253', '#d19372', '#ab6a50', '#c68f78', '#a3715d', '#be8466', '#b59a87'], // genteng tanah liat
  s: ['#9fb0b8', '#7f97a3', '#b3bcbd', '#6f8d86', '#a8534a', '#5f7f9b'],            // seng / spandek
  a: ['#b1aea6', '#a09d95', '#bdb8ac'],                                            // asbes
  c: ['#bcbab2', '#aeada6', '#c8c5bc', '#a3a49f'],                                  // dak beton
};
const DOMES = ['#2f8f63', '#d1a53a', '#e9ecea', '#2d7c93', '#46a07a'];

// Bangunan yang dikenal luas. Warna disusun dari pengetahuan umum, bukan
// survei lapangan — karena itu UI menandainya sebagai "kurasi".
export const LANDMARKS = [
  [/^wisma 46$/i, { style: 'kaca', wall: '#4b7fb0', accent: '#f4f5f3', crown: 'pena' }],
  [/^menara bca$/i, { style: 'kaca', wall: '#4d86a6', accent: '#e9eeee', crown: 'mundur' }],
  [/^menara astra$/i, { style: 'kaca', wall: '#86a6b8', accent: '#dfe7ea', crown: 'miring' }],
  [/^autograph tower$/i, { style: 'kaca', wall: '#5f7f92', accent: '#cdd5d8', crown: 'mundur' }],
  [/^luminary tower$/i, { style: 'kaca', wall: '#6e8fa0', accent: '#dbe1e2', crown: 'miring' }],
  [/^uob plaza/i, { style: 'kaca', wall: '#557386', accent: '#c9d2d6' }],
  [/^sinarmas msig/i, { style: 'kaca', wall: '#7fa4b4', accent: '#e8eded', crown: 'miring' }],
  [/^sahid sudirman centre$/i, { style: 'kaca', wall: '#3f6d8f', accent: '#b9c8d0', crown: 'mundur' }],
  [/^the plaza$/i, { style: 'kaca', wall: '#3d566a', accent: '#a9b8c0' }],
  [/^indofood tower$/i, { style: 'kaca', wall: '#3c6f9e', accent: '#dfe6e8' }],
  [/^international financial centre/i, { style: 'kaca', wall: '#86a7b3', accent: '#eef1ef' }],
  [/^(millenium centennial|menara batavia|tcc batavia|batavia tower)/i, { style: 'kaca', wall: '#4f8794', accent: '#d8dedd' }],
  [/^landmark tower/i, { style: 'kantor', wall: '#9a6f55', accent: '#5f4636' }],
  [/^grand hyatt/i, { style: 'hotel', wall: '#d9b99b', accent: '#7a98a5' }],
  [/^hotel indonesia kempinski/i, { style: 'hotel', wall: '#f3f2ed', accent: '#54819b' }],
  [/^wisma nusantara$/i, { style: 'kantor', wall: '#d5cbb6', accent: '#6f7f86' }],
  [/^menara da vinci$/i, { style: 'heritage', wall: '#ecdfc2', accent: '#a98f63', crown: 'mundur' }],
  [/^(grand indonesia|plaza indonesia)/i, { style: 'mal', wall: '#e6dac4', accent: '#a97e4b' }],
  [/shangri-la/i, { style: 'hotel', wall: '#e9dcc2', accent: '#9b8460' }],
  [/^(gedung merdeka|museum konferensi)/i, { style: 'heritage', wall: '#f6f4ec', accent: '#6f7c80', roof: 'c', shape: 'f' }],
  [/^masjid raya bandung/i, { style: 'masjid', wall: '#f3efe2', accent: '#b9935a', dome: '#d6dbd8' }],
  [/^gedung denis/i, { style: 'heritage', wall: '#f7f6f1', accent: '#7f8a8e', roof: 'c', shape: 'f' }],
  [/savoy homann/i, { style: 'heritage', wall: '#f4ecd8', accent: '#93836a', roof: 'c', shape: 'f' }],
  [/^(balai kota bandung|gedung pakuan)/i, { style: 'heritage', wall: '#f8f7f2', accent: '#5f6f62', roof: 't' }],
  [/^gereja katedral santo petrus/i, { style: 'heritage', wall: '#f1efe8', accent: '#5f6a70', roof: 's' }],
  [/^gedung swarha/i, { style: 'heritage', wall: '#cfc9bb', accent: '#746b5d', roof: 'c', shape: 'f' }],
  [/^stasiun (tugu )?yogyakarta|^stasiun tugu/i, { style: 'heritage', wall: '#f7f1dc', accent: '#c99a37', roof: 's' }],
  [/vredeburg/i, { style: 'heritage', wall: '#f5f3ea', accent: '#3f7a58', roof: 't' }],
  [/^(kantor pos besar|de javasche|bank indonesia$)/i, { style: 'heritage', wall: '#f3e9cf', accent: '#7b6443', roof: 't' }],
  [/^(wisma negara|kantor istana)/i, { style: 'heritage', wall: '#f8f7f3', accent: '#6b7c72', roof: 't' }],
  [/bringharjo|beringharjo/i, { style: 'mal', wall: '#efe5c9', accent: '#3f7f63' }],
  [/^malioboro mall/i, { style: 'mal', wall: '#ecdcc0', accent: '#b4513a' }],
  [/^(bangsal|pemerintah provinsi daerah istimewa)/i, { style: 'heritage', wall: '#efeacf', accent: '#2f6b4d', roof: 't' }],
];

const fract = (v) => v - Math.floor(v);
export const hash = (a, b = 0) => fract(Math.sin(a * 127.1 + b * 311.7) * 43758.5453);
const pick = (list, r) => list[Math.min(list.length - 1, Math.floor(r * list.length))];

/**
 * @param b    { h, n?, k?, wc?, rs?, rm?, rc?, rh? }
 * @param geo  { area, width, seed } luas tapak (m²), lebar sisi pendek (m), benih 0..1
 */
export function appearance(b, { area, width, seed }) {
  const r = (i) => hash(seed * 917.3, i);
  const kind = b.k || classify({}, { name: b.n || '', h: b.h, area });
  const lm = b.n ? LANDMARKS.find(([re]) => re.test(b.n))?.[1] : null;
  const styleKey = lm?.style || kind;
  const wall = b.wc || lm?.wall || pick(WALLS[kind] || WALLS.ruko, r(1));
  const accent = lm?.accent || pick(ACCENTS[styleKey] || ACCENTS.default, r(2));

  // --- atap: tag → tipologi
  let shape = b.rs || lm?.shape;
  if (!shape) {
    if (kind === 'pendopo') shape = 'j';
    else if (kind === 'atap' || b.h > 20 || area > 2600) shape = 'f';
    else if (kind === 'rumah') shape = r(3) < 0.62 ? 'h' : r(3) < 0.9 ? 'g' : 'f';
    else if (kind === 'ruko') shape = r(3) < 0.42 ? 'f' : r(3) < 0.8 ? 'h' : 'g';
    else if (['heritage', 'publik', 'stasiun'].includes(kind) || styleKey === 'heritage') shape = r(3) < 0.75 ? 'h' : 'g';
    else if (kind === 'gereja') shape = 'g';
    else if (kind === 'gudang') shape = area < 1600 ? 'g' : 'f';
    else shape = 'f';
  }
  let mat = b.rm || lm?.roof;
  if (!mat || (mat === 't' && shape === 'f')) {
    if (shape === 'f') mat = kind === 'atap' || kind === 'gudang' ? 's' : 'c';
    else if (kind === 'gudang' || kind === 'stasiun') mat = 's';
    else if (kind === 'rumah' || kind === 'ruko') mat = r(4) < 0.74 ? 't' : r(4) < 0.9 ? 's' : 'a';
    else mat = 't';
  }
  const pitched = 'hgpmj'.includes(shape);
  const rise = pitched ? Math.min(b.rh || Math.max(1.1, width * (kind === 'gereja' ? 0.5 : mat === 's' ? 0.16 : 0.29)), b.h * (shape === 'j' ? 0.68 : 0.5), 8) : 0;

  let crown = lm?.crown;
  if (!crown && b.h > 95 && ['kaca', 'kantor', 'apartemen', 'hotel'].includes(kind)) crown = r(5) < 0.4 ? 'mundur' : r(5) < 0.55 ? 'miring' : null;

  return {
    kind, style: STYLE[styleKey], wall, accent,
    roof: { shape, mat, rise, color: b.rc || pick(ROOF[mat], r(6)) },
    dome: kind === 'masjid' ? lm?.dome || pick(DOMES, r(7)) : null,
    crown,
    source: b.wc ? 'tag' : lm ? 'kurasi' : 'perkiraan',
    roofTagged: !!(b.rs || b.rm || b.rc),
  };
}
