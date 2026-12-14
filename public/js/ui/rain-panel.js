// Panel Hujan: kapan mulai & reda, seberapa basah, rute yang terlindung, dan
// tempat berteduh. Semua kalimat dibangun dari prakiraan yang sama dengan peta.

import { fmtClock, fmtDistance, fmtDuration, fmtNum, fmtPct, escapeHtml } from '../lib/format.js';
import { rainClass, rainState, rainSpells, rainStory, isThunder, GEAR, wetLabel, wetLevel, SLOT_MS } from '/shared/rain.js';
import { compassLabel } from '/shared/solar.js';

const H0 = 5, H1 = 24; // jam yang digambar
const HOUR = 3_600_000, DAY = 86_400_000;
const CLASS_STEP = { kering: 0, gerimis: 1, ringan: 2, sedang: 3, lebat: 4, ekstrem: 4 };

export const dayStart = (ymd, tz) => Date.parse(`${ymd}T00:00:00Z`) - tz * HOUR;
const clockOf = (ms, tz) => fmtClock(Math.round(ms / 60_000 + tz * 60));
const ymdOf = (ms, tz) => new Date(ms + tz * HOUR).toISOString().slice(0, 10);
const weekday = (ymd, style = 'long') => new Intl.DateTimeFormat('id-ID', { weekday: style, timeZone: 'UTC' }).format(new Date(`${ymd}T00:00:00Z`));
const when = (ms, tz, ref) => {
  const a = ymdOf(ms, tz), days = Math.round((Date.parse(a) - Date.parse(ymdOf(ref, tz))) / DAY);
  return `${clockOf(ms, tz)}${days === 1 ? ' besok' : days > 1 ? ` ${weekday(a)}` : ''}`;
};
const kindOf = (rate) => (rainClass(rate).key === 'kering' ? 'Hujan singkat' : rainClass(rate).label);

/** Enter/spasi berlaku seperti klik untuk elemen yang bertingkah sebagai tombol. */
const press = (el, fn) => {
  el.addEventListener('click', fn);
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    fn();
  });
};

/** Ringkasan satu jam dari empat slotnya. */
function hourly(slots, start) {
  const out = [];
  for (let h = H0; h < H1; h++) {
    const part = slots.filter((s) => s.t >= start + h * HOUR && s.t < start + (h + 1) * HOUR);
    if (part.length) out.push({ h, p: Math.max(...part.map((s) => s.p)), r: Math.max(...part.map((s) => s.r)), thunder: part.some((s) => isThunder(s.code)), temp: part[0].temp });
  }
  return out;
}

const peakOf = (slots, spell) => slots.filter((s) => s.t >= spell.start && s.t < spell.end).reduce((a, b) => (b.p * (b.r + 0.3) > a.p * (a.r + 0.3) ? b : a));

/** Kalimat utama untuk hari yang dilihat. */
export function headline(slots, { ymd, now, tz }) {
  if (ymd === ymdOf(now, tz)) {
    const st = rainStory(slots, now);
    if (!st) return null;
    if (!st.spell) return { title: 'Tidak ada tanda hujan', sub: 'Sampai 24 jam ke depan peluang hujannya di bawah 30%.' };
    const peak = peakOf(slots, st.spell), end = when(st.spell.end, tz, now), top = `${when(peak.t, tz, now)} (${peak.p}%)`;
    if (st.now === 'kering') return { title: `Kering sampai sekitar ${when(st.spell.start, tz, now)}`, sub: `Setelah itu ${kindOf(peak.r).toLowerCase()}, paling mungkin pukul ${top}. Reda kira-kira ${end}.` };
    const strong = st.now === 'mungkin' && rainSpells(slots.filter((s) => s.t >= now && s.t < st.spell.end), 'hujan')[0];
    if (strong) return { title: `Hujan mulai sekitar ${when(strong.start, tz, now)}`, sub: `Sebelum itu pun sudah bisa gerimis. Puncaknya ${kindOf(peak.r).toLowerCase()} pukul ${top}, reda kira-kira ${end}.` };
    return {
      title: `${st.now === 'hujan' ? 'Jam hujan' : 'Bisa hujan'} sampai sekitar ${end}`,
      sub: `Puncaknya ${kindOf(peak.r).toLowerCase()} pukul ${top}.${st.next ? ` Lalu bisa hujan lagi mulai ${when(st.next.start, tz, now)}.` : ''}`,
    };
  }
  const start = dayStart(ymd, tz);
  const day = slots.filter((s) => s.t >= start + H0 * HOUR && s.t < start + DAY);
  if (!day.length) return null;
  const spells = rainSpells(day), name = weekday(ymd);
  if (!spells.length) return { title: `${name} tampak kering`, sub: 'Sepanjang hari peluang hujannya di bawah 30%.' };
  const main = spells.reduce((a, b) => (b.p * (b.mm + 0.2) > a.p * (a.mm + 0.2) ? b : a)), peak = peakOf(day, main);
  return { title: `${name}, waspada ${clockOf(main.start, tz)} sampai ${clockOf(main.end, tz)}`, sub: `${kindOf(peak.r)}, paling mungkin pukul ${clockOf(peak.t, tz)} (${peak.p}%).` };
}

