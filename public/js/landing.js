// Beranda: setiap angka di halaman ini dihitung saat halaman dibuka, dengan
// mesin yang sama dengan aplikasi peta.

import { api } from './lib/api.js';
import { fmtClock, fmtNum, fmtPct, fmtDistance, fmtDuration, fmtDateShort, fmtDateLong, nowInTz, relativeDays, escapeHtml } from './lib/format.js';
import { sunTimes, sunPosition, localDate, zeroShadowDays } from '/shared/solar.js';
import { INDONESIA_BBOX } from '/shared/region.js';
import { ShadowScene } from './map/scene.js';
import { CityLayer } from './map/city-layer.js';
import { loadBaseStyle, addAreaLayers } from './map/style.js';
import { applyAtmosphere } from './map/atmosphere.js';
import { routeStrip } from './ui/route-panel.js';
import { condense } from './ui/everyday.js';
import { headline, dayStart } from './ui/rain-panel.js';
import { slotAt } from '/shared/rain.js';

const $ = (s) => document.querySelector(s);
const JKT = { lat: -6.2035, lng: 106.8215, tz: 7 };
const TOWER = 33; // gedung 10 lantai
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const today = nowInTz(7);
const maplibre = () => new Promise((r) => (window.maplibregl ? r() : addEventListener('load', r, { once: true })));

// ------------------------------------------------------------ judul melempar bayangan mengikuti matahari di peta

function castTitle(sun, bearing) {
  const el = $('#hero-title');
  if (sun.altitude <= 2) return (el.style.textShadow = 'none');
  const size = parseFloat(getComputedStyle(el).fontSize);
  const L = Math.min(size * 0.62, (size * 0.13) / Math.tan((sun.altitude * Math.PI) / 180));
  const a = ((sun.azimuth + 180 - bearing) * Math.PI) / 180;
  const dx = Math.sin(a), dy = -Math.cos(a);
  const steps = Math.max(1, Math.round(L / 2));
  el.style.textShadow = Array.from({ length: steps }, (_, i) => {
    const d = ((i + 1) / steps) * L;
    return `${(dx * d).toFixed(1)}px ${(dy * d).toFixed(1)}px 0 #e2a500`;
  }).join(',');
}
castTitle(sunPosition(localDate(today.ymd, 930, 7), JKT.lat, JKT.lng), -24);

// ------------------------------------------------------------ kota 3D di hero: terbit sampai terbenam

(async function heroMap() {
  const [{ style, beforeId }, payload] = await Promise.all([loadBaseStyle(), api('/api/areas/jakarta-sudirman'), maplibre()]);
  const scene = new ShadowScene(payload);
  const map = new maplibregl.Map({
    container: 'hero-map', style, interactive: false, attributionControl: { compact: true }, antialias: true,
    center: [106.8222, -6.2062], zoom: 15.6, pitch: 66, bearing: -24, maxPitch: 75,
  });
  await new Promise((r) => map.once('style.load', r));
  let city = new CityLayer({ shadowSize: 2048 });
  city = addAreaLayers(map, { beforeId, withEdges: false, city });
  map.getSource('buildings').setData(scene.buildings());
  if (city) city.setScene(scene, { animate: !reduceMotion });

  const { sunrise, sunset } = sunTimes(today.ymd, JKT.lat, JKT.lng, JKT.tz);
  const start = sunrise + 20, end = sunset + 25;
  $('#hero-caption').textContent = `Jalan Sudirman, Jakarta, ${fmtDateShort(today.ymd)}`;
  let frame = 0;
  const draw = (m) => {
    const sun = scene.sunAt(localDate(today.ymd, m, JKT.tz));
    const atmo = applyAtmosphere(map, sun);
    city?.setSun(sun, atmo);
    if (frame % 3 === 0) map.getSource('shadows').setData(scene.shadows(sun));
    if (frame % 2 === 0) castTitle(sun, map.getBearing());
    frame++;
    $('#hero-time').textContent = fmtClock(m);
  };
  if (reduceMotion) return draw(930);

  // satu hari ±40 detik; berhenti saat tidak terlihat
  let m = 840, last = 0, visible = true;
  new IntersectionObserver(([e]) => (visible = e.isIntersecting)).observe($('#hero-map'));
  const tick = (ts) => {
    if (visible && ts - last > 60) {
      m += Math.min(0.12, (ts - last) / 1000) * 18;
      if (m > end) m = start;
      map.setBearing(-24 + ((m - start) / (end - start)) * 16);
      draw(m);
      last = ts;
    }
    requestAnimationFrame(tick);
  };
  draw(m);
  requestAnimationFrame(tick);
})().catch(() => { $('#hero-caption').textContent = 'Peta tidak bisa dimuat. Pastikan server Teduh berjalan.'; });

