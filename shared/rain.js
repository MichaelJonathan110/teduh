// Model hujan, dipakai bersama oleh server dan browser.
//   keadaan   — kering / mungkin / hujan dari peluang dan laju prakiraan
//   cerita    — mulai jam berapa, reda jam berapa, jeda kering terdekat
//   miring    — angin memiringkan hujan, jadi sisi gedung yang membelakangi angin terlindung
//   basah     — air yang mengenai badan selama berjalan (bukan sekadar "hujan/tidak")

export const SLOT_MIN = 15;
export const SLOT_MS = SLOT_MIN * 60_000;

/** Kelas BMKG menurut laju hujan (mm/jam). */
const CLASSES = [
  [0.1, 'kering', 'Tidak hujan'], [1, 'gerimis', 'Gerimis'], [5, 'ringan', 'Hujan ringan'],
  [10, 'sedang', 'Hujan sedang'], [20, 'lebat', 'Hujan lebat'], [Infinity, 'ekstrem', 'Hujan sangat lebat'],
];
export function rainClass(rate) {
  const [, key, label] = CLASSES.find(([max]) => rate < max) || CLASSES.at(-1);
  return { key, label };
}

export const isThunder = (code) => code >= 95 && code <= 99;

/**
 * Keadaan satu slot. Peluang (p) dan laju (r) dipakai berdua: model sering
 * menulis 0,0 mm padahal peluang hujannya besar, dan sebaliknya.
 */
export function rainState({ p = 0, r = 0 }) {
  if (p >= 60 || (r >= 0.5 && p >= 40)) return 'hujan';
  if (p >= 30 || r >= 0.1) return 'mungkin';
  return 'kering';
}

/** Gabungkan slot berurutan jadi rentang hujan; jeda satu slot dianggap masih hujan. */
export function rainSpells(slots, min = 'mungkin') {
  const ok = (s) => { const k = rainState(s); return k === 'hujan' || (min === 'mungkin' && k === 'mungkin'); };
  const out = [];
  for (const s of slots) {
    if (!ok(s)) continue;
    const last = out.at(-1);
    if (last && s.t - last.end <= SLOT_MS) {
      last.end = s.t + SLOT_MS;
      last.p = Math.max(last.p, s.p); last.r = Math.max(last.r, s.r);
      last.mm += s.r * (SLOT_MIN / 60); last.thunder ||= isThunder(s.code);
    } else out.push({ start: s.t, end: s.t + SLOT_MS, p: s.p, r: s.r, mm: s.r * (SLOT_MIN / 60), thunder: isThunder(s.code) });
  }
  return out;
}

/**
 * Ringkasan dari satu waktu ke depan.
 * @returns { now, spell, dryUntil, wetUntil } — spell = rentang hujan yang sedang/akan terjadi
 */
export function rainStory(slots, at, horizonMs = 24 * 3_600_000) {
  const ahead = slots.filter((s) => s.t + SLOT_MS > at && s.t < at + horizonMs);
  if (!ahead.length) return null;
  const spells = rainSpells(ahead);
  const spell = spells[0] || null;
  const now = rainState(ahead[0]);
  return { now, spell, next: spells[1] || null, dryUntil: now === 'kering' ? spell?.start ?? null : at, wetUntil: now === 'kering' ? null : spell?.end ?? null };
}

/** Kecepatan jatuh tetes median (m/dtk): tetes Laws–Parsons, kecepatan Atlas. */
export function fallSpeed(rate) {
  const d = 1.238 * Math.max(rate, 0.3) ** 0.182;
  return Math.max(2, 9.65 - 10.3 * Math.exp(-0.6 * d));
}

const STREET_WIND = 0.5; // angin di antara gedung ± separuh angin 10 m di tempat terbuka

/** Kemiringan hujan dari tegak (derajat). wind = angin 10 m (m/dtk). */
export const rainTilt = (rate, wind) => (Math.atan2(STREET_WIND * wind, fallSpeed(rate)) * 180) / Math.PI;

/** Hujan miring diperlakukan seperti sinar dari arah datangnya angin. */
export const rainRay = (rate, wind, dir) => ({ altitude: 90 - rainTilt(rate, wind), azimuth: dir });

const TOP_M2 = 0.12, FRONT_M2 = 0.6, WALK_MS = 1.25;
/**
 * Air yang mengenai badan (ml) selama `seconds` di bawah hujan `rate` mm/jam:
 * jatuh dari atas (kepala & bahu) ditambah yang ditabrak badan dari depan.
 */
export function soak(rate, seconds, wind = 0) {
  if (rate <= 0) return 0;
  const flux = rate / 3600; // liter per m² per detik
  return 1000 * flux * seconds * (TOP_M2 + FRONT_M2 * ((WALK_MS + STREET_WIND * wind * 0.5) / fallSpeed(rate)));
}

/** Sisa air yang tetap mengenai badan dengan tiap perlengkapan. */
export const GEAR = {
  tanpa: { label: 'Tanpa alat', keep: 1 },
  payung: { label: 'Payung', keep: 0.3 },
  jas: { label: 'Jas hujan', keep: 0.08 },
};

const WET = [[15, 'Kering'], [80, 'Lembap'], [250, 'Basah'], [Infinity, 'Kuyup']];
export const wetLevel = (ml) => WET.findIndex(([max]) => ml < max);
export const wetLabel = (ml) => WET[wetLevel(ml)][1];
export const ifRate = (r) => Math.max(r, 2); // laju wajar "kalau hujannya benar turun"

/** Slot yang memuat waktu ini, atau null di luar jangkauan prakiraan. */
export function slotAt(slots, ms) {
  const i = Math.floor((ms - slots[0].t) / SLOT_MS);
  return slots[i]?.t <= ms && ms < slots[i].t + SLOT_MS ? slots[i] : slots.find((s) => s.t <= ms && ms < s.t + SLOT_MS) ?? null;
}