/** Rentang kering ≥ 1 jam pada jam orang beraktivitas. */
function dryWindows(slots, start, from) {
  const out = [];
  for (const s of slots) {
    if (s.t < start + H0 * HOUR || s.t + SLOT_MS <= from || s.t >= start + 23 * HOUR || rainState(s) !== 'kering') continue;
    const last = out.at(-1);
    if (last && last[1] === s.t) last[1] = s.t + SLOT_MS;
    else out.push([s.t, s.t + SLOT_MS]);
  }
  return out.filter(([a, b]) => b - a >= HOUR);
}

function chart(hours, { minutes, now, start }) {
  const W = 352, H = 138, L = 28, T = 14, B = 20, bw = (W - L) / (H1 - H0);
  const y = (p) => T + (1 - p / 100) * (H - T - B);
  const x = (h) => L + (h - H0) * bw;
  const bar = (o) => {
    const h = Math.max(2, (o.p / 100) * (H - T - B)), top = H - B - h, w = bw - 2, r = Math.min(4, h);
    const step = rainState(o) === 'kering' ? 0 : Math.max(1, CLASS_STEP[rainClass(o.r).key]);
    const bolt = o.thunder && o.p >= 30 ? `<path class="hujan__petir" d="M${x(o.h) + bw / 2 + 1.5},${top - 12}l-4,6h3l-1,5l4,-6h-3z"/>` : '';
    return `<path class="hujan__bar hujan__bar--${step}" d="M${x(o.h) + 1},${H - B}v${-(h - r)}q0,${-r} ${r},${-r}h${w - 2 * r}q${r},0 ${r},${r}v${h - r}z"/>${bolt}`;
  };
  const sel = L + (minutes / 60 - H0) * bw, nowH = Math.min(H1, (now - start) / HOUR);
  return `<svg class="hujan__svg" viewBox="0 0 ${W} ${H}" role="group" aria-label="Peluang hujan tiap jam">
    ${nowH > H0 ? `<rect class="hujan__past" x="${L}" y="${T}" width="${(nowH - H0) * bw}" height="${H - T - B}"/>` : ''}
    ${[0, 50, 100].map((p) => `<line class="hujan__grid" x1="${L}" x2="${W}" y1="${y(p)}" y2="${y(p)}"/><text x="${L - 5}" y="${y(p) + 3}" text-anchor="end">${p}%</text>`).join('')}
    ${hours.map(bar).join('')}
    <line class="hujan__now" x1="${sel}" x2="${sel}" y1="${T - 4}" y2="${H - B}"/>
    ${[6, 9, 12, 15, 18, 21].map((h) => `<text x="${x(h)}" y="${H - 5}" text-anchor="middle">${String(h).padStart(2, '0')}</text>`).join('')}
    ${hours.map((o) => `<rect class="hujan__hit" data-h="${o.h}" tabindex="0" role="button" aria-label="Pukul ${fmtClock(o.h * 60)}, peluang ${o.p}%, ${rainClass(o.r).label.toLowerCase()}" x="${x(o.h)}" y="0" width="${bw}" height="${H}"/>`).join('')}
  </svg>`;
}

