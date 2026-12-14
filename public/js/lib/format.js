import { toLocal } from '/shared/solar.js';

const nf1 = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1 });
const nf0 = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 });

export const fmtNum = (v, digits = 0) => (digits ? nf1 : nf0).format(v);

export function fmtDistance(m) {
  if (m >= 995) return `${nf1.format(m / 1000)} km`;
  return `${nf0.format(Math.round(m / 5) * 5)} m`;
}

export function fmtDuration(min) {
  if (min < 1) return '< 1 mnt';
  if (min < 60) return `${nf0.format(Math.round(min))} mnt`;
  return `${Math.floor(min / 60)} j ${Math.round(min % 60)} mnt`;
}

export const fmtPct = (v) => `${nf0.format(Math.round(v))}%`;

export function fmtClock(minutes) {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}.${String(m % 60).padStart(2, '0')}`;
}

export function fmtDateLong(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Intl.DateTimeFormat('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(Date.UTC(y, m - 1, d)));
}

export function fmtDateShort(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d)));
}

export const nowInTz = (tzOffset) => toLocal(new Date(), tzOffset);

export function relativeDays(ymd, todayYmd) {
  const diff = Math.round((Date.parse(ymd) - Date.parse(todayYmd)) / 86_400_000);
  if (diff === 0) return 'hari ini';
  if (diff === 1) return 'besok';
  if (diff > 0) return `${diff} hari lagi`;
  return `${-diff} hari lalu`;
}

export function timeAgo(iso) {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 60) return 'baru saja';
  if (s < 3600) return `${Math.floor(s / 60)} menit lalu`;
  if (s < 86400) return `${Math.floor(s / 3600)} jam lalu`;
  return `${Math.floor(s / 86400)} hari lalu`;
}

export const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