// ------------------------------------------------------------ jawaban nyata untuk pertanyaan sehari-hari

const answer = (id, html) => ($(`#${id} .use__answer`).innerHTML = html);

async function answers(areas) {
  const area = areas.find((a) => a.id === 'yogyakarta-malioboro') || areas[0];
  const ex = area.examples[0];
  const [from, to] = [ex.from.join(','), ex.to.join(',')];
  const t = `${today.ymd}T13:00:00+07:00`;
  const base = `/api/areas/${area.id}`;
  const link = (extra, text) => `<a href="/peta?${new URLSearchParams({ area: area.id, d: today.ymd, t: '13:00', ...extra })}">${text}</a>`;
  const q = (o) => new URLSearchParams({ t, ...o });
  const attempt = async (id, fn) => {
    try { answer(id, await fn()); } catch { answer(id, '<p>Contoh ini sedang tidak bisa dihitung.</p>'); }
  };

  await attempt('use-jalan', async () => {
    const r = await api(`${base}/route?${q({ from, to, alpha: 3 })}`);
    const f = r.fastest, s = r.shadiest, extra = s.distance - f.distance;
    const first = condense(r.guide.steps).reduce((a, b) => (b.meters > a.meters ? b : a));
    const side = { kiri: 'trotoar kiri', kanan: 'trotoar kanan', setapak: 'jalur pejalan', beratap: 'jalur beratap' }[first.kind];
    const lane = (name, x) => `<div class="lane"><span>${name}, ${fmtDistance(x.distance)}</span>${routeStrip(x)}<b>${fmtPct(x.shadePct)}</b></div>`;
    return `<p>${r.same ? 'Rute tercepat sudah yang paling teduh.' : `${extra <= 15 ? 'Hampir tanpa memutar' : `Memutar ${fmtDistance(extra)}`}, waktu di bawah terik turun dari ${fmtDuration(f.sunMinutes)} jadi <em>${fmtDuration(s.sunMinutes)}</em>.`} Bagian terpanjangnya di <em>${side}${first.street ? ` ${escapeHtml(first.street)}` : ''}</em>, dengan ${r.guide.crossings} kali menyeberang.</p>
      <div class="lanes">${lane('Teduh', s)}${r.same ? '' : lane('Tercepat', f)}</div>${link({ from, to }, 'Lihat rutenya di peta')}`;
  });
  await attempt('use-parkir', async () => {
    const r = await api(`${base}/parkir?${q({ at: to, minutes: 120 })}`);
    const b = r.spots[0];
    return `<p>${b.street ? `Di <em>${escapeHtml(b.street)}</em>, sisi ${b.side}` : `Di <em>sisi ${b.side}</em> jalan kecil`}, ${fmtDistance(b.walkMeters)} dari Titik Nol. Sampai pukul 15.00 motormu kena terik ${fmtNum(b.sunMinutes)} menit. Rata-rata tempat di sekitarnya ${fmtNum(r.average)} menit.</p>
      <div class="lanes"><div class="lane"><span>13.00 sampai 15.00</span><div class="tl">${b.line.map((v) => `<i${v ? ' class="s"' : ''}></i>`).join('')}</div><b></b></div></div>${link({ mode: 'park', p: to }, 'Cari parkir teduh lain')}`;
  });
  await attempt('use-temu', async () => {
    const r = await api(`${base}/temu?${q({ from, to })}`);
    const b = r.best;
    return `<p>Satu orang dari Stasiun Tugu, satu dari Titik Nol: ketemu di <em>${escapeHtml(b.street || 'jalur tanpa nama')}</em>. Yang paling kepanasan kena terik ${fmtNum(b.worstSun, 1)} menit${r.middle.worstSun - b.worstSun > 0.3 ? `, bukan ${fmtNum(r.middle.worstSun, 1)} menit seperti kalau bertemu persis di tengah` : ''}.</p>${link({ from, to, mode: 'meet' }, 'Coba dengan temanmu')}`;
  });
  await attempt('use-tanam', async () => {
    const r = await api(`${base}/tanam?${q({ from, to, alpha: 3, n: 6, size: 'besar' })}`);
    const g = r.meanAfter - r.meanBefore, e = r.meanEven - r.meanBefore;
    return `<p>Dari ${fmtNum(r.candidates)} calon lubang di sepanjang rute, enam yang terbaik menambah <em>${fmtNum(g, 1)} poin</em> keteduhan sepanjang hari. Ditanam berjarak rata hanya ${fmtNum(e, 1)} poin.</p>
      <div class="grow" role="img" aria-label="Keteduhan per jam sebelum dan sesudah ditanami">${r.hours.map((h) => `<span><i class="add" style="height:${Math.max(0, h.after - h.before) * 0.85}%"></i><i style="height:${h.before * 0.85}%"></i>${String(h.h).padStart(2, '0')}</span>`).join('')}</div>${link({ from, to, mode: 'plant' }, 'Tanam di rutemu sendiri')}`;
  });
  await attempt('use-hujan', async () => {
    const { slots } = await api(`${base}/cuaca`);
    const now = Date.now(), start = dayStart(today.ymd, 7), head = headline(slots, { ymd: today.ymd, now, tz: 7 });
    const hours = Array.from({ length: 18 }, (_, i) => i + 6).map((h) => ({ h, p: slotAt(slots, start + h * 3_600_000)?.p ?? 0 }));
    const href = `/peta?${new URLSearchParams({ area: area.id, from, to, mode: 'hujan' })}`;
    return `<p><em>${head.title}.</em> ${head.sub}</p>
      <div class="grow grow--hujan" role="img" aria-label="Peluang hujan per jam hari ini di Malioboro, tertinggi ${Math.max(...hours.map((o) => o.p))}%">${hours.map((o) => `<span><i${o.p < 30 ? ' class="dry"' : ''} style="height:${Math.max(2, o.p * 0.85)}%"></i>${String(o.h).padStart(2, '0')}</span>`).join('')}</div><a href="${href}">Cari rute yang terlindung dari hujan</a>`;
  });
}

