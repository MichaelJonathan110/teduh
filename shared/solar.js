// Posisi matahari — dipakai server (analisis) dan browser (animasi bayangan).
//
// Rumus mengikuti algoritma astronomi ringkas dari "Astronomy Answers"
// (Strous) yang juga dipakai pustaka SunCalc. Akurasi ±0,3° — jauh lebih
// kecil daripada ketidakpastian tinggi bangunan, jadi memadai untuk bayangan.

const RAD = Math.PI / 180;
const DAY_MS = 86_400_000;
const J1970 = 2440588;
const J2000 = 2451545;
const OBLIQUITY = RAD * 23.4397;

const toDays = (date) => date.valueOf() / DAY_MS - 0.5 + J1970 - J2000;

function sunCoords(d) {
  const M = RAD * (357.5291 + 0.98560028 * d); // anomali rata-rata
  const C = RAD * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
  const L = M + C + RAD * 102.9372 + Math.PI; // bujur ekliptika
  return {
    dec: Math.asin(Math.sin(OBLIQUITY) * Math.sin(L)),
    ra: Math.atan2(Math.sin(L) * Math.cos(OBLIQUITY), Math.cos(L)),
  };
}

/**
 * @returns {{altitude:number, azimuth:number, declination:number}}
 *   altitude  : derajat di atas cakrawala (negatif = malam)
 *   azimuth   : arah kompas dari utara searah jarum jam (0 = utara, 90 = timur)
 *   declination: deklinasi matahari dalam derajat
 */
export function sunPosition(date, lat, lng) {
  const d = toDays(date);
  const { dec, ra } = sunCoords(d);
  const phi = RAD * lat;
  const H = RAD * (280.16 + 360.9856235 * d) - RAD * -lng - ra; // sudut jam
  const alt = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
  const azSouth = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi));
  const azimuth = ((azSouth / RAD + 180) % 360 + 360) % 360;
  return { altitude: alt / RAD, azimuth, declination: dec / RAD };
}

/** Bangun Date dari tanggal lokal "YYYY-MM-DD" + menit sejak tengah malam + offset zona (jam). */
export function localDate(ymd, minutes, tzOffset) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 0, 0) + (minutes - tzOffset * 60) * 60_000);
}

/** Kebalikan localDate: Date -> { ymd, minutes } dalam zona area. */
export function toLocal(date, tzOffset) {
  const shifted = new Date(date.valueOf() + tzOffset * 3_600_000);
  const ymd = shifted.toISOString().slice(0, 10);
  return { ymd, minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes() };
}

/**
 * Terbit, tengah hari matahari, dan terbenam (menit lokal) dengan pemindaian
 * per menit lalu interpolasi. Sederhana dan kebal terhadap kasus tepi.
 */
export function sunTimes(ymd, lat, lng, tzOffset) {
  let prev = null;
  let sunrise = null;
  let sunset = null;
  let noon = { minutes: 720, altitude: -90, azimuth: 0 };
  for (let m = 240; m <= 1260; m += 2) {
    const p = sunPosition(localDate(ymd, m, tzOffset), lat, lng);
    if (p.altitude > noon.altitude) noon = { minutes: m, altitude: p.altitude, azimuth: p.azimuth };
    if (prev) {
      const h = -0.833; // refraksi + jari-jari piringan matahari
      if (prev.altitude < h && p.altitude >= h) sunrise = m - 2 + (2 * (h - prev.altitude)) / (p.altitude - prev.altitude);
      if (prev.altitude >= h && p.altitude < h) sunset = m - 2 + (2 * (prev.altitude - h)) / (prev.altitude - p.altitude);
    }
    prev = p;
  }
  return { sunrise, sunset, noon };
}

/**
 * "Hari tanpa bayangan": hari ketika matahari tepat di zenit pada tengah hari,
 * yaitu saat deklinasi matahari sama dengan lintang lokasi. Hanya terjadi di
 * antara garis balik (±23,44°) — termasuk seluruh Indonesia, dua kali setahun.
 */
export function zeroShadowDays(year, lat, lng, tzOffset) {
  const days = [];
  let prevDiff = null;
  for (let doy = 0; doy < 366; doy++) {
    const date = new Date(Date.UTC(year, 0, 1 + doy));
    if (date.getUTCFullYear() !== year) break;
    const ymd = date.toISOString().slice(0, 10);
    const noonMinutes = 720 - (lng / 15 - tzOffset) * 60; // perkiraan tengah hari matahari
    const { declination } = sunPosition(localDate(ymd, noonMinutes, tzOffset), lat, lng);
    const diff = declination - lat;
    if (prevDiff !== null && Math.sign(diff) !== Math.sign(prevDiff)) {
      // pilih hari yang lebih dekat ke nol
      const pick = Math.abs(diff) < Math.abs(prevDiff) ? ymd : new Date(Date.UTC(year, 0, doy)).toISOString().slice(0, 10);
      const t = sunTimes(pick, lat, lng, tzOffset);
      days.push({ ymd: pick, noonMinutes: Math.round(t.noon.minutes) });
    }
    prevDiff = diff;
  }
  return days;
}

/** Arah kompas -> label Indonesia. */
export function compassLabel(deg) {
  const labels = ['utara', 'timur laut', 'timur', 'tenggara', 'selatan', 'barat daya', 'barat', 'barat laut'];
  return labels[Math.round(((deg % 360) + 360) % 360 / 45) % 8];
}

export const formatMinutes = (m) => {
  const mm = Math.round(m);
  return `${String(Math.floor(mm / 60)).padStart(2, '0')}.${String(mm % 60).padStart(2, '0')}`;
};