export function renderForecast(el, { slots, alerts, updatedAt, stale, news }, { ymd, minutes, tz, now, onTime, onDay }) {
  const start = dayStart(ymd, tz), today = ymdOf(now, tz), hours = hourly(slots, start);
  const days = Array.from({ length: 7 }, (_, i) => ymdOf(now + i * DAY, tz)).map((d) => {
    const hs = hourly(slots, dayStart(d, tz)).filter((o) => d !== today || dayStart(d, tz) + (o.h + 1) * HOUR > now);
    return hs.length ? { d, p: Math.max(...hs.map((o) => o.p)) } : null;
  }).filter(Boolean);
  const head = headline(slots, { ymd, now, tz });
  const wins = dryWindows(slots, start, now);
  const atMs = start + minutes * 60_000, at = slots.find((s) => s.t <= atMs && atMs < s.t + SLOT_MS);
  const say = (s, m) => `Pukul ${fmtClock(m)}: <b>peluang ${s.p}%</b>${s.r >= 0.1 ? `, ${rainClass(s.r).label.toLowerCase()} ${fmtNum(s.r, 1)} mm/jam` : ''}${s.temp == null ? '' : `, ${Math.round(s.temp)}°C`}`;
  const nowLine = at ? `${say(at, minutes)}${at.wind >= 1 ? `, angin dari ${compassLabel(at.dir)}` : ''}` : 'Pilih jam pada grafik';
  const gaps = wins.length
    ? `<p class="jeda"><b>Jendela kering</b>${wins.slice(0, 4).map(([a, b]) => `<button type="button" data-m="${Math.round((Math.max(a, now) - start) / 60_000)}">${clockOf(Math.max(a, now), tz)}–${clockOf(b, tz)}</button>`).join('')}</p>`
    : `<p class="jeda"><b>Tidak ada jeda kering sejam penuh${ymd === today ? ' lagi hari ini' : ' di hari ini'}.</b></p>`;
  el.innerHTML = `
    ${(alerts || []).map((a) => `<div class="siaga" role="alert"><b>Peringatan dini BMKG: ${escapeHtml(a.event)}</b><span>${a.from > now ? `Mulai ${when(a.from, tz, now)}, berlaku` : 'Berlaku'} sampai ${when(a.until, tz, now)} di wilayah ini.</span></div>`).join('')}
    ${news ? `<p class="kabar">${news} warga melaporkan hujan di kawasan ini dalam satu jam terakhir.</p>` : ''}
    ${head ? `<h2>${head.title}</h2><p class="hujan__sub">${head.sub}</p>` : '<h2>Belum ada prakiraan untuk tanggal ini</h2><p class="hujan__sub">Prakiraan hujan tersedia sampai 7 hari ke depan. Pilih hari di bawah.</p>'}
    <div class="hari" role="group" aria-label="Pilih hari, dengan peluang hujan tertingginya">${days.map((d) => `<button type="button" data-d="${d.d}" aria-pressed="${d.d === ymd}"><span>${d.d === today ? 'Kini' : weekday(d.d, 'short')}</span><b>${d.p}%</b></button>`).join('')}</div>
    ${hours.length ? `${chart(hours, { minutes, now, start })}
    <p class="hujan__tip" aria-live="polite">${nowLine}</p>
    <div class="hujan__key"><span><i class="k1"></i>Gerimis</span><span><i class="k2"></i>Ringan</span><span><i class="k3"></i>Sedang</span><span><i class="k4"></i>Lebat</span></div>
    ${start + DAY > now ? gaps : ''}` : ''}
    ${stale ? `<p class="note">Sumber cuaca sedang tidak terjangkau. Ini prakiraan pukul ${clockOf(updatedAt, tz)}.</p>` : ''}`;
  el.querySelectorAll('[data-d]').forEach((b) => b.addEventListener('click', () => onDay(b.dataset.d)));
  el.querySelectorAll('[data-m]').forEach((b) => b.addEventListener('click', () => onTime(+b.dataset.m)));
  const tip = el.querySelector('.hujan__tip');
  el.querySelectorAll('.hujan__hit').forEach((r) => {
    const o = hours.find((x) => x.h === +r.dataset.h);
    const show = () => (tip.innerHTML = say(o, o.h * 60));
    r.addEventListener('pointerenter', show);
    r.addEventListener('focus', show);
    r.addEventListener('pointerleave', () => (tip.innerHTML = nowLine));
    press(r, () => onTime(o.h * 60));
  });
}

// ------------------------------------------------------------ rute