(async function areaSections() {
  let data;
  try { data = await api('/api/areas'); } catch {
    $('#cities').innerHTML = '<p style="padding:0 var(--pad)">Server data tidak terjangkau.</p>';
    return;
  }
  const { areas } = data;
  $('#cities').innerHTML = areas.map((a) => `
    <a class="city" href="/peta?area=${a.id}"><b>${escapeHtml(a.city)}</b><span>${escapeHtml(a.name)}</span><p>${escapeHtml(a.blurb)}</p>
      <small>${fmtNum(a.stats.buildings)} bangunan, ${fmtNum(a.stats.trees)} pohon, ${fmtNum(a.stats.streetKm)} km jalan</small></a>`).join('');
  const total = areas.reduce((s, a) => s + Object.values(a.community || {}).reduce((x, y) => x + y, 0), 0);
  $('#join-count').textContent = total ? `${fmtNum(total)} laporan warga sudah masuk.` : 'Belum ada laporan. Kamu bisa jadi yang pertama.';
  const more = [...new Map(data.explored.map((a) => [a.city, a])).values()].sort((a, b) => a.city.localeCompare(b.city));
  if (more.length) {
    $('#more-cities').hidden = false;
    $('#more-cities').innerHTML = `<b>Juga siap dibuka</b>${more.map((a) => `<a href="/peta?area=${a.id}">${escapeHtml(a.city.replace(/^Kota /, ''))}</a>`).join('')}`;
  }
  nusantara(data);
  answers(areas);
})();

