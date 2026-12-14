// Panel hasil rute: kalimat kesimpulan, perbandingan dua rute, pemandu sisi
// trotoar, dan profil harian.

import { fmtDistance, fmtDuration, fmtPct, escapeHtml } from '../lib/format.js';
import { renderProfile, profileInsights } from './profile.js';
import { renderGuide } from './everyday.js';
import { compassLabel } from '/shared/solar.js';

const SHADE_COLORS = { 0: 'var(--sun)', 0.25: 'var(--sun-2)', 0.5: 'var(--mid)', 0.75: 'var(--shade-2)', 1: 'var(--shade)' };

function segLength(coords) {
  let s = 0;
  for (let i = 1; i < coords.length; i++) {
    const [x1, y1] = coords[i - 1], [x2, y2] = coords[i];
    const kx = Math.cos((y1 * Math.PI) / 180);
    s += Math.hypot((x2 - x1) * kx, y2 - y1);
  }
  return s;
}

/** Pita linear: urutan terik/teduh sepanjang perjalanan, dari A ke B. */
export function routeStrip(route) {
  const lens = route.segments.map((s) => segLength(s.coords));
  const total = lens.reduce((a, b) => a + b, 0) || 1;
  return `<div class="strip" role="img" aria-label="Urutan terik dan teduh sepanjang rute">${route.segments
    .map((s, i) => `<span style="width:${((100 * lens[i]) / total).toFixed(2)}%;background:${SHADE_COLORS[s.shade]}"></span>`)
    .join('')}</div>`;
}

function column(kind, r, title) {
  return `
    <div class="compare__col" data-route="${kind}" tabindex="0" role="button" aria-label="Sorot ${title.toLowerCase()} di peta">
      <div class="compare__big" title="Bagian rute yang teduh">${fmtPct(r.shadePct)}</div>
      <div>
        <div class="compare__name">${title}<span class="compare__key ${kind === 'fastest' ? 'compare__key--fast' : ''}"></span></div>
        <div class="compare__meta">${fmtDistance(r.distance)}, ${fmtDuration(r.minutes)}, <span class="${r.sunMinutes > 5 ? 'sun-text' : ''}">terik ${fmtDuration(r.sunMinutes)}</span></div>
      </div>
      ${routeStrip(r)}
    </div>`;
}

function verdict(res) {
  const { fastest: f, shadiest: s } = res;
  if (res.sun.altitude <= 2) return 'Matahari sudah terbenam, jadi <em>semua rute sama teduhnya</em>. Ini yang tercepat.';
  if (res.same) {
    return f.shadePct >= 60
      ? `Rute tercepat <em>sekaligus paling teduh</em> di jam ini.`
      : 'Tidak ada jalan lain yang lebih teduh. Rute tercepat tetap pilihan terbaik di jam ini.';
  }
  const extra = s.distance - f.distance;
  const extraTxt = extra <= 15 ? 'Hampir tanpa memutar' : `Dengan memutar ${fmtDistance(extra)}`;
  return `${extraTxt}, waktumu di bawah terik turun dari <b>${fmtDuration(f.sunMinutes)}</b> jadi <em>${fmtDuration(s.sunMinutes)}</em>.`;
}

/** Aturan praktis memilih sisi trotoar dari posisi matahari saat ini. */
function sidewalkTip(sun) {
  if (sun.altitude <= 2) return null;
  if (sun.altitude > 75) return { warn: true, text: 'Matahari hampir tegak lurus, jadi bayangan gedung sangat pendek. Cari kanopi, pohon, atau jalur beratap.' };
  return { text: `Patokan jam ini kalau tersesat: ambil trotoar di sisi <b>${compassLabel(sun.azimuth)}</b> jalan, karena bayangan gedungnya jatuh ke sana.` };
}

export function renderRoute(el, res, { nowMinutes, onPickTime, onFocus, onStep, onWalk, onGpx }) {
  const tips = [sidewalkTip(res.sun), ...profileInsights(res.profile, nowMinutes)].filter(Boolean);
  const via = res.shadiest.via.length ? `<p class="via">Lewat ${res.shadiest.via.map(escapeHtml).join(', ')}</p>` : '';
  const snapWarn = Math.max(res.snapped.fromDistance, res.snapped.toDistance) > 60
    ? '<p class="via">Titik digeser ke jalan terdekat yang terpetakan.</p>' : '';
  el.innerHTML = `
    <p class="verdict">${verdict(res)}</p>
    <div class="compare">
      ${column('shadiest', res.shadiest, res.same ? 'Tercepat dan terteduh' : 'Terteduh')}
      ${res.same ? '' : column('fastest', res.fastest, 'Tercepat')}
    </div>
    <div class="route-cta">
      <button type="button" class="btn btn--sun" data-act="walk">Tonton dua orang menjalaninya</button>
      <button type="button" class="btn btn--ghost" data-act="gpx" title="Unduh rute untuk jam tangan atau aplikasi peta lain">GPX</button>
    </div>
    ${via}${snapWarn}
    <section class="block" id="guide"></section>
    <section class="block">
      <h3>Kapan sebaiknya berangkat?</h3>
      <div id="profile"></div>
      <ul class="tips">${tips.map((t) => `<li class="${t.warn ? 'warn' : ''}">${t.text}</li>`).join('')}</ul>
    </section>`;

  if (res.guide?.steps.length && res.sun.altitude > 2) renderGuide(el.querySelector('#guide'), res.guide, { onPick: onStep });
  else el.querySelector('#guide').remove();
  if (res.same) el.querySelector('[data-act=walk]').textContent = 'Tonton simulasi jalannya';
  el.querySelector('[data-act=walk]').addEventListener('click', onWalk);
  el.querySelector('[data-act=gpx]').addEventListener('click', onGpx);
  renderProfile(el.querySelector('#profile'), res.profile, nowMinutes, { onPick: onPickTime, same: res.same });
  el.querySelectorAll('.compare__col').forEach((col) => {
    const act = () => {
      el.querySelectorAll('.compare__col').forEach((c) => c.classList.toggle('is-focus', c === col));
      onFocus?.(col.dataset.route);
    };
    col.addEventListener('click', act);
    col.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), act()));
  });
}

export function renderRouteEmpty(el, { hasFrom, examples, onExample }) {
  el.innerHTML = `
    <div class="empty">
      <h3>${hasFrom ? 'Sekarang pilih tujuannya' : 'Mau jalan dari mana?'}</h3>
      <p>Ketik alamat asal dan tujuan di atas, atau klik peta. Geser jamnya, dan bayangan serta rutenya ikut berubah.${examples?.length ? ' Atau coba rute contoh:' : ''}</p>
      ${examples?.length ? `<div class="try">${examples.map((x, i) => `<button type="button" class="btn btn--ghost" data-ex="${i}">${escapeHtml(x.label)}</button>`).join('')}</div>` : ''}
    </div>`;
  el.querySelectorAll('[data-ex]').forEach((b) => b.addEventListener('click', () => onExample(examples[+b.dataset.ex])));
}

export function renderRouteLoading(el) {
  el.innerHTML = `
    <p class="verdict skeleton">Menghitung rute paling teduh di jam ini…</p>
    <div class="compare"><div class="skeleton" style="height:84px"></div><div class="skeleton" style="height:84px"></div></div>`;
}