/** Saran jam berangkat: paling lambat supaya kering, atau jeda kering berikutnya. */
export function departureAdvice(departures, at, now) {
  const list = departures.filter((d) => d.t >= now - SLOT_MS / 2 && d.t >= at - SLOT_MS / 2);
  if (!list.length) return null;
  if (list[0].state === 'kering') {
    const wet = list.findIndex((d) => d.state !== 'kering');
    return wet < 0 ? { kind: 'free' } : { kind: 'latest', dep: list[wet - 1] };
  }
  const dry = list.find((d) => d.state === 'kering');
  if (dry) return { kind: 'wait', dep: dry };
  const risk = (d) => d.p * d.ifMl, best = list.reduce((a, b) => (risk(b) < risk(a) ? b : a));
  return risk(best) < 0.7 * risk(list[0]) ? { kind: 'least', dep: best } : { kind: 'stuck' };
}

const COVER_COLORS = { 0: 'var(--basah)', 0.25: 'var(--basah-2)', 0.5: 'var(--netral)', 0.75: 'var(--lindung-2)', 1: 'var(--lindung)' };
const lengthOf = (cs) => cs.slice(1).reduce((s, c, i) => s + Math.hypot((c[0] - cs[i][0]) * Math.cos((c[1] * Math.PI) / 180), c[1] - cs[i][1]), 0);
const strip = (r) => `<div class="strip" role="img" aria-label="Bagian rute yang terlindung dari hujan">${r.segments.map((s) => `<span style="flex:${(lengthOf(s.coords) * 1e5).toFixed(1)};background:${COVER_COLORS[s.shade]}"></span>`).join('')}</div>`;

function adviceHtml(advice, tz, start) {
  if (!advice) return '';
  const { kind, dep } = advice;
  const jump = () => `<button type="button" class="btn btn--sun btn--sm" data-m="${Math.round((dep.t - start) / 60_000)}">Lihat pukul ${clockOf(dep.t, tz)}</button>`;
  if (kind === 'free') return '<p>Sampai pukul 23.00 pun perjalanan ini tetap kering.</p>';
  if (kind === 'latest') return `<p>Paling lambat berangkat <b>${clockOf(dep.t, tz)}</b> supaya sampai sebelum hujan.</p>`;
  if (kind === 'wait') return `<p>Kalau bisa menunggu, berangkat <b>${clockOf(dep.t, tz)}</b> sudah kering.</p>${jump()}`;
  if (kind === 'least') return `<p>Tidak ada jeda kering lagi di hari itu. Risiko terkecil pukul <b>${clockOf(dep.t, tz)}</b>, peluang ${dep.p}%.</p>${jump()}`;
  return '<p>Menunggu tidak banyak membantu di hari itu, jadi bawa pelindung.</p>';
}