// ------------------------------------------------------------ matahari tropis

(function shadowBars() {
  const rows = [];
  for (let h = 7; h <= 17; h++) {
    const alt = sunPosition(localDate(today.ymd, h * 60, JKT.tz), JKT.lat, JKT.lng).altitude;
    rows.push({ h, L: alt > 2 ? TOWER / Math.tan((alt * Math.PI) / 180) : Infinity });
  }
  const noon = sunTimes(today.ymd, JKT.lat, JKT.lng, JKT.tz).noon;
  const Lnoon = TOWER / Math.tan((noon.altitude * Math.PI) / 180);
  // bayangan digambar mendatar dari gedungnya, seperti aslinya di tanah
  const cap = 150, W = 640, rh = 25, x0 = 78, k = (W - x0 - 50) / cap;
  const min = rows.reduce((a, r) => (r.L < a.L ? r : a));
  $('#viz-length').innerHTML = `<svg class="bars" viewBox="0 0 ${W} ${rows.length * rh}" role="img" aria-label="Panjang bayangan gedung 10 lantai per jam di Jakarta hari ini">${rows.map((r, i) => {
    const w = Math.max(2, Math.min(r.L, cap) * k), y = i * rh;
    return `<text x="26" y="${y + 16}">${String(r.h).padStart(2, '0')}.00</text><rect x="${x0 - 18}" y="${y + 2}" width="16" height="${rh - 4}" fill="#cdeae2"/><rect class="bar${r === min ? ' is-min' : ''}" x="${x0}" y="${y + 2}" width="${w}" height="${rh - 4}"/><text class="val" x="${x0 + w + 8}" y="${y + 17}" style="text-anchor:start">${r.L > cap ? `>${cap}` : Math.round(r.L)} m</text>`;
  }).join('')}</svg>`;
  $('#finding-length').innerHTML = `Hari ini di Jakarta, bayangan gedung 10 lantai tinggal <b>${fmtNum(Lnoon)} meter</b> pukul ${fmtClock(noon.minutes)}. Pukul 16.00 sudah <b>${fmtNum(rows.find((r) => r.h === 16).L)} meter</b>. Menunggu sebentar sering lebih ampuh daripada memutar jauh.`;
})();

(function zenithDays() {
  const year = +today.ymd.slice(0, 4);
  const cities = [['Jakarta', -6.2035, 106.8215], ['Bandung', -6.918, 107.6078], ['Yogyakarta', -7.797, 110.3652]]
    .map(([name, lat, lng]) => ({ name, lat, lng, days: zeroShadowDays(year, lat, lng, 7) }));
  const W = 300, H = 150, X0 = 76, X1 = 294;
  const x = (ymd) => X0 + ((Date.parse(ymd) - Date.UTC(year, 0, 1)) / 86_400_000 / 365) * (X1 - X0);
  $('#viz-zenith').innerHTML = `<svg class="zenith" viewBox="0 0 ${W} ${H}" role="img" aria-label="Tanggal hari tanpa bayangan ${year}">
    <line class="today" x1="${x(today.ymd)}" x2="${x(today.ymd)}" y1="8" y2="${H - 18}"/>
    ${cities.map((c, i) => {
    const y = 32 + i * 38;
    return `<text class="city-name" x="0" y="${y + 4}">${c.name}</text><line class="track" x1="${X0}" x2="${X1}" y1="${y}" y2="${y}"/>${c.days.map((d) => `<circle class="mark" cx="${x(d.ymd)}" cy="${y}" r="6"/><text x="${x(d.ymd)}" y="${y - 11}">${fmtDateShort(d.ymd)}</text>`).join('')}`;
  }).join('')}
    ${['Jan', 'Apr', 'Jul', 'Okt'].map((m, i) => `<text x="${X0 + (i / 4) * (X1 - X0) + 9}" y="${H - 3}">${m}</text>`).join('')}</svg>`;
  const jkt = cities[0];
  const next = jkt.days.find((d) => d.ymd >= today.ymd) || zeroShadowDays(year + 1, jkt.lat, jkt.lng, 7)[0];
  $('#finding-zenith').innerHTML = `Matahari tepat di atas kepala dan tiang pun tidak berbayangan. Berikutnya di Jakarta: <b>${fmtDateLong(next.ymd)}</b> pukul ${fmtClock(next.noonMinutes)} (${relativeDays(next.ymd, today.ymd)}).`;
})();