export function renderRainRoute(el, res, { tz, now, onTime, onFocus, onRefuge }) {
  const r = res.driest, fast = res.fastest, trip = r.trip, wx = res.weather;
  const at = Date.parse(res.t), clock = clockOf(at, tz), start = dayStart(ymdOf(at, tz), tz);
  const gusty = wx.gust >= 10;
  const gear = Object.entries(GEAR).map(([k, g]) => ({ k, label: g.label, ml: trip ? trip.ifMl * (k === 'payung' && gusty ? 0.55 : g.keep) : 0 }));
  const pick = gear.find((g) => wetLevel(g.ml) <= 1) || gear.at(-1);
  const why = {
    tanpa: 'Jaraknya pendek atau cukup terlindung, jadi tanpa payung pun tidak sampai basah.',
    payung: 'Payung sudah cukup untuk rute ini.',
    jas: gusty ? `Hembusan angin sampai ${fmtNum(wx.gust * 3.6)} km/jam bisa membalik payung. Jas hujan lebih aman.` : 'Payung saja tidak cukup untuk rute ini, pakai jas hujan.',
  }[pick.k];
  const col = (kind, x, title) => `
    <div class="compare__col" data-route="${kind}" tabindex="0" role="button" aria-label="Sorot rute ${title.toLowerCase()} di peta">
      <div class="compare__big" title="Bagian rute yang terlindung">${fmtPct(x.coverPct)}</div>
      <div><div class="compare__name">${title}</div><div class="compare__meta">${fmtDistance(x.distance)}, ${fmtDuration(x.minutes)}, ${fmtDistance(x.bareMeters)} tanpa pelindung</div></div>
      ${strip(x)}
    </div>`;
  const extra = r.distance - fast.distance, saved = fast.trip && trip ? 1 - trip.ifMl / Math.max(1, fast.trip.ifMl) : 0;
  const routeTitle = res.same ? 'Rute tercepat sudah yang paling terlindung'
    : `${extra < 8 ? 'Hampir tanpa memutar' : `Memutar ${fmtDistance(extra)}`}${saved > 0.04 ? `, air yang kena berkurang ${fmtPct(saved * 100)}` : ''}`;
  const verdict = !trip ? `Perjalanan dari ${clock} melewati batas prakiraan.`
    : trip.state === 'kering' ? `Berangkat ${clock}, <em>kering sampai tujuan</em>.`
      : `Berangkat ${clock}, peluang kena hujan <b class="basah-text">${trip.p}%</b>.`;
  const ml = (v) => fmtNum(v < 20 ? Math.round(v) : Math.round(v / 10) * 10);

  el.innerHTML = `
    <p class="verdict">${verdict}</p>
    <div class="saran-jam">${adviceHtml(departureAdvice(res.departures, at, now), tz, start)}</div>
    ${trip?.thunder ? '<p class="petir">Ada potensi petir. Tunggu di dalam bangunan, jangan di bawah pohon.</p>' : ''}
    ${trip && trip.state !== 'kering' ? `<section class="block"><h3>Kalau hujannya turun di jalan</h3>
      <ul class="bekal">${gear.map((g) => `<li class="${g.k === pick.k ? 'is-pick' : ''}"><span>${g.label}</span><b>${wetLabel(g.ml)}</b><small>±${ml(g.ml)} ml air</small></li>`).join('')}</ul>
      <p class="note">${why}</p></section>` : ''}
    <section class="block"><h3>${routeTitle}</h3>
      <div class="compare compare--hujan">${col('driest', r, 'Paling terlindung')}${res.same ? '' : col('fastest', fast, 'Tercepat')}</div>
      <p class="note">${wx.wind >= 1 ? `Angin dari ${compassLabel(wx.dir)} memiringkan hujan sekitar ${res.tilt}°, jadi sisi jalan di balik gedung lebih terlindung.` : 'Angin hampir tidak ada, hujan jatuh tegak. Yang melindungi hanya atap, kanopi, dan pohon.'}${r.puddles ? ' Rute ini masih melewati titik yang dilaporkan sering tergenang.' : ''}</p></section>
    <section class="block"><h3>Tempat berteduh di sepanjang jalan</h3>
      ${r.list.length ? `<p>Bentang terpanjang tanpa tempat berteduh: <b>${fmtDistance(r.gap)}</b>, sekitar ${fmtDuration(r.gap / 75)} jalan.</p>
      <ol class="halte">${r.list.map((h, i) => `<li data-i="${i}" tabindex="0" role="button"><span>${fmtDistance(h.meters)}</span><div><b>${escapeHtml(h.name || h.label)}</b><small>${h.name ? `${h.label}, ` : ''}${h.off} m</small></div></li>`).join('')}</ol>` : '<p>Belum ada halte, kanopi, atau bangunan publik yang terpetakan di rute ini. Kamu bisa menambah kanopi lewat tab Warga.</p>'}</section>`;
  el.querySelectorAll('[data-m]').forEach((b) => b.addEventListener('click', () => onTime(+b.dataset.m)));
  el.querySelectorAll('.compare__col').forEach((n) => press(n, () => onFocus(n.dataset.route)));
  const items = [...el.querySelectorAll('.halte li')];
  items.forEach((n) => press(n, () => {
    items.forEach((li) => li.classList.toggle('is-on', li === n));
    onRefuge(r.list[+n.dataset.i]);
  }));
}

export function renderRefuges(el, { places }, { onPick }) {
  if (!places.length) {
    el.innerHTML = '<p class="note">Tidak ada tempat berteduh yang terpetakan dalam 700 m. Cari emperan toko atau teras terdekat, dan hindari pohon kalau ada petir.</p>';
    return;
  }
  el.innerHTML = `<ol class="halte">${places.map((p, i) => `<li data-i="${i}" tabindex="0" role="button" class="${i ? '' : 'is-on'}"><span>${fmtDistance(p.meters)}</span><div><b>${escapeHtml(p.name || p.label)}</b><small>${p.name ? `${p.label}, ` : ''}${p.street ? `${escapeHtml(p.street)}, ` : ''}${p.seconds < 60 ? `${p.seconds} detik` : `${fmtNum(p.seconds / 60, 1)} menit`} setengah berlari</small></div></li>`).join('')}</ol>`;
  const items = [...el.querySelectorAll('li')];
  items.forEach((li) => press(li, () => {
    items.forEach((x) => x.classList.toggle('is-on', x === li));
    onPick(places[+li.dataset.i]);
  }));
}