// ------------------------------------------------------------ pencarian tempat

(function heroSearch() {
  const form = $('#hero-search'), input = form.querySelector('input'), box = $('#hero-results');
  let t, ctrl, results = [];
  const href = (r) => `/peta?at=${r.lng.toFixed(5)},${r.lat.toFixed(5)}${r.precise ? `&nama=${encodeURIComponent(r.name)}` : ''}`;
  const render = (msg) => {
    box.hidden = false;
    box.innerHTML = msg ? `<p>${msg}</p>` : results.map((r) => `<a href="${href(r)}"><b>${escapeHtml(r.name)}</b><small>${r.missing ? `No. ${escapeHtml(r.missing)} belum tercatat · ` : ''}${escapeHtml(r.label)}</small></a>`).join('');
  };
  const search = async (q) => {
    ctrl?.abort();
    ctrl = new AbortController();
    render('Mencari…');
    try {
      ({ results } = await api(`/api/geocode?q=${encodeURIComponent(q)}`, { signal: ctrl.signal }));
      render(results.length ? '' : 'Tempat tidak ditemukan. Coba nama jalan dan kotanya, atau nama gedung terdekat.');
    } catch (err) {
      if (err.name !== 'AbortError') render(escapeHtml(err.message));
    }
  };
  input.addEventListener('input', () => {
    clearTimeout(t);
    results = [];
    const q = input.value.trim();
    if (q.length < 3) { box.hidden = true; return; }
    t = setTimeout(() => search(q), 420);
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (results[0]) location.href = href(results[0]);
    else if (input.value.trim().length >= 3) search(input.value.trim());
    else location.href = '/peta';
  });
  document.addEventListener('click', (e) => { if (!form.contains(e.target)) box.hidden = true; });
})();

// ------------------------------------------------------------ peta Indonesia: tempat yang sudah dipetakan

async function nusantara(data) {
  const el = $('#nusantara-map');
  await new Promise((r) => {
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { io.disconnect(); r(); } }, { rootMargin: '400px' });
    io.observe(el);
  });
  const [{ style }] = await Promise.all([loadBaseStyle(), maplibre()]);
  const [w, s, e, n] = INDONESIA_BBOX;
  const map = new maplibregl.Map({ container: el, style, interactive: false, attributionControl: { compact: true }, bounds: [[w, s], [e, n]], fitBoundsOptions: { padding: 10 } });
  map.once('style.load', () => {
    const pts = [...data.areas.map((a) => [a, true]), ...data.explored.map((a) => [a, false])]
      .map(([a, f]) => ({ type: 'Feature', properties: { f }, geometry: { type: 'Point', coordinates: a.center } }));
    map.addSource('pts', { type: 'geojson', data: { type: 'FeatureCollection', features: pts } });
    map.addLayer({ id: 'pts', type: 'circle', source: 'pts', paint: { 'circle-radius': ['case', ['get', 'f'], 9, 6], 'circle-color': ['case', ['get', 'f'], '#ffc928', '#ffffff'], 'circle-stroke-color': '#0d2b2c', 'circle-stroke-width': 3 } });
  });
}
