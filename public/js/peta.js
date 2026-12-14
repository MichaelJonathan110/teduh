// Teduh — aplikasi peta. Mengorkestrasi: jelajah lokasi se-Indonesia, jam
// simulasi, bayangan & atmosfer (dihitung di klien), paparan jalan & rute
// (server), simulasi pejalan 3D, parkir teduh, titik temu, tanam pohon, alat telaah,
// dan laporan warga.

import { api, isAbort } from './lib/api.js';
import { fmtClock, fmtPct, fmtNum, fmtDistance, nowInTz, escapeHtml } from './lib/format.js';
import { compassLabel, sunTimes, sunPosition, localDate } from '/shared/solar.js';
import { pointSegment } from '/shared/geo.js';
import { cellFromId, isCellId, inIndonesia, timezoneOf, metersBetween, MAX_WALK_M } from '/shared/region.js';
import { ShadowScene } from './map/scene.js';
import { loadBaseStyle, maskFeature, addAreaLayers, addAnalysisLayers, shadeRamp, coverRamp, BUILDING_QUALITY, QUALITY_LABEL, COLORS, EMPTY } from './map/style.js';
import { applyAtmosphere, atmosphereAt, overcast } from './map/atmosphere.js';
import { CityLayer } from './map/city-layer.js';
import { WorldCity } from './map/world-city.js';
import { KINDS } from '/shared/buildings.js';
import { loadThree, WalkerLayer } from './map/walkers.js';
import { WalkSim } from './map/walk-sim.js';
import { SunArc } from './ui/sun-arc.js';
import { renderRoute, renderRouteEmpty, renderRouteLoading } from './ui/route-panel.js';
import { buildReportForm, renderReportList, reportsGeoJSON } from './ui/reports.js';
import { Finder } from './ui/finder.js';
import { AddressBox, currentPosition } from './ui/address-box.js';
import { renderSkyLens } from './ui/sky-lens.js';
import { renderAnnual } from './ui/annual.js';
import { CastShadows } from './ui/cast.js';
import { RainFx } from './map/rain-fx.js';
import { renderForecast, renderRainRoute, renderRefuges, dayStart } from './ui/rain-panel.js';
import { slotAt, rainState, rainStory, rainClass } from '/shared/rain.js';
import { guideGeoJSON, toGpx, download, renderParking, renderMeeting, renderPlanting } from './ui/everyday.js';

const $ = (s) => document.querySelector(s);
const ui = {
  panel: $('#panel'), stage: $('#stage'), tint: $('#tint'), date: $('#date'), time: $('#time'),
  clock: $('#clock-time'), play: $('#play'), now: $('#now-btn'),
  alt: $('#r-alt'), az: $('#r-az'), len: $('#r-len'), net: $('#r-net'),
  fromBtn: $('#pick-from'), toBtn: $('#pick-to'), fromVal: $('#from-value'), toVal: $('#to-value'),
  alpha: $('#alpha'), alphaOut: $('#alpha-out'), result: $('#route-result'),
  reports: $('#reports'), reportMode: $('#report-mode'),
  banner: $('#mode-banner'), bannerText: $('#mode-text'), toast: $('#toast'),
  loading: $('#loading'), loadingText: $('#loading-text'), quality: $('#quality'),
  compassSun: $('#compass-sun'), compassShadow: $('#compass-shadow'),
  placeBtn: $('#place-btn'), placeName: $('#place-name'), placeCity: $('#place-city'),
  finder: $('#finder'), exploreHere: $('#explore-here'),
  scan: $('#scan'), scanMsg: $('#scan-msg'), scanTitle: $('#scan-title'), scanTime: $('#scan-time'), scanSteps: $('#scan-steps'),
  hud: $('#walk-hud'), hudRows: $('#walk-rows'), hudClock: $('#walk-clock'),
  hudVerdict: $('#walk-verdict'), walkPause: $('#walk-pause'), walkFollow: $('#walk-follow'),
  lensOut: $('#lens-out'), reachOut: $('#reach-out'), annualOut: $('#annual-out'), annualRun: $('#annual-run'),
  stops: $('#stops'), parkOut: $('#park-out'), meetOut: $('#meet-out'), plantOut: $('#plant-out'), plantRun: $('#plant-run'),
  plantN: $('#plant-n'), plantNOut: $('#plant-n-out'),
};

const state = {
  featured: [], explored: [], kinds: {}, area: null, scene: null,
  ymd: null, minutes: 930,
  from: null, to: null, alpha: 3,
  picking: null,
  sun: null, route: null, reports: [],
  exploring: null, walk: null, atmo: true,
  weather: null, rainKey: null, rainStops: null, rainBars: '',
  tab: 'route', park: null, meet: null, planned: [],
};

const ALPHA_LABEL = ['Abaikan', 'Sedikit', 'Ringan', 'Sedang', 'Cukup', 'Kuat', 'Kuat sekali', 'Ekstrem', 'Anti-terik'];
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const isMobile = () => matchMedia('(max-width: 820px)').matches;
const tz = () => state.area.tzOffset;
const dateAt = (minutes = state.minutes, ymd = state.ymd) => new Date(Date.parse(`${ymd}T00:00:00Z`) - tz() * 3_600_000 + minutes * 60_000);
const isoAt = (minutes = state.minutes) => {
  const sign = tz() >= 0 ? '+' : '-';
  const off = String(Math.abs(tz())).padStart(2, '0');
  return `${state.ymd}T${fmtClock(minutes).replace('.', ':')}:00${sign}${off}:00`;
};
const inBox = ([w, s, e, n], [x, y], m = 0) => x >= w - m && x <= e + m && y >= s - m && y <= n + m;

// ------------------------------------------------------------------ utilitas

function serial(fn) {
  let running = false, again = false;
  return async function run() {
    if (running) { again = true; return; }
    running = true;
    try { await fn(); } finally {
      running = false;
      if (again) { again = false; run(); }
    }
  };
}
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const rafOnce = (fn) => { let q = false; return () => { if (q) return; q = true; requestAnimationFrame(() => { q = false; fn(); }); }; };

let toastTimer;
function toast(msg, { error = false, ms = 3800 } = {}) {
  ui.toast.textContent = msg;
  ui.toast.classList.toggle('is-error', error);
  ui.toast.hidden = false;
  ui.toast.style.animation = 'none';
  void ui.toast.offsetWidth;
  ui.toast.style.animation = '';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (ui.toast.hidden = true), ms);
}
let busy = 0;
const setBusy = (d) => ui.stage.classList.toggle('is-busy', (busy = Math.max(0, busy + d)) > 0);

// ------------------------------------------------------------------ peta

const { style: baseStyle, beforeId: LABELS } = await loadBaseStyle();
const map = new maplibregl.Map({
  container: 'map',
  style: baseStyle,
  center: [117.5, -2.5],
  zoom: 4.2,
  pitch: 0,
  maxPitch: 78,
  minZoom: 3.4,
  maxBounds: [[84, -20], [152, 15]],
  attributionControl: { compact: true },
  dragRotate: true,
  antialias: true,
});
map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');

// Panel dan dok menutupi sebagian peta: geser pusat kamera ke area yang terlihat.
function applyPadding() {
  map.setPadding(isMobile()
    ? { top: 130, bottom: Math.round(innerHeight * 0.44), left: 0, right: 0 }
    : { top: 0, bottom: 110, left: document.querySelector('#panel').offsetWidth + 14, right: 0 });
}
applyPadding();

// Laptop dengan GPU ringan: bila gerakan kamera tersendat, turunkan resolusi
// kanvas selangkah demi selangkah (teks panel tetap tajam karena bukan bagian kanvas).
{
  const full = devicePixelRatio || 1;
  let ratio = Math.min(full, 2), last = 0, gaps = [];
  if (ratio !== full) map.setPixelRatio(ratio);
  map.on('render', () => {
    const now = performance.now(), gap = now - last;
    last = now;
    if (!map.isMoving() || gap > 220) return;
    if (gaps.push(gap) < 24) return;
    const median = gaps.sort((x, y) => x - y)[12];
    gaps = [];
    if (median > 42 && ratio > full * 0.62) {
      ratio = Math.max(full * 0.6, ratio * 0.82);
      map.setPixelRatio(ratio);
    }
  });
}

const mapReady = new Promise((resolve) => map.once('style.load', resolve));
let edgesFC = null;
let walkerLayer = null;
let city = new CityLayer({ shadowSize: isMobile() ? 2048 : 4096 });
let world = null; // kota 3D di luar kawasan analisis, di seluruh Indonesia
let looks = [];

function addAppLayers() {
  city = addAreaLayers(map, { beforeId: LABELS, city });
  addAnalysisLayers(map, { beforeId: LABELS });
  map.addLayer({
    id: 'pois', type: 'circle', source: 'pois', minzoom: 15,
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 15, 2.5, 18, 5],
      'circle-color': '#ffffff',
      'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 15, 1.2, 18, 2.2],
      'circle-stroke-color': ['match', ['get', 'k'], 'air', '#2b86c5', 'naungan', '#2fa392', 'duduk', '#9a6a35', '#5a7572'],
    },
  }, 'buildings'); // di balik gedung, supaya titik tidak melayang di fasad
  for (const id of ['guide', 'guide-step', 'meet', 'plan']) map.addSource(id, { type: 'geojson', data: EMPTY });
  map.addLayer({
    id: 'route-fast', type: 'line', source: 'route-fast',
    layout: { 'line-join': 'round' },
    paint: { 'line-color': COLORS.ink, 'line-width': 2.6, 'line-dasharray': [1.6, 1.4], 'line-opacity': 0.85 },
  });
  map.addLayer({
    id: 'route-shady-casing', type: 'line', source: 'route-shady',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#ffffff', 'line-width': 10, 'line-opacity': 0.95 },
  });
  map.addLayer({
    id: 'route-shady', type: 'line', source: 'route-shady',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': shadeRamp(), 'line-width': 6 },
  });
  // sisi trotoar yang disarankan, digeser dari as jalan ke kiri/kanan arah jalan
  const beside = ['interpolate', ['exponential', 1.6], ['zoom'], 14, ['*', ['get', 'o'], 7], 18, ['*', ['get', 'o'], 15]];
  map.addLayer({
    id: 'guide', type: 'line', source: 'guide', minzoom: 14.5,
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': '#ffc928', 'line-width': 5, 'line-offset': beside },
  });
  map.addLayer({
    id: 'guide-step', type: 'line', source: 'guide-step',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': COLORS.ink, 'line-width': 9, 'line-offset': beside, 'line-opacity': 0.9 },
  });
  map.addLayer({
    id: 'meet-casing', type: 'line', source: 'meet',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#ffffff', 'line-width': 10 },
  });
  map.addLayer({
    id: 'meet', type: 'line', source: 'meet',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': shadeRamp(), 'line-width': 6 },
  });
  for (const id of ['rain-route', 'rain-fast', 'refuge']) map.addSource(id, { type: 'geojson', data: EMPTY });
  const round = { 'line-cap': 'round', 'line-join': 'round' };
  map.addLayer({ id: 'rain-fast', type: 'line', source: 'rain-fast', layout: { 'line-join': 'round' }, paint: { 'line-color': COLORS.ink, 'line-width': 2.6, 'line-dasharray': [1.6, 1.4], 'line-opacity': 0.85 } });
  map.addLayer({ id: 'rain-route-casing', type: 'line', source: 'rain-route', layout: round, paint: { 'line-color': '#ffffff', 'line-width': 11 } });
  map.addLayer({ id: 'rain-route', type: 'line', source: 'rain-route', layout: round, paint: { 'line-color': coverRamp(), 'line-width': 6.5 } });
  map.addLayer({ id: 'refuge', type: 'line', source: 'refuge', layout: round, paint: { 'line-color': COLORS.ink, 'line-width': 5, 'line-dasharray': [0.2, 1.8] } });
  map.addLayer({
    id: 'plan', type: 'circle', source: 'plan', maxzoom: 17.4,
    paint: { 'circle-radius': 7, 'circle-color': '#62b457', 'circle-stroke-width': 3, 'circle-stroke-color': '#ffffff' },
  });
  map.addLayer({
    id: 'reports', type: 'circle', source: 'reports',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 14, 4, 18, 8],
      'circle-color': ['get', 'color'],
      'circle-stroke-width': 2,
      'circle-stroke-color': '#ffffff',
    },
  });
  // tempat-tempat di seluruh Indonesia selalu paling atas
  map.moveLayer('places');
  map.moveLayer('places-label');
}

// --- penanda A/B & lensa
function makePin(label, cls) {
  const el = document.createElement('div');
  el.className = `pin ${cls}`;
  el.innerHTML = `<span>${label}</span>`;
  return new maplibregl.Marker({ element: el, draggable: true, anchor: 'bottom' });
}
const pins = { from: makePin('A', 'pin--a'), to: makePin('B', 'pin--b') };
for (const key of ['from', 'to']) {
  pins[key].on('dragend', () => {
    const { lng, lat } = pins[key].getLngLat();
    setStop(key, [lng, lat]);
  });
}
const lensEl = document.createElement('div');
lensEl.className = 'lens-pin';
const lensPin = new maplibregl.Marker({ element: lensEl });
const reachEl = document.createElement('div');
reachEl.className = 'reach-pin';
const reachPin = new maplibregl.Marker({ element: reachEl });

const COLOR_SOURCE = { tag: 'dari tag OSM', kurasi: 'disusun manual', perkiraan: 'perkiraan jenisnya' };

// --- tooltip hover (gedung & jalan)
const hover = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 10, className: 'hover-pop', maxWidth: '240px' });
const canHover = matchMedia('(hover: hover)').matches;
if (canHover) {
  map.on('mousemove', 'edges', (e) => {
    if (state.picking || state.walk) return;
    const f = e.features[0];
    const edge = state.scene?.payload.edges[f.id];
    if (!edge) return;
    const s = f.properties.s;
    hover.setLngLat(e.lngLat).setHTML(`<div class="pop"><h4>${escapeHtml(edge.n || 'Jalan tanpa nama')}</h4><p>${s < 0 ? 'Belum dihitung' : `${s}% ${state.tab === 'rain' ? 'terlindung dari hujan' : 'teduh'}`}${edge.c ? ', beratap' : ''}</p></div>`).addTo(map);
  });
  map.on('mouseleave', 'edges', () => hover.remove());
  map.on('mousemove', 'buildings', (e) => {
    if (state.picking || state.walk || map.queryRenderedFeatures(e.point, { layers: ['edges'] }).length) return;
    const f = e.features[0], p = f.properties, look = looks[f.id];
    city?.setHover(f.id);
    const kind = KINDS[look?.kind] || 'Bangunan';
    const L = state.sun?.altitude > 2 ? Math.min(p.h / Math.tan((state.sun.altitude * Math.PI) / 180), 250) : null;
    hover.setLngLat(e.lngLat).setHTML(`<div class="pop pop--bldg"><h4>${p.n ? escapeHtml(p.n) : kind}</h4>
      <dl>
        <div><dt>Tinggi</dt><dd>${fmtNum(p.h)} m</dd><dd class="src">${QUALITY_LABEL[p.s].toLowerCase()}</dd></div>
        ${L === null ? '' : `<div><dt>Bayangan</dt><dd>${fmtNum(L)} m</dd><dd class="src">ke ${compassLabel(state.sun.azimuth + 180)}</dd></div>`}
        ${look ? `<div><dt>Warna</dt><dd><i style="background:${look.wall}"></i><i style="background:${look.roof.color}"></i></dd><dd class="src">${COLOR_SOURCE[look.source]}</dd></div>` : ''}
      </dl></div>`).addTo(map);
  });
  map.on('mouseleave', 'buildings', () => { city?.setHover(-1); hover.remove(); });
  map.on('mousemove', 'places', (e) => {
    const p = e.features[0].properties;
    if (p.current) return;
    map.getCanvas().style.cursor = 'pointer';
    hover.setLngLat(e.features[0].geometry.coordinates).setHTML(`<div class="pop"><h4>${escapeHtml(p.name)}</h4><p>${escapeHtml(p.city)}${p.featured ? '' : ', pernah dijelajahi'}</p></div>`).addTo(map);
  });
  map.on('mouseleave', 'places', () => { map.getCanvas().style.cursor = ''; hover.remove(); });
}

// ------------------------------------------------------------------ jam, matahari & atmosfer

let rainPins = [], refugePins = [];

const arc = new SunArc($('#sun-arc'));
const cast = new CastShadows($('#cast'), $('#app'));

const drawShadows = rafOnce(() => {
  if (!state.scene || !state.sun) return;
  map.getSource('shadows')?.setData(state.scene.shadows(state.sun));
});

function updateCompass() {
  if (!state.sun) return;
  cast.set(state.sun, map.getBearing());
  const rot = state.sun.azimuth - map.getBearing();
  ui.compassSun.style.transform = `rotate(${rot}deg)`;
  ui.compassShadow.style.transform = `rotate(${rot}deg)`;
  const day = state.sun.altitude > 2;
  ui.compassSun.style.opacity = day ? 1 : 0.2;
  ui.compassShadow.style.opacity = day ? 1 : 0;
}
map.on('rotate', updateCompass);

/** Matahari untuk kota yang sedang dilihat: jauh dari kawasan terbuka, pakai letak & zona waktu setempat. */
function viewSun() {
  const { lng, lat } = map.getCenter(), [a, b] = state.area.center;
  if (map.getZoom() < 12 || Math.hypot(lng - a, lat - b) < 0.5) return state.sun;
  return sunPosition(localDate(state.ymd, shownMinutes, timezoneOf([lng, lat]).tzOffset), lat, lng);
}
let shownMinutes = 930, sunSpot = null;
map.on('moveend', () => {
  if (!state.sun || !city) return;
  const { lng, lat } = map.getCenter();
  if (sunSpot && Math.hypot(lng - sunSpot[0], lat - sunSpot[1]) < 0.3) return;
  sunSpot = [lng, lat];
  applyAtmo();
});

function applyAtmo() {
  if (!state.sun) return;
  let atmo = atmosphereAt(state.atmo ? state.sun.altitude : 50);
  const wx = state.tab === 'rain' ? weatherNow() : null;
  if (wx) atmo = overcast(atmo, wx.cloud, rainState(wx) === 'kering' ? 0 : wx.r);
  city?.setSun(viewSun(), atmo);
  if (state.atmo) applyAtmosphere(map, state.sun, ui.tint, atmo);
  else {
    map.setLight({ anchor: 'viewport', position: [1.15, 210, 30], color: '#ffffff', intensity: 0.5 });
    ui.tint.style.setProperty('--tint', 'transparent');
    ui.tint.classList.remove('is-night');
  }
  walkerLayer?.setSun(state.sun);
}

/** Tampilkan keadaan matahari untuk menit (boleh pecahan, saat simulasi jalan). */
function paintSun(minutes) {
  shownMinutes = minutes;
  const sun = state.scene.sunAt(dateAt(minutes));
  state.sun = sun;
  const day = sun.altitude > 2;
  ui.clock.textContent = fmtClock(Math.floor(minutes));
  ui.clock.classList.toggle('is-night', !day);
  ui.alt.textContent = day ? `${Math.round(sun.altitude)}°` : 'terbenam';
  ui.az.textContent = day ? compassLabel(sun.azimuth) : '';
  ui.len.textContent = day ? `${fmtNum(Math.min(33 / Math.tan((sun.altitude * Math.PI) / 180), 999))} m` : '—';
  arc.setTime(minutes, sun.altitude);
  updateCompass();
  applyAtmo();
  drawShadows();
}

function renderClock() {
  ui.time.value = state.minutes;
  ui.date.value = state.ymd;
  paintSun(state.minutes);
}

const fetchExposure = serial(async () => {
  const area = state.area;
  setBusy(1);
  try {
    const inRain = () => state.tab === 'rain' && !!weatherNow(), rain = inRain();
    const res = await api(`/api/areas/${area.id}/${rain ? 'hujan' : 'exposure'}?t=${encodeURIComponent(isoAt())}`);
    if (area !== state.area || !edgesFC || rain !== inRain()) return;
    paintEdges(rain);
    (rain ? res.cover : res.shade).forEach((s, i) => (edgesFC.features[i].properties.s = s));
    map.getSource('edges').setData(edgesFC);
    if (!rain) countUp(ui.net, res.networkShadePct);
  } catch (err) {
    if (!isAbort(err)) toast(err.message, { error: true });
  } finally {
    setBusy(-1);
  }
});

function countUp(el, to) {
  const from = parseFloat(el.dataset.v ?? to) || 0;
  el.dataset.v = to;
  if (reduceMotion || Math.abs(from - to) < 0.5) { el.textContent = fmtPct(to); return; }
  const t0 = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - t0) / 450);
    el.textContent = fmtPct(from + (to - from) * (1 - (1 - t) ** 3));
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function setTime(minutes, { ymd } = {}) {
  state.minutes = Math.max(300, Math.min(1380, Math.round(minutes / 5) * 5));
  if (ymd && ymd !== state.ymd) {
    state.ymd = ymd;
    const [lng, lat] = state.area.center;
    arc.setDay(state.ymd, lat, lng, tz());
  }
  renderClock();
  renderRain();
  fetchExposure();
  if (state.from && state.to) scheduleRoute();
  if (!playTimer) refreshEveryday();
  syncUrl();
}

// --- putar sepanjang hari
let playTimer = null;
function togglePlay(force) {
  const on = force ?? !playTimer;
  ui.play.setAttribute('aria-pressed', String(on));
  if (!on) { if (playTimer) { clearInterval(playTimer); playTimer = null; refreshEveryday(); } return; }
  stopWalk();
  const [lng, lat] = state.area.center;
  const { sunrise, sunset } = sunTimes(state.ymd, lat, lng, tz());
  if (state.minutes >= sunset) setTime(sunrise - 10);
  playTimer = setInterval(() => {
    const next = state.minutes + 5;
    if (next > sunset + 20) setTime(sunrise - 10);
    else setTime(next);
  }, 140);
}

// ------------------------------------------------------------------ rute

// alamat yang diketik pengguna tetap dipakai sebagai nama titiknya
// (disimpan di peramban ini saja, supaya bertahan setelah halaman dimuat ulang)
const NAMES_KEY = 'teduh:alamat';
let typedNames = new Map();
try { typedNames = new Map(JSON.parse(localStorage.getItem(NAMES_KEY) || '[]')); } catch { /* penyimpanan dimatikan */ }
function rememberName(p, name) {
  typedNames.delete(nameKey(p));
  typedNames.set(nameKey(p), name);
  try { localStorage.setItem(NAMES_KEY, JSON.stringify([...typedNames].slice(-40))); } catch { /* penyimpanan dimatikan */ }
}
const nameKey = (p) => p.map((v) => v.toFixed(5)).join(',');
const stopLabel = (p) => typedNames.get(nameKey(p)) || streetLabel(p);

function streetLabel([lng, lat]) {
  const p = state.scene.proj.fwd([lng, lat]);
  let best = null, bestD = Infinity;
  for (const e of state.scene.payload.edges) {
    if (!e.n) continue;
    for (let i = 1; i < e.g.length; i++) {
      const { d } = pointSegment(p, state.scene.proj.fwd(e.g[i - 1]), state.scene.proj.fwd(e.g[i]));
      if (d < bestD) { bestD = d; best = e.n; }
    }
  }
  return best && bestD < 80 ? best : `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
}

function renderStops() {
  for (const key of ['from', 'to']) {
    const val = key === 'from' ? ui.fromVal : ui.toVal;
    const pt = state[key];
    if (document.activeElement !== val) val.value = pt ? stopLabel(pt) : '';
    if (pt) pins[key].setLngLat(pt).addTo(map);
    else pins[key].remove();
  }
  ui.fromBtn.classList.toggle('is-active', state.picking === 'from' || (!state.picking && !state.from));
  ui.toBtn.classList.toggle('is-active', state.picking === 'to' || (!state.picking && state.from && !state.to));
}

function setStop(key, lnglat) {
  state[key] = lnglat;
  clearPlan();
  if (state.picking === key) setPicking(null);
  renderStops();
  if (state.from && state.to) { scheduleRoute(0); refreshEveryday(); }
  else showEmpty();
  syncUrl();
}

function setRouteTools(on) {
  ui.annualRun.disabled = !on;
  ui.plantRun.disabled = !on;
  if (!on) {
    arc.setProfile(null);
    for (const id of ['guide', 'guide-step']) map.getSource(id)?.setData(EMPTY);
  }
  if (!on && !state.plan) ui.plantOut.innerHTML = '<p class="note">Pilih titik A dan B dulu.</p>';
  else if (on && !state.plan) ui.plantOut.innerHTML = '';
}

function clearRoute() {
  stopWalk();
  clearPlan();
  state.from = state.to = state.route = null;
  map.getSource('route-fast')?.setData(EMPTY);
  map.getSource('route-shady')?.setData(EMPTY);
  ui.annualOut.innerHTML = '';
  renderStops();
  showEmpty();
  syncUrl();
}

function showEmpty() {
  setRouteTools(false);
  refreshEveryday();
  renderRouteEmpty(ui.result, {
    hasFrom: !!state.from,
    examples: state.area.examples,
    onExample: (ex) => {
      state.from = ex.from;
      state.to = ex.to;
      clearPlan();
      renderStops();
      scheduleRoute(0);
      fitRoute([ex.from, ex.to]);
    },
  });
}

function fitRoute(coords) {
  const b = coords.reduce((bb, c) => bb.extend(c), new maplibregl.LngLatBounds(coords[0], coords[0]));
  map.fitBounds(b, {
    padding: isMobile() ? 34 : { top: 100, bottom: 90, left: 70, right: 110 },
    maxZoom: 17.2, duration: 700,
  });
}

const flat = (r) => r.segments.flatMap((s, i) => (i ? s.coords.slice(1) : s.coords));

let routeCtrl;
const runRoute = async () => {
  if (!state.from || !state.to) return;
  routeCtrl?.abort();
  routeCtrl = new AbortController();
  const area = state.area;
  if (!state.route) renderRouteLoading(ui.result);
  setBusy(1);
  try {
    const q = new URLSearchParams({ from: state.from.join(','), to: state.to.join(','), t: isoAt(), alpha: state.alpha });
    const res = await api(`/api/areas/${area.id}/route?${q}`, { signal: routeCtrl.signal });
    if (area !== state.area) return;
    state.route = res;
    const segFeatures = (r) => r.segments.map((s) => ({ type: 'Feature', properties: { s: s.shade * 100 }, geometry: { type: 'LineString', coordinates: s.coords } }));
    map.getSource('route-shady').setData({ type: 'FeatureCollection', features: segFeatures(res.shadiest) });
    map.getSource('route-fast').setData({
      type: 'FeatureCollection',
      features: res.same ? [] : [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: flat(res.fastest) } }],
    });
    arc.setProfile(res.profile.rows);
    map.getSource('guide').setData(res.sun.altitude > 2 ? guideGeoJSON(res.guide) : EMPTY);
    map.getSource('guide-step').setData(EMPTY);
    renderRoute(ui.result, res, {
      nowMinutes: state.minutes,
      onPickTime: (m) => setTime(m),
      onFocus: (kind) => {
        fitRoute(flat(res[kind]));
        map.setPaintProperty('route-fast', 'line-width', kind === 'fastest' ? 4 : 2.6);
        map.setPaintProperty('route-shady', 'line-opacity', kind === 'fastest' ? 0.45 : 1);
      },
      onStep: (step) => {
        map.getSource('guide-step').setData(guideGeoJSON({ steps: [step] }));
        const [a, b] = [step.coords[0], step.coords.at(-1)].map(state.scene.proj.fwd);
        map.easeTo({
          center: step.coords[Math.floor(step.coords.length / 2)], zoom: 18, pitch: 58, duration: 900,
          bearing: (Math.atan2(b[0] - a[0], b[1] - a[1]) * 180) / Math.PI, // arah jalan ke atas layar
        });
      },
      onWalk: startWalk,
      onGpx: () => download('rute-teduh.gpx', toGpx(`Rute teduh ${state.area.name}, ${fmtClock(state.minutes)}`, res.guide), 'application/gpx+xml'),
    });
    setRouteTools(true);
  } catch (err) {
    if (isAbort(err)) return;
    state.route = null;
    setRouteTools(false);
    ui.result.innerHTML = `<p class="error">${escapeHtml(err.message)}</p>`;
  } finally {
    setBusy(-1);
  }
};
const scheduleRoute = (() => {
  let t;
  return (ms = 260) => { clearTimeout(t); t = setTimeout(runRoute, ms); };
})();

// ------------------------------------------------------------------ simulasi jalan 3D

async function startWalk() {
  if (!state.route) return toast('Pilih titik A dan B dulu.');
  stopWalk();
  togglePlay(false);
  setPicking(null);
  hover.remove();
  setBusy(1);
  try {
    await loadThree();
  } catch {
    setBusy(-1);
    return toast('Gagal memuat mesin 3D (three.js). Periksa koneksi.', { error: true });
  }
  setBusy(-1);
  if (!walkerLayer) {
    walkerLayer = new WalkerLayer(state.area.center);
    map.addLayer(walkerLayer);
  } else walkerLayer.setOrigin(state.area.center);
  const r = state.route;
  const routes = r.same ? { shady: flat(r.shadiest) } : { shady: flat(r.shadiest), fast: flat(r.fastest) };
  if (isMobile()) ui.panel.classList.add('is-collapsed');
  ui.hud.hidden = false;
  ui.hudVerdict.hidden = true;
  ui.walkPause.textContent = '❚❚';
  ui.stage.classList.add('is-walking');
  const startMin = state.minutes;
  const sim = new WalkSim({
    map, scene: state.scene, layer: walkerLayer, routes,
    startDate: dateAt(startMin),
    onSun: (sun, date, simMin) => {
      state.sun = sun;
      paintSun(startMin + simMin);
    },
    onTick: (st) => { city?.setFocus(st.lead); renderHud(st, startMin, r.same); },
    onEnd: (st) => endWalk(st, r.same),
  });
  state.walk = sim;
  ui.walkFollow.setAttribute('aria-pressed', 'true');
  document.querySelector('input[name=walk-speed][value="1.6"]').checked = true;
}

const WALK_NAMES = { shady: 'Rute teduh', fast: 'Rute tercepat' };
const fmtSec = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function renderHud(st, startMin, same) {
  ui.hudClock.textContent = fmtClock(Math.floor(startMin + st.simMin));
  ui.walkFollow.setAttribute('aria-pressed', String(st.follow));
  const rows = Object.entries(st.walkers).map(([k, w]) => {
    const pct = (100 * w.d) / w.length;
    const status = w.done ? 'Tiba' : w.exposed ? 'Terik' : 'Teduh';
    return `<div class="wrow wrow--${k}${w.exposed ? ' is-hot' : ''}${w.done ? ' is-done' : ''}">
      <span class="wrow__name"><i></i>${same ? 'Rute teduh' : WALK_NAMES[k]}</span>
      <span class="wrow__bar"><b style="width:${pct.toFixed(1)}%"></b></span>
      <span class="wrow__chip">${status}</span>
      <span class="wrow__meta">${fmtDistance(w.d)}, terik <b>${fmtSec(w.sunSec)}</b></span>
    </div>`;
  }).join('');
  ui.hudRows.innerHTML = rows;
}

function endWalk(st, same) {
  const { shady, fast } = st.walkers;
  let msg;
  if (same || !fast) msg = `Tiba dalam ${fmtNum(shady.arrive, 0)} menit dengan <b>${fmtSec(shady.sunSec)}</b> di bawah terik. Rute tercepat di sini sudah yang paling teduh.`;
  else {
    const dt = shady.arrive - fast.arrive;
    const saved = fast.sunSec - shady.sunSec;
    msg = saved > 20
      ? `Rute teduh tiba <b>${fmtNum(Math.max(0, dt), 1)} menit</b> lebih lambat, tetapi <b>${fmtSec(saved)}</b> lebih sedikit di bawah terik (berkurang ${fmtPct((100 * saved) / Math.max(1, fast.sunSec))}).`
      : `Selisih paparan kecil (${fmtSec(Math.max(0, saved))}). Pada jam ini kedua rute sama-sama ${shady.sunSec < 60 ? 'teduh' : 'terik'}.`;
  }
  ui.hudVerdict.innerHTML = msg;
  ui.hudVerdict.hidden = false;
  ui.walkPause.textContent = '↻';
}

function stopWalk() {
  if (!state.walk) return;
  state.walk.stop();
  state.walk = null;
  city?.setFocus(null);
  ui.hud.hidden = true;
  ui.stage.classList.remove('is-walking');
  if (state.scene) renderClock();
}

$('#walk-stop').addEventListener('click', () => {
  stopWalk();
  if (state.route) map.easeTo({ pitch: 50, duration: 700 });
});
ui.walkPause.addEventListener('click', () => {
  if (!state.walk) return;
  if (state.walk.finished) return startWalk();
  ui.walkPause.textContent = state.walk.togglePause() ? '▶' : '❚❚';
});
ui.walkFollow.addEventListener('click', () => {
  if (!state.walk) return;
  state.walk.setFollow(!state.walk.follow);
});
document.querySelectorAll('input[name=walk-speed]').forEach((r) => r.addEventListener('change', () => state.walk?.setSpeed(+r.value)));

// ------------------------------------------------------------------ alat analisis

const panes = $('.panes');
function scrollPane(el) {
  const top = el.getBoundingClientRect().top - panes.getBoundingClientRect().top + panes.scrollTop - 8;
  panes.scrollTo({ top, behavior: reduceMotion ? 'auto' : 'smooth' });
}

// ------------------------------------------------------------------ parkir, titik temu, tanam pohon

const lineFeatures = (segments) => segments.map((s) => ({ type: 'Feature', properties: { s: s.shade * 100 }, geometry: { type: 'LineString', coordinates: s.coords } }));
function label(text, cls) {
  const el = document.createElement('div');
  el.className = `pin ${cls}`;
  el.innerHTML = '<span></span>';
  el.firstChild.textContent = text;
  return el;
}

const parkTarget = new maplibregl.Marker({ element: Object.assign(document.createElement('div'), { className: 'park-pin' }) });
let parkPins = [];
async function runPark(lnglat = state.park?.at, { fit = true } = {}) {
  if (!lnglat) return;
  const area = state.area;
  const minutes = +document.querySelector('input[name=park-dur]:checked').value;
  if (fit) ui.parkOut.innerHTML = '<div class="skeleton" style="height:220px"></div>';
  state.park = { at: lnglat };
  parkTarget.setLngLat(lnglat).addTo(map);
  $('#park-addr').value = stopLabel(lnglat);
  try {
    const res = await api(`/api/areas/${area.id}/parkir?${new URLSearchParams({ at: lnglat.join(','), t: isoAt(), minutes })}`);
    if (area !== state.area || state.park?.at !== lnglat) return;
    parkPins.forEach((m) => m.remove());
    const focus = (i) => {
      ui.parkOut.querySelectorAll('.spots li').forEach((li, k) => li.classList.toggle('is-on', k === i));
      parkPins.forEach((m, k) => m.getElement().classList.toggle('is-on', k === i));
    };
    parkPins = res.spots.map((spot, i) => {
      const el = label(String(i + 1), 'pin--park');
      el.addEventListener('click', (e) => { e.stopPropagation(); focus(i); });
      return new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat(spot.at).addTo(map);
    });
    renderParking(ui.parkOut, res, {
      onPick: (i) => { focus(i); map.easeTo({ center: res.spots[i].at, zoom: Math.max(map.getZoom(), 17.6), duration: 700 }); },
    });
    focus(0);
    if (fit) fitRoute([lnglat, ...res.spots.map((x) => x.at)]);
  } catch (err) {
    ui.parkOut.innerHTML = `<p class="error">${escapeHtml(err.message)}</p>`;
  }
}
function clearPark() {
  state.park = null;
  parkTarget.remove();
  parkPins.forEach((m) => m.remove());
  parkPins = [];
  ui.parkOut.innerHTML = '';
  $('#park-addr').value = '';
}

let meetPin = null;
async function runMeet() {
  if (!state.from || !state.to) {
    clearMeet();
    ui.meetOut.innerHTML = '<p class="note">Pilih titik A untuk kamu dan titik B untuk temanmu.</p>';
    return;
  }
  const area = state.area;
  const key = `${state.from}|${state.to}`;
  const moved = state.meet !== key;
  if (moved) ui.meetOut.innerHTML = '<div class="skeleton" style="height:180px"></div>';
  try {
    const res = await api(`/api/areas/${area.id}/temu?${new URLSearchParams({ from: state.from.join(','), to: state.to.join(','), t: isoAt() })}`);
    if (area !== state.area || `${state.from}|${state.to}` !== key) return;
    state.meet = key;
    renderMeeting(ui.meetOut, res);
    map.getSource('meet').setData({ type: 'FeatureCollection', features: lineFeatures([...res.best.a.segments, ...res.best.b.segments]) });
    meetPin ??= new maplibregl.Marker({ element: label('Ketemu di sini', 'pin--meet'), anchor: 'bottom' });
    meetPin.setLngLat(res.best.at).addTo(map);
    showTabLayers();
    if (moved && state.tab === 'meet') fitRoute([...res.best.a.segments, ...res.best.b.segments].flatMap((x) => x.coords));
  } catch (err) {
    ui.meetOut.innerHTML = `<p class="error">${escapeHtml(err.message)}</p>`;
  }
}
function clearMeet() {
  state.meet = null;
  map.getSource('meet')?.setData(EMPTY);
  meetPin?.remove();
}

/** Perbarui hasil parkir/temu setelah jam atau titik berubah. */
const refreshSoon = debounce(() => {
  if (state.tab === 'meet') runMeet();
  if (state.tab === 'rain') runRainRoute();
  if (state.tab === 'park' && state.park) runPark(undefined, { fit: false });
}, 280);
function refreshEveryday() { refreshSoon(); }

function refreshTrees() {
  if (!state.scene) return;
  state.scene.setCommunity(state.reports, state.planned);
  city?.setTrees(state.scene.treeInstances(state.reports, state.planned));
  map.getSource('plan').setData({
    type: 'FeatureCollection',
    features: state.planned.map((t) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: state.scene.proj.inv(t.xy) } })),
  });
  drawShadows();
}
async function runPlant() {
  if (!state.from || !state.to) return;
  const area = state.area;
  ui.plantRun.disabled = true;
  ui.plantOut.innerHTML = '<div class="skeleton" style="height:190px"></div>';
  setBusy(1);
  try {
    const size = document.querySelector('input[name=plant-size]:checked').value;
    const res = await api(`/api/areas/${area.id}/tanam?${new URLSearchParams({ from: state.from.join(','), to: state.to.join(','), t: isoAt(), alpha: state.alpha, n: ui.plantN.value, size })}`);
    if (area !== state.area) return;
    state.plan = res;
    state.planned = [];
    renderPlanting(ui.plantOut, res);
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = '<button type="button" class="btn btn--ghost btn--sm" data-a="dl">Unduh titik (GeoJSON)</button><button type="button" class="btn btn--quiet btn--sm" data-a="rm">Cabut pohon</button>';
    row.querySelector('[data-a=dl]').addEventListener('click', () => download('usulan-pohon.geojson', JSON.stringify({
      type: 'FeatureCollection',
      features: res.trees.map((t, i) => ({ type: 'Feature', properties: { urutan: i + 1, jalan: t.street, ukuran: size, jari_tajuk_m: res.size.r, tinggi_m: res.size.h }, geometry: { type: 'Point', coordinates: t.at } })),
    }, null, 2), 'application/geo+json'));
    row.querySelector('[data-a=rm]').addEventListener('click', clearPlan);
    ui.plantOut.append(row);
    fitRoute(flat(state.route.shadiest));
    // pohon ditanam satu per satu supaya urutan prioritasnya terlihat
    const all = res.trees.map((t) => ({ xy: state.scene.proj.fwd(t.at), ...res.size }));
    const add = () => {
      if (state.plan !== res) return;
      state.planned = all.slice(0, reduceMotion ? all.length : state.planned.length + 1);
      refreshTrees();
      if (state.planned.length < all.length) setTimeout(add, 160);
    };
    setTimeout(add, reduceMotion ? 0 : 600);
  } catch (err) {
    ui.plantOut.innerHTML = `<p class="error">${escapeHtml(err.message)}</p>`;
  } finally {
    setBusy(-1);
    ui.plantRun.disabled = !state.route;
  }
}
function clearPlan() {
  if (!state.plan) return;
  state.plan = null;
  state.planned = [];
  ui.plantOut.innerHTML = '';
  refreshTrees();
}

$('#park-pick').addEventListener('click', () => setPicking('park'));
document.querySelectorAll('input[name=park-dur]').forEach((x) => x.addEventListener('change', () => runPark(undefined, { fit: false })));
ui.plantN.addEventListener('input', () => (ui.plantNOut.textContent = ui.plantN.value));
ui.plantRun.addEventListener('click', runPlant);

/** Tiap mode hanya menampilkan garis dan penanda miliknya sendiri. */
function showTabLayers() {
  if (!map.getLayer('meet')) return;
  const show = (ids, on) => ids.forEach((id) => map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'));
  const t = state.tab;
  show(['meet', 'meet-casing'], t === 'meet');
  show(['rain-route', 'rain-route-casing', 'rain-fast', 'refuge'], t === 'rain');
  show(['route-fast', 'route-shady', 'route-shady-casing', 'guide', 'guide-step'], !['meet', 'park', 'rain'].includes(t));
  for (const m of [...rainPins, ...refugePins]) m.getElement().style.display = t === 'rain' ? '' : 'none';
  if (meetPin) meetPin.getElement().style.display = t === 'meet' ? '' : 'none';
  for (const m of [...parkPins, parkTarget]) m.getElement().style.display = t === 'park' ? '' : 'none';
  for (const m of Object.values(pins)) m.getElement().style.display = t === 'park' ? 'none' : '';
}

const dimEdges = (on) => map.setPaintProperty('edges', 'line-opacity', on ? 0.12 : ['interpolate', ['linear'], ['zoom'], 13, 0.55, 16, 0.9]);

async function runLens(lnglat) {
  selectTab($('#tab-tools'));
  lensPin.setLngLat(lnglat).addTo(map);
  ui.lensOut.innerHTML = '<div class="skeleton" style="height:280px"></div>';
  scrollPane($('#tool-lens'));
  try {
    const q = new URLSearchParams({ at: lnglat.join(','), t: isoAt() });
    const res = await api(`/api/areas/${state.area.id}/skyview?${q}`);
    const [lng, lat] = state.area.center;
    renderSkyLens(ui.lensOut, res, { lat, lng, tz: tz(), ymd: state.ymd, nowMinutes: state.minutes });
    // isovist: batas pandang ke dinding terdekat per 2°
    const o = state.scene.proj.fwd(lnglat);
    const ring = res.isovist.map((d, i) => {
      const a = (i * res.azStep * Math.PI) / 180;
      return state.scene.proj.inv([o[0] + Math.sin(a) * Math.min(d, 180), o[1] + Math.cos(a) * Math.min(d, 180)]);
    });
    ring.push(ring[0]);
    map.getSource('isovist').setData({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } });
    map.easeTo({ center: lnglat, zoom: Math.max(map.getZoom(), 16.6), duration: 700 });
  } catch (err) {
    ui.lensOut.innerHTML = `<p class="error">${escapeHtml(err.message)}</p>`;
  }
}

let reachAnim = 0;
async function runReach(lnglat) {
  selectTab($('#tab-tools'));
  reachPin.setLngLat(lnglat).addTo(map);
  const minutes = +document.querySelector('input[name=reach-min]:checked').value;
  ui.reachOut.innerHTML = '<div class="skeleton" style="height:90px"></div>';
  try {
    const q = new URLSearchParams({ from: lnglat.join(','), t: isoAt(), minutes });
    const res = await api(`/api/areas/${state.area.id}/reach?${q}`);
    const edges = state.scene.payload.edges;
    const features = res.edges.map(([i, d, sun]) => ({ type: 'Feature', properties: { d, sun }, geometry: { type: 'LineString', coordinates: edges[i].g } }));
    map.getSource('reach').setData({ type: 'FeatureCollection', features });
    dimEdges(true);
    const max = minutes * 75;
    const anim = ++reachAnim;
    const t0 = performance.now();
    const dur = reduceMotion ? 1 : 1800;
    const step = (now) => {
      if (anim !== reachAnim) return;
      const t = Math.min(1, (now - t0) / dur);
      const d = max * (1 - (1 - t) ** 2);
      for (const id of ['reach', 'reach-glow']) map.setFilter(id, ['<=', ['get', 'd'], d]);
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    const coolPct = res.totalMeters ? (100 * res.coolMeters) / res.totalMeters : 0;
    const night = res.sun.altitude <= 2;
    ui.reachOut.innerHTML = `
      <div class="reach-stats">
        <div><b>${fmtDistance(res.totalMeters)}</b><small>ruas jalan terjangkau dalam ${minutes} menit</small></div>
        <div><b>${night ? '100%' : fmtPct(coolPct)}</b><small>terjangkau dengan terik kurang dari 1 menit</small></div>
      </div>
      <div class="reach-key"><span><i style="background:#07544f"></i>paling lama 1 menit terik</span><span><i style="background:#ffab2e"></i>1–3 menit</span><span><i style="background:#f4511e"></i>lebih dari 3</span></div>
      <button type="button" class="btn btn--quiet btn--sm" id="reach-clear">Hapus jangkauan</button>
      <p class="tool__hint">${night ? 'Matahari sudah terbenam, seluruh jaringan teduh.' : 'Setiap ruas diwarnai menurut total meter di bawah terik pada jalur terteduh dari titik asal.'}</p>`;
    $('#reach-clear').addEventListener('click', () => { reachAnim++; map.getSource('reach').setData(EMPTY); dimEdges(false); reachPin.remove(); ui.reachOut.innerHTML = ''; });
    const b = features.flatMap((f) => f.geometry.coordinates).reduce((bb, c) => bb.extend(c), new maplibregl.LngLatBounds(lnglat, lnglat));
    map.fitBounds(b, { padding: isMobile() ? 20 : 60, duration: 800, maxZoom: 17 });
  } catch (err) {
    ui.reachOut.innerHTML = `<p class="error">${escapeHtml(err.message)}</p>`;
  }
}

async function runAnnual() {
  if (!state.from || !state.to) return;
  ui.annualOut.innerHTML = '<div class="skeleton" style="height:230px"></div><p class="tool__hint">Menghitung 12 bulan × 13 jam bayangan…</p>';
  scrollPane($('#tool-annual'));
  try {
    const q = new URLSearchParams({ from: state.from.join(','), to: state.to.join(','), t: isoAt(), alpha: state.alpha });
    const res = await api(`/api/areas/${state.area.id}/annual?${q}`);
    renderAnnual(ui.annualOut, res, {
      month: +state.ymd.slice(5, 7), hour: Math.round(state.minutes / 60),
      onPick: (m, h) => setTime(h * 60, { ymd: `${res.year}-${String(m).padStart(2, '0')}-15` }),
    });
  } catch (err) {
    ui.annualOut.innerHTML = `<p class="error">${escapeHtml(err.message)}</p>`;
  }
}

function clearAnalysis() {
  reachAnim++;
  map.getSource('reach')?.setData(EMPTY);
  if (map.getLayer('edges')) dimEdges(false);
  map.getSource('isovist')?.setData(EMPTY);
  lensPin.remove();
  reachPin.remove();
  ui.lensOut.innerHTML = '';
  ui.reachOut.innerHTML = '';
  ui.annualOut.innerHTML = '';
  clearPark();
  clearMeet();
  clearRain();
  ui.meetOut.innerHTML = '';
  state.plan = null;
  state.planned = [];
  map.getSource('plan')?.setData(EMPTY);
  ui.plantOut.innerHTML = '';
}

$('#lens-pick').addEventListener('click', () => setPicking('lens'));
$('#reach-pick').addEventListener('click', () => setPicking('reach'));
ui.annualRun.addEventListener('click', runAnnual);

// ------------------------------------------------------------------ hujan

const rainUi = { forecast: $('#rain-forecast'), route: $('#rain-route'), refuge: $('#refuge-out'), hint: $('#rain-hint'), notify: $('#rain-notify'), out: $('#r-rain') };
const rainFx = new RainFx($('#rain-fx'), map, { still: reduceMotion });

function weatherNow(minutes = state.minutes) {
  return state.weather?.slots ? slotAt(state.weather.slots, dateAt(minutes).valueOf()) : null;
}

async function loadWeather({ quiet = false } = {}) {
  const area = state.area;
  if (!quiet) renderRain();
  try {
    const wx = await api(`/api/areas/${area.id}/cuaca`);
    if (area !== state.area) return;
    state.weather = { ...wx, loadedAt: Date.now() };
    state.rainKey = null;
  } catch (err) {
    if (area !== state.area) return;
    if (!state.weather?.slots) state.weather = { error: err.message };
  }
  renderRain();
  if (state.tab === 'rain') { fetchExposure(); refreshEveryday(); }
  maybeNotify();
}

/** Bagian yang hanya bergantung pada prakiraan dan jam: murah, dipanggil tiap jam digeser. */
const renderRain = rafOnce(() => {
  if (!state.area || !state.scene) return;
  const wx = state.weather, s = weatherNow(), wet = !!s && rainState(s) !== 'kering';
  rainUi.out.textContent = s ? `${s.p}%` : '—';
  rainUi.hint.hidden = !wet;
  if (wet) rainUi.hint.innerHTML = `<b>Peluang hujan ${s.p}% pukul ${fmtClock(state.minutes)}</b><span>Lihat rute yang terlindung</span>`;
  const key = wx?.slots ? `${state.area.id}|${state.ymd}|${wx.loadedAt}` : '';
  if (state.rainBars !== key) {
    state.rainBars = key;
    const start = dayStart(state.ymd, tz());
    arc.setRain(key ? Array.from({ length: 18 }, (_, i) => 300 + i * 60).map((minutes) => ({ minutes, p: slotAt(wx.slots, start + minutes * 60_000)?.p ?? 0 })) : null);
  }
  if (state.tab !== 'rain') return;
  rainFx.set(wet ? s : null);
  applyAtmo();
  if (wx?.error) {
    rainUi.forecast.innerHTML = `<h2>Prakiraan belum bisa diambil</h2><p class="error">${escapeHtml(wx.error)}</p><div class="row"><button type="button" class="btn btn--ghost">Coba lagi</button></div>`;
    rainUi.forecast.querySelector('button').addEventListener('click', () => { state.weather = null; loadWeather(); });
  } else if (!wx) rainUi.forecast.innerHTML = '<div class="skeleton" style="height:260px"></div>';
  else {
    const focus = document.activeElement?.closest?.('#rain-forecast [data-h]')?.dataset.h;
    const news = state.reports.filter((r) => r.kind === 'hujan' && Date.now() - Date.parse(r.createdAt) < 3_600_000).length;
    renderForecast(rainUi.forecast, { ...wx, news }, {
      ymd: state.ymd, minutes: state.minutes, tz: tz(), now: Date.now(),
      onTime: (m) => { stopWalk(); setTime(m); },
      onDay: (ymd) => { const n = nowInTz(tz()); setTime(ymd === n.ymd ? n.minutes : state.minutes, { ymd }); },
    });
    if (focus) rainUi.forecast.querySelector(`[data-h="${focus}"]`)?.focus();
  }
});

const paintEdges = (rain) => map.setPaintProperty('edges', 'line-color', rain ? coverRamp() : shadeRamp());

/** Masuk atau keluar mode hujan: garis jalan, legenda, langit, dan rintiknya ikut berganti. */
function setRainMode() {
  const on = state.tab === 'rain';
  $('#legend-title').textContent = on ? 'Terlindung dari hujan' : 'Teduh di trotoar';
  $('#legend-lo').textContent = on ? 'Kena hujan' : 'Terik';
  $('#legend-hi').textContent = on ? 'Terlindung' : 'Teduh';
  $('#legend-ramp').classList.toggle('is-hujan', on);
  $('#app').classList.toggle('is-hujan', on);
  if (!on) rainFx.set(null);
  renderRain();
  if (!state.scene) return;
  applyAtmo();
  fetchExposure();
}

const refugeMarker = (p) => new maplibregl.Marker({ element: Object.assign(document.createElement('div'), { className: `teduhan${p.sure ? '' : ' teduhan--cek'}` }) }).setLngLat(p.at).addTo(map);

async function runRainRoute() {
  if (!state.area || !state.weather?.slots) return;
  if (!state.from || !state.to) {
    clearRainRoute();
    rainUi.route.innerHTML = '<p class="isi">Isi alamat asal dan tujuan di atas untuk tahu jam berangkat yang kering, rute yang terlindung, dan tempat berteduh di jalannya.</p>';
    return;
  }
  const area = state.area, stops = `${area.id}|${state.from}|${state.to}`, key = `${stops}|${state.ymd}|${state.minutes}`;
  if (state.rainKey === key) return;
  state.rainKey = key;
  if (state.rainStops !== stops) rainUi.route.innerHTML = '<div class="skeleton" style="height:200px"></div>';
  try {
    const res = await api(`/api/areas/${area.id}/hujan/rute?${new URLSearchParams({ from: state.from.join(','), to: state.to.join(','), t: isoAt() })}`);
    if (state.rainKey !== key) return;
    state.rainStops = stops;
    map.getSource('rain-route').setData({ type: 'FeatureCollection', features: lineFeatures(res.driest.segments) });
    map.getSource('rain-fast').setData(res.same ? EMPTY : { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: flat(res.fastest) } });
    rainPins.forEach((m) => m.remove());
    rainPins = res.driest.list.map(refugeMarker);
    renderRainRoute(rainUi.route, res, {
      tz: tz(), now: Date.now(), onTime: (m) => setTime(m),
      onFocus: (kind) => fitRoute(flat(res[kind])),
      onRefuge: (h) => {
        rainPins.forEach((m, i) => m.getElement().classList.toggle('is-on', res.driest.list[i] === h));
        map.easeTo({ center: h.at, zoom: Math.max(map.getZoom(), 17.6), duration: reduceMotion ? 0 : 700 });
      },
    });
    showTabLayers();
  } catch (err) {
    if (state.rainKey !== key) return;
    clearRainRoute();
    rainUi.route.innerHTML = `<p class="error">${escapeHtml(err.message)}</p>`;
  }
}
function clearRainRoute() {
  state.rainKey = state.rainStops = null;
  for (const id of ['rain-route', 'rain-fast']) map.getSource(id)?.setData(EMPTY);
  rainPins.forEach((m) => m.remove());
  rainPins = [];
}
function clearRain() {
  clearRainRoute();
  map.getSource('refuge')?.setData(EMPTY);
  refugePins.forEach((m) => m.remove());
  refugePins = [];
  rainUi.route.innerHTML = rainUi.refuge.innerHTML = '';
  $('#refuge-addr').value = '';
}

async function runRefuge(lnglat) {
  if (state.tab !== 'rain') selectTab($('#tab-rain'));
  const area = state.area;
  rainUi.refuge.innerHTML = '<div class="skeleton" style="height:150px"></div>';
  $('#refuge-addr').value = stopLabel(lnglat);
  try {
    const res = await api(`/api/areas/${area.id}/berteduh?at=${lnglat.join(',')}`);
    if (area !== state.area) return;
    refugePins.forEach((m) => m.remove());
    const here = new maplibregl.Marker({ element: Object.assign(document.createElement('div'), { className: 'park-pin' }) }).setLngLat(lnglat).addTo(map);
    refugePins = [here, ...res.places.map(refugeMarker)];
    const go = (p) => {
      map.getSource('refuge').setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [lnglat, ...p.coords] } });
      refugePins.slice(1).forEach((m, i) => m.getElement().classList.toggle('is-on', res.places[i] === p));
      fitRoute([lnglat, ...p.coords]);
    };
    renderRefuges(rainUi.refuge, res, { onPick: go });
    if (res.places.length) go(res.places[0]);
    else map.getSource('refuge').setData(EMPTY);
    scrollPane($('.sos'));
  } catch (err) {
    rainUi.refuge.innerHTML = `<p class="error">${escapeHtml(err.message)}</p>`;
  }
}

$('#refuge-gps').addEventListener('click', async ({ currentTarget: b }) => {
  b.disabled = true;
  let at = null;
  try { at = await currentPosition(); } catch (err) { toast(`${err.message} Klik saja tempatmu di peta.`, { ms: 6000 }); }
  b.disabled = false;
  if (at) usePoint('refuge', { lnglat: at, label: 'Lokasimu' });
  else setPicking('refuge');
});
rainUi.hint.addEventListener('click', () => selectTab($('#tab-rain')));
document.querySelectorAll('[data-lapor]').forEach((b) => b.addEventListener('click', () => { setPicking('report'); reportKind = b.dataset.lapor; }));

// --- kabar sebelum hujan, selama halaman terbuka
const NOTIFY_KEY = 'teduh:kabar-hujan';
let notified = 0;
function maybeNotify() {
  if (!rainUi.notify.checked || !state.weather?.slots) return;
  const now = Date.now(), st = rainStory(state.weather.slots, now);
  if (st?.now !== 'kering' || !st.spell || st.spell.p < 50 || st.spell.start - now > 45 * 60_000) return;
  if (Math.abs(notified - st.spell.start) < 3_600_000) return;
  notified = st.spell.start;
  const kind = rainClass(st.spell.r);
  const body = `${kind.key === 'kering' ? 'Hujan' : kind.label} diperkirakan mulai ${fmtClock(st.spell.start / 60_000 + tz() * 60)} di ${state.area.name}, peluang ${st.spell.p}%.`;
  toast(body, { ms: 12_000 });
  try {
    if (Notification.permission === 'granted') new Notification('Sebentar lagi hujan', { body, icon: '/favicon.svg', tag: 'teduh-hujan' });
  } catch { /* sebagian ponsel tidak mengizinkan notifikasi dari halaman biasa */ }
}
try { rainUi.notify.checked = localStorage.getItem(NOTIFY_KEY) === '1'; } catch { /* penyimpanan dimatikan */ }
rainUi.notify.addEventListener('change', async () => {
  const on = rainUi.notify.checked;
  try { localStorage.setItem(NOTIFY_KEY, on ? '1' : '0'); } catch { /* penyimpanan dimatikan */ }
  if (!on) return;
  const ok = 'Notification' in window && (await Notification.requestPermission()) === 'granted';
  toast(ok ? 'Siap. Kamu dikabari sebelum hujan selama halaman ini terbuka.' : 'Izin notifikasi tidak diberikan, jadi kabarnya hanya muncul di halaman ini.');
  maybeNotify();
});
setInterval(() => {
  if (state.area && Date.now() - (state.weather?.loadedAt ?? 0) > 9 * 60_000 && (!document.hidden || rainUi.notify.checked)) loadWeather({ quiet: true });
  else maybeNotify();
}, 60_000);

// ------------------------------------------------------------------ laporan & mode klik

const PICK_TEXT = {
  report: 'Klik lokasi di peta untuk menandai',
  lens: 'Klik titik untuk melihat langit di atasnya',
  reach: 'Klik titik asal perjalanan',
  park: 'Klik tempat yang mau kamu datangi',
  refuge: 'Klik tempat kamu kehujanan',
  from: 'Klik titik berangkat',
  to: 'Klik tujuan',
};

let formPopup = null, reportKind;
function setPicking(mode) {
  state.picking = mode;
  ui.banner.hidden = !mode || mode === 'from' || mode === 'to';
  $('#map').classList.toggle('is-picking', !!mode);
  reportKind = undefined;
  if (mode) ui.bannerText.textContent = PICK_TEXT[mode];
  if (mode && isMobile()) ui.panel.classList.add('is-collapsed');
  renderStops();
}

function openReportForm(lngLat) {
  const kind = reportKind;
  setPicking(null);
  formPopup?.remove();
  const close = () => formPopup?.remove();
  const form = buildReportForm({
    kinds: state.kinds, areaId: state.area.id, lngLat, kind,
    onCancel: close,
    onDone: (report, affectsShade) => {
      close();
      state.reports.unshift(report);
      renderReports();
      renderRain();
      state.rainKey = null; // genangan & kanopi mengubah rute hujan
      refreshEveryday();
      if (affectsShade) {
        refreshTrees();
        fetchExposure();
        if (state.from && state.to) scheduleRoute(0);
        toast('Terima kasih! Naungan baru langsung ikut dihitung dalam bayangan dan rute.');
      } else toast('Terima kasih! Laporan tersimpan dan terlihat oleh semua orang.');
    },
  });
  formPopup = new maplibregl.Popup({ maxWidth: '300px', offset: 8 }).setLngLat(lngLat).setDOMContent(form).addTo(map);
  // formulirnya tinggi: naikkan titik supaya tidak tertutup dok jam
  map.easeTo({ center: lngLat, offset: [0, isMobile() ? -40 : -170], duration: reduceMotion ? 0 : 500 });
}

function renderReports() {
  map.getSource('reports')?.setData(reportsGeoJSON(state.reports, state.kinds));
  renderReportList(ui.reports, state.reports, state.kinds, {
    onFocus: (r) => map.flyTo({ center: [r.lng, r.lat], zoom: 18, duration: 800 }),
    onConfirmed: (id, confirms) => {
      const r = state.reports.find((x) => x.id === id);
      if (r) r.confirms = confirms;
      renderReports();
    },
  });
}

map.on('click', 'reports', (e) => {
  if (state.picking) return;
  const p = e.features[0].properties;
  new maplibregl.Popup({ offset: 10, maxWidth: '260px' })
    .setLngLat(e.features[0].geometry.coordinates)
    .setHTML(`<div class="pop"><h4>${escapeHtml(p.title)}</h4>${p.note ? `<p>${escapeHtml(p.note)}</p>` : ''}<p class="muted">${p.confirms ? `${p.confirms} konfirmasi` : 'Laporan warga'}</p></div>`)
    .addTo(map);
});
map.on('mouseenter', 'reports', () => (map.getCanvas().style.cursor = 'pointer'));
map.on('mouseleave', 'reports', () => (map.getCanvas().style.cursor = ''));

function offerExplore(lngLat) {
  const el = document.createElement('div');
  el.className = 'pop pop--explore';
  const ok = inIndonesia([lngLat.lng, lngLat.lat]);
  el.innerHTML = ok
    ? `<h4>Hitung teduh di sini?</h4><p>Gedungnya sudah tampil 3D. Untuk rute, parkir, dan persen teduh, Teduh perlu mengolah jalan dan pohon di sekitar titik ini (±1,3 km).</p><button type="button" class="btn btn--sm btn--sun">Petakan keteduhan di sini</button>`
    : '<h4>Di luar Indonesia</h4><p>Teduh saat ini mencakup seluruh wilayah Indonesia.</p>';
  const pop = new maplibregl.Popup({ offset: 8, maxWidth: '260px' }).setLngLat(lngLat).setDOMContent(el).addTo(map);
  el.querySelector('button')?.addEventListener('click', () => { pop.remove(); exploreAt([lngLat.lng, lngLat.lat]); });
}

map.on('click', (e) => {
  if (!state.area || state.walk) return;
  const placeHit = map.queryRenderedFeatures(e.point, { layers: ['places'] }).find((f) => !f.properties.current);
  if (placeHit && !state.picking) return loadArea(placeHit.properties.id);
  if (!state.picking && map.queryRenderedFeatures(e.point, { layers: ['reports'] }).length) return;
  const p = [e.lngLat.lng, e.lngLat.lat];
  if (!inBox(state.area.bbox, p)) {
    if (state.picking) toast('Titik itu di luar area yang dipetakan. Pilih di dalam kotak bergaris.');
    else offerExplore(e.lngLat);
    return;
  }
  const mode = state.picking;
  if (mode === 'report') return openReportForm(e.lngLat);
  if (mode === 'lens') { setPicking(null); return runLens(p); }
  if (mode === 'reach') { setPicking(null); return runReach(p); }
  if (mode === 'refuge') { setPicking(null); return runRefuge(p); }
  if (mode === 'park' || (!mode && state.tab === 'park')) { setPicking(null); return runPark(p); }
  if (mode === 'from' || mode === 'to') return setStop(mode, p);
  if (!state.from) return setStop('from', p);
  setStop('to', p);
});

// ------------------------------------------------------------------ jelajah seluruh Indonesia

function placesGeoJSON() {
  const seen = new Set();
  const features = [];
  const add = (a, featured) => {
    if (seen.has(a.id)) return;
    seen.add(a.id);
    features.push({
      type: 'Feature',
      properties: { id: a.id, name: a.name, city: a.city, label: featured ? `${a.city}` : a.name, featured, current: a.id === state.area?.id },
      geometry: { type: 'Point', coordinates: a.center },
    });
  };
  state.featured.forEach((a) => add(a, true));
  state.explored.forEach((a) => add(a, false));
  return { type: 'FeatureCollection', features };
}
const refreshPlaces = () => {
  map.getSource('places')?.setData(placesGeoJSON());
  finder.setAreas(state.featured, state.explored);
};

const SCAN_ORDER = ['unduh', 'nama', 'olah', 'muat'];
function scanStep(k) {
  const idx = SCAN_ORDER.indexOf(k);
  ui.scanSteps.querySelectorAll('li').forEach((li, i) => {
    li.classList.toggle('is-done', i < idx);
    li.classList.toggle('is-active', i === idx);
  });
}
function stepFromMessage(m = '') {
  if (/nama/i.test(m)) return 'nama';
  if (/Mengolah/i.test(m)) return 'olah';
  return 'unduh';
}

let scanRaf = 0;
function animateScan(bbox) {
  const [w, s, e, n] = bbox;
  const t0 = performance.now();
  const id = ++scanRaf;
  const loop = (now) => {
    if (id !== scanRaf) return;
    const t = ((now - t0) / 2200) % 1;
    const x = w + (e - w) * t;
    map.getSource('scan')?.setData({
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] } },
        { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[x, s], [x, n]] } },
      ],
    });
    map.setPaintProperty('scan-fill', 'fill-opacity', 0.05 + 0.05 * Math.sin(now / 300));
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
function endScan() {
  scanRaf++;
  map.getSource('scan')?.setData(EMPTY);
  ui.scan.classList.add('is-leaving');
  setTimeout(() => { ui.scan.hidden = true; ui.scan.classList.remove('is-leaving'); }, 350);
}

/** opts: to = titik kedua yang harus ikut termuat, id = area tertentu, carry = titik yang dipasang setelah area terbuka */
async function exploreAt(lnglat, label, { to, id, carry, then } = {}) {
  closeFinder();
  if (!inIndonesia(lnglat)) return toast('Teduh mencakup wilayah Indonesia saja.', { error: true });
  if (!to && !id && state.area && inBox(state.area.bbox, lnglat)) {
    then?.();
    map.flyTo({ center: lnglat, zoom: Math.max(map.getZoom(), 16.2), pitch: 50, duration: 1200 });
    return;
  }
  if (state.exploring) return toast('Masih memetakan lokasi sebelumnya. Tunggu sebentar.');
  stopWalk();
  let res;
  try {
    res = await api('/api/explore', { method: 'POST', body: id ? { id } : { lng: lnglat[0], lat: lnglat[1], to } });
  } catch (err) {
    return toast(err.message, { error: true, ms: 6000 });
  }
  const opened = async (fresh) => {
    await loadArea(res.id, { focus: lnglat, fresh, then, ...carry });
    if (state.area?.id === res.id) then?.();
  };
  if (res.status === 'ready') return opened(false);

  const cell = cellFromId(res.id);
  state.exploring = res.id;
  ui.exploreHere.hidden = true;
  ui.scan.hidden = false;
  ui.scanTitle.textContent = label ? `Memetakan ${label}` : 'Memetakan lokasi baru';
  ui.scanMsg.textContent = res.message || 'Menyiapkan…';
  scanStep('unduh');
  animateScan(cell.bbox);
  map.flyTo({ center: cell.center, zoom: 14.6, pitch: 40, bearing: 0, duration: reduceMotion ? 0 : 2200, essential: true });
  const t0 = Date.now();
  const tick = setInterval(() => (ui.scanTime.textContent = `${Math.round((Date.now() - t0) / 1000)} dtk`), 500);
  try {
    for (;;) {
      await new Promise((r) => setTimeout(r, 1500));
      const st = await api(`/api/explore/${res.id}`);
      if (st.status === 'ready') break;
      if (st.status === 'error') throw new Error(st.error);
      if (st.status === 'none') throw new Error('Pekerjaan pemetaan hilang. Coba lagi.');
      ui.scanMsg.textContent = st.message;
      scanStep(stepFromMessage(st.message));
    }
    scanStep('muat');
    ui.scanMsg.textContent = 'Menghitung bayangan pertama…';
    const { explored } = await api('/api/areas');
    state.explored = explored;
    await opened(true);
  } catch (err) {
    toast(`Gagal memetakan: ${err.message}`, { error: true, ms: 8000 });
  } finally {
    clearInterval(tick);
    state.exploring = null;
    endScan();
    updateExploreHere();
    if (state.scene) renderStops();
  }
}

function updateExploreHere() {
  if (!state.area) return;
  const c = map.getCenter();
  const p = [c.lng, c.lat];
  const outside = !inBox(state.area.bbox, p, 0.002);
  const show = outside && map.getZoom() >= 12.5 && inIndonesia(p) && !state.exploring && !state.walk;
  if (show === !ui.exploreHere.hidden) return;
  ui.exploreHere.hidden = !show;
}
map.on('moveend', updateExploreHere);
ui.exploreHere.addEventListener('click', () => {
  const c = map.getCenter();
  exploreAt([c.lng, c.lat]);
});

// --- titik lewat alamat: semua yang bisa diklik di peta juga bisa diketik

function viewCenter() {
  const c = map.getCenter();
  return map.getZoom() < 8 ? state.area?.center : [c.lng, c.lat];
}

let namesFor = null, names = [];
/** Nama jalan, gedung & fasilitas di kawasan yang terbuka, untuk saran seketika. */
function localNames() {
  if (namesFor === state.scene) return names;
  namesFor = state.scene;
  const { edges, buildings, pois } = state.scene.payload, label = `Di kawasan ini, ${state.area.city}`;
  const streets = new Map();
  for (const e of edges) {
    const p = e.g[e.g.length >> 1];
    if (e.n && inBox(state.area.bbox, p, -0.0003)) streets.set(e.n, [...(streets.get(e.n) || []), p]);
  }
  names = [...streets].map(([name, pts]) => {
    // titik ruas yang paling dekat ke tengah jalannya
    const mid = pts.reduce((m, p) => [m[0] + p[0] / pts.length, m[1] + p[1] / pts.length], [0, 0]);
    const [lng, lat] = pts.reduce((a, b) => (Math.hypot(a[0] - mid[0], a[1] - mid[1]) <= Math.hypot(b[0] - mid[0], b[1] - mid[1]) ? a : b));
    return { name, label, type: 'street', lng, lat };
  });
  for (const b of buildings) {
    if (!b.n) continue;
    const ring = b.r, c = ring.reduce((m, p) => [m[0] + p[0] / ring.length, m[1] + p[1] / ring.length], [0, 0]);
    if (inBox(state.area.bbox, c)) names.push({ name: b.n, label, type: 'house', lng: c[0], lat: c[1] });
  }
  for (const p of pois) if (p.n && !names.some((x) => x.name === p.n)) names.push({ name: p.n, label, type: 'house', lng: p.p[0], lat: p.p[1] });
  return names;
}

const RUN_AT = {
  park: (p) => runPark(p),
  lens: (p) => { runLens(p); map.easeTo({ center: p, zoom: Math.max(map.getZoom(), 17), duration: reduceMotion ? 0 : 900 }); },
  reach: (p) => { runReach(p); map.easeTo({ center: p, duration: reduceMotion ? 0 : 900 }); },
  refuge: (p) => runRefuge(p),
  report: (p) => openReportForm(new maplibregl.LngLat(...p)),
};

/** Pasang titik dari alamat. Bila di luar kawasan yang terbuka, kawasannya dibuka atau dipetakan dulu. */
async function usePoint(kind, { lnglat, label, missing }) {
  if (!state.area) return toast('Peta masih dimuat. Coba sebentar lagi.');
  if (!inIndonesia(lnglat)) { renderStops(); return toast('Teduh mencakup wilayah Indonesia saja.', { error: true }); }
  if (state.exploring) { renderStops(); return toast('Masih memetakan lokasi sebelumnya. Tunggu sebentar.'); }
  if (label) rememberName(lnglat, label);
  if (missing) toast(`Nomor ${missing} belum tercatat di OpenStreetMap. Titiknya di ${label}; geser pin di peta bila perlu.`, { ms: 7000 });
  const inside = inBox(state.area.bbox, lnglat);

  if (kind !== 'from' && kind !== 'to') {
    const run = () => RUN_AT[kind](lnglat);
    return inside ? run() : exploreAt(lnglat, label, { then: run });
  }

  const other = state[kind === 'from' ? 'to' : 'from'];
  if (inside) {
    setStop(kind, lnglat);
    if (other) fitRoute([lnglat, other]);
    else map.easeTo({ center: lnglat, zoom: Math.max(map.getZoom(), 16), duration: reduceMotion ? 0 : 900 });
    return;
  }
  const far = other ? metersBetween(lnglat, other) : 0;
  if (far > MAX_WALK_M && kind === 'to') {
    renderStops();
    return toast(`${label || 'Tujuan itu'} berjarak ${fmtDistance(far)} dari titik A, terlalu jauh untuk jalan kaki. Batasnya ${fmtDistance(MAX_WALK_M)}.`, { error: true, ms: 8000 });
  }
  const keep = other && far <= MAX_WALK_M;
  ui[`${kind}Val`].value = label || '';
  await exploreAt(lnglat, label, { to: keep ? other : undefined, carry: { [kind]: lnglat, ...(keep ? { [kind === 'from' ? 'to' : 'from']: other } : {}) } });
  if (other && !keep && state.from === lnglat) toast('Titik B dikosongkan karena terlalu jauh dari titik A yang baru.', { ms: 6000 });
}

const boxes = {};
for (const [kind, sel, after] of [
  ['from', '#from-value', '#pick-from'], ['to', '#to-value', '#pick-to'],
  ['park', '#park-addr'], ['lens', '#lens-addr'], ['reach', '#reach-addr'], ['report', '#report-addr'], ['refuge', '#refuge-addr'],
]) {
  const input = $(sel);
  boxes[kind] = new AddressBox(input, {
    after: after ? $(after) : input.parentElement,
    near: viewCenter,
    local: () => (state.scene ? localNames() : []),
    onPick: async (r) => {
      if (kind !== 'from' && kind !== 'to') input.value = r.label || '';
      await usePoint(kind, r);
      // asal sudah terisi: lanjut ke kolom tujuan, kecuali pengguna sedang di kolom lain
      if (kind === 'from' && state.from && !state.to && !isMobile() && !document.activeElement?.matches('input, textarea')) ui.toVal.focus();
    },
    onMap: () => setPicking(kind),
    onOpen: () => { if (state.picking) setPicking(null); ui.panel.classList.remove('is-collapsed'); ui.panel.classList.add('is-typing'); },
    onClose: () => {
      ui.panel.classList.remove('is-typing');
      if (state.scene && (kind === 'from' || kind === 'to')) renderStops();
    },
    onError: (msg) => toast(msg, { error: true }),
  });
}

/** Kartu di lokasi yang dicari: langsung jadikan asal atau tujuan. */
let placePopup = null;
function placeCard(lnglat, label) {
  placePopup?.remove();
  rememberName(lnglat, label);
  const el = document.createElement('div');
  el.className = 'pop pop--place';
  el.innerHTML = `<h4>${escapeHtml(label)}</h4><div><button type="button" class="btn btn--sm btn--sun" data-k="to">Jalan ke sini</button><button type="button" class="btn btn--sm btn--ghost" data-k="from">Dari sini</button><button type="button" class="btn btn--sm btn--ghost" data-k="park">Parkir dekat sini</button></div>`;
  placePopup = new maplibregl.Popup({ offset: 8, maxWidth: '280px' }).setLngLat(lnglat).setDOMContent(el).addTo(map);
  el.addEventListener('click', (e) => {
    const k = e.target.closest('[data-k]')?.dataset.k;
    if (!k) return;
    placePopup.remove();
    selectTab(tabs.find((x) => x.id === (k === 'park' ? 'tab-park' : 'tab-route')));
    usePoint(k, { lnglat, label });
    if (k !== 'park' && !(state.from && state.to)) (k === 'to' ? ui.fromVal : ui.toVal).focus();
  });
}

// --- pencari tempat
const finder = new Finder(ui.finder, {
  onArea: (id) => { closeFinder(); loadArea(id); },
  near: viewCenter,
  onPlace: ({ lnglat, label, precise, error }) => {
    if (error) return toast(error, { error: true });
    exploreAt(lnglat, label, precise ? { then: () => placeCard(lnglat, label) } : {});
  },
});
function openFinder() {
  ui.finder.hidden = false;
  ui.placeBtn.setAttribute('aria-expanded', 'true');
  finder.render();
  requestAnimationFrame(() => ui.finder.querySelector('input').focus());
}
function closeFinder() {
  ui.finder.hidden = true;
  ui.placeBtn.setAttribute('aria-expanded', 'false');
}
ui.placeBtn.addEventListener('click', () => (ui.finder.hidden ? openFinder() : closeFinder()));
document.addEventListener('pointerdown', (e) => {
  if (!ui.finder.hidden && !ui.finder.contains(e.target) && !ui.placeBtn.contains(e.target)) closeFinder();
});

// ------------------------------------------------------------------ panel lapisan & kualitas data

function renderQuality() {
  const st = state.area.stats;
  const parts = [['t', st.heightFromTag], ['l', st.heightFromLevels], ['n', st.heightImputed ?? 0], ['e', st.heightEstimated]];
  const total = Math.max(1, st.buildings);
  const cal = state.area.calibration;
  ui.quality.innerHTML = `
    <h3>Seberapa bisa dipercaya?</h3>
    <p>Bayangan hanya seakurat tinggi bangunannya. Dari ${fmtNum(st.buildings)} bangunan di ${escapeHtml(state.area.name)}:</p>
    <div class="strip">${parts.map(([k, n]) => `<span style="width:${(100 * n) / total}%;background:${BUILDING_QUALITY[k]}"></span>`).join('')}</div>
    <ul>${parts.map(([k, n]) => `<li><i style="background:${BUILDING_QUALITY[k]}"></i>${QUALITY_LABEL[k]}<b>${fmtPct((100 * n) / total)}</b></li>`).join('')}</ul>
    ${cal?.spatial ? `<p>Uji silang (leave-one-out) pada ${fmtNum(cal.n)} bangunan bertag: galat rata-rata <b>${fmtNum(cal.spatial.mae, 1)} m</b>. <a href="/metode#tinggi">Cara mengukurnya</a></p>` : ''}
    ${state.area.featured === false ? '<p>Area jelajah otomatis: tinggi sebagian besar bangunan diestimasi dari jenis &amp; luasnya.</p>' : ''}
    <p>Bantu perbaiki data tinggi bangunan langsung di <a href="https://www.openstreetmap.org/#map=17/${state.area.center[1]}/${state.area.center[0]}" target="_blank" rel="noopener">OpenStreetMap</a>.</p>`;
}

document.querySelectorAll('[data-layer]').forEach((cb) => cb.addEventListener('change', () => {
  const id = cb.dataset.layer;
  map.setLayoutProperty(id, 'visibility', cb.checked ? 'visible' : 'none');
  if (['trees', 'buildings', 'shadows'].includes(id)) city?.setVisible(id, cb.checked);
  $('#legend').hidden = !$('[data-layer=edges]').checked;
}));
$('#pitch-toggle').addEventListener('change', (e) => map.easeTo({ pitch: e.target.checked ? 50 : 0, duration: 600 }));
$('#atmo-toggle').addEventListener('change', (e) => { state.atmo = e.target.checked; applyAtmo(); });
$('#quality-toggle').addEventListener('change', (e) => city?.setQuality(e.target.checked));

// ------------------------------------------------------------------ tab

const tabs = [...document.querySelectorAll('[role=tab]')];
function selectTab(tab) {
  for (const t of tabs) {
    const on = t === tab;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
    const pane = document.getElementById(t.getAttribute('aria-controls'));
    pane.hidden = !on;
    if (on) { pane.classList.remove('is-in'); void pane.offsetWidth; pane.classList.add('is-in'); }
  }
  const wasRain = state.tab === 'rain';
  state.tab = tab.id.slice(4);
  ui.stops.hidden = ['park', 'layers', 'reports'].includes(state.tab);
  $('.panes').scrollTop = 0;
  showTabLayers();
  if (wasRain !== (state.tab === 'rain')) setRainMode();
  refreshEveryday();
  syncUrl();
  if (isMobile()) ui.panel.classList.remove('is-collapsed');
}
tabs.forEach((t, i) => {
  t.addEventListener('click', () => selectTab(t));
  t.addEventListener('keydown', (e) => {
    const d = /Arrow(Right|Down)/.test(e.key) ? 1 : /Arrow(Left|Up)/.test(e.key) ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const next = tabs[(i + d + tabs.length) % tabs.length];
    selectTab(next);
    next.focus();
  });
});
addEventListener('resize', debounce(applyPadding, 150));

// ------------------------------------------------------------------ URL (tautan bisa dibagikan)

const syncUrl = debounce(() => {
  if (!state.area) return;
  const q = new URLSearchParams({ area: state.area.id, d: state.ymd, t: fmtClock(state.minutes).replace('.', ':') });
  if (state.from) q.set('from', state.from.map((v) => v.toFixed(5)).join(','));
  if (state.to) q.set('to', state.to.map((v) => v.toFixed(5)).join(','));
  if (state.alpha !== 3) q.set('alpha', state.alpha);
  if (state.tab === 'rain') q.set('mode', 'hujan');
  history.replaceState(null, '', `${location.pathname}?${q}`);
}, 300);

function readUrl() {
  const q = new URLSearchParams(location.search);
  const pt = (v) => {
    const p = v?.split(',').map(Number);
    return p?.length === 2 && p.every(Number.isFinite) ? p : null;
  };
  const t = q.get('t')?.match(/^(\d{1,2}):(\d{2})$/);
  return {
    area: q.get('area'),
    at: pt(q.get('at')),
    nama: q.get('nama')?.slice(0, 80) || null,
    ymd: /^\d{4}-\d{2}-\d{2}$/.test(q.get('d') || '') ? q.get('d') : null,
    minutes: t ? +t[1] * 60 + +t[2] : null,
    from: pt(q.get('from')),
    to: pt(q.get('to')),
    mode: q.get('mode') === 'hujan' ? 'rain' : q.get('mode'),
    park: pt(q.get('p')),
    alpha: q.has('alpha') ? Math.max(0, Math.min(8, +q.get('alpha') || 0)) : null,
  };
}

// ------------------------------------------------------------------ memuat area

async function loadArea(id, initial = {}) {
  togglePlay(false);
  stopWalk();
  formPopup?.remove();
  setPicking(null);
  closeFinder();
  const known = state.featured.find((a) => a.id === id) || state.explored.find((a) => a.id === id);
  if (initial.first || !state.area) {
    ui.loading.classList.remove('is-done');
    ui.loadingText.textContent = known ? `Memuat ${known.name}, ${known.city}…` : 'Memuat data kota…';
  }
  setBusy(1);
  try {
    let payload;
    try {
      payload = await api(`/api/areas/${id}`);
    } catch (err) {
      if (err.status === 404 && isCellId(id)) {
        // tautan ke sel yang belum dipetakan di server ini → petakan sekarang
        ui.loading.classList.add('is-done');
        return exploreAt(cellFromId(id).center, null, { id, carry: { from: initial.from, to: initial.to } });
      }
      throw err;
    }
    const [{ reports }] = await Promise.all([api(`/api/areas/${id}/reports`), mapReady]);
    const fresh = !state.area || state.area.id !== id;
    const meta = { ...payload.meta, ...(state.featured.find((a) => a.id === id) || {}), featured: !!state.featured.find((a) => a.id === id) };
    state.area = meta;
    state.scene = new ShadowScene(payload);
    state.reports = reports;
    state.scene.setCommunity(reports);
    state.route = null;
    if (fresh) {
      clearAnalysis();
      state.weather = null;
    }
    document.title = `${meta.name}, ${meta.city} — Teduh`;
    ui.placeName.textContent = meta.name;
    ui.placeCity.textContent = meta.province ? `${meta.city}, ${meta.province}` : meta.city;

    map.getSource('mask').setData(maskFeature(meta.bbox));
    map.getSource('buildings').setData(state.scene.buildings());
    map.getSource('trees').setData(state.scene.trees());
    looks = city ? city.setScene(state.scene, { animate: !reduceMotion }) : [];
    city?.setTrees(state.scene.treeInstances(reports));
    world?.setExclude(meta.bbox);
    map.getSource('pois').setData(state.scene.pois());
    edgesFC = state.scene.edges();
    map.getSource('edges').setData(edgesFC);
    map.getSource('route-fast').setData(EMPTY);
    map.getSource('route-shady').setData(EMPTY);
    walkerLayer?.setOrigin(meta.center);
    refreshPlaces();

    const pad = isMobile() ? 8 : 24;
    if (initial.first && !initial.focus) {
      // pembuka sinematik: dari peta Indonesia meluncur ke kota
      map.jumpTo({ center: [117.5, -2.5], zoom: 4.2, pitch: 0, bearing: 0 });
      // bila tautan membawa rute, bingkai rutenya; bila tidak, seluruh kawasan
      const cam = initial.from && initial.to
        ? map.cameraForBounds(new maplibregl.LngLatBounds(initial.from, initial.from).extend(initial.to), { padding: isMobile() ? 40 : 110, maxZoom: 16.6, bearing: -12 })
        : map.cameraForBounds(state.scene.bounds(), { padding: pad });
      setTimeout(() => map.flyTo({ ...cam, pitch: 52, bearing: -12, duration: reduceMotion ? 0 : 3200, curve: 1.6, essential: true }), 250);
    } else if (initial.from && initial.to) {
      const cam = map.cameraForBounds(new maplibregl.LngLatBounds(initial.from, initial.from).extend(initial.to), { padding: isMobile() ? 40 : 110, maxZoom: 16.8, bearing: -12 });
      map.flyTo({ ...cam, pitch: 52, bearing: -12, duration: reduceMotion ? 0 : 1800, essential: true });
    } else if (initial.focus) {
      map.flyTo({ center: initial.focus, zoom: 16.3, pitch: 52, bearing: -12, duration: reduceMotion ? 0 : 1800, essential: true });
    } else {
      const cam = map.cameraForBounds(state.scene.bounds(), { padding: pad });
      map.flyTo({ ...cam, pitch: 50, bearing: -10, duration: reduceMotion ? 0 : 1600, essential: true });
    }

    // waktu awal: dari URL, atau "sekarang" bila siang, atau 15.30
    const now = nowInTz(meta.tzOffset);
    state.ymd = initial.ymd || state.ymd || now.ymd;
    const [lng, lat] = meta.center;
    arc.key = null;
    arc.setDay(state.ymd, lat, lng, meta.tzOffset);
    let minutes = initial.minutes ?? state.minutes;
    if (initial.first && initial.minutes == null) {
      const { sunrise, sunset } = sunTimes(state.ymd, lat, lng, meta.tzOffset);
      const daylight = now.ymd === state.ymd && (initial.mode === 'rain' || (now.minutes > sunrise + 20 && now.minutes < sunset - 20));
      minutes = daylight ? now.minutes : 930;
      if (!daylight) setTimeout(() => toast(`Di ${meta.city} sekarang sedang gelap, jadi simulasi dimulai pukul 15.30.`), 1200);
    }

    const inside = (p) => (p && inBox(meta.bbox, p) ? p : null);
    state.from = inside(initial.from);
    state.to = inside(initial.to);
    renderStops();
    renderReports();
    renderQuality();
    setTime(minutes);
    if (fresh) loadWeather();
    if (state.from && state.to) scheduleRoute(0);
    else showEmpty();
    if (initial.fresh) toast(`${meta.name} siap. ${fmtNum(meta.stats.buildings)} bangunan, ${fmtNum(meta.stats.streetKm, 1)} km jalan. ${initial.from || initial.to || initial.then ? '' : 'Ketik alamat atau klik dua titik untuk rute teduh.'}`, { ms: 6000 });
  } catch (err) {
    toast(err.message, { error: true, ms: 8000 });
  } finally {
    setBusy(-1);
    ui.loading.classList.add('is-done');
    updateExploreHere();
  }
}

// ------------------------------------------------------------------ event UI

ui.time.addEventListener('input', () => { stopWalk(); setTime(+ui.time.value); });
ui.date.addEventListener('change', () => ui.date.value && setTime(state.minutes, { ymd: ui.date.value }));
ui.now.addEventListener('click', () => {
  const now = nowInTz(tz());
  setTime(now.minutes, { ymd: now.ymd });
});
ui.play.addEventListener('click', () => togglePlay());
document.querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('click', () => setPicking(state.picking === b.dataset.pick ? null : b.dataset.pick)));
$('#swap').addEventListener('click', () => {
  [state.from, state.to] = [state.to, state.from];
  clearPlan();
  renderStops();
  if (state.from && state.to) scheduleRoute(0);
  refreshEveryday();
  syncUrl();
});
$('#clear').addEventListener('click', clearRoute);
ui.alpha.addEventListener('input', () => {
  state.alpha = +ui.alpha.value;
  ui.alphaOut.textContent = ALPHA_LABEL[state.alpha];
  if (state.from && state.to) scheduleRoute();
  syncUrl();
});
ui.reportMode.addEventListener('click', () => setPicking('report'));
$('#mode-cancel').addEventListener('click', () => setPicking(null));
$('.panel__grip').addEventListener('click', () => ui.panel.classList.toggle('is-collapsed'));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { setPicking(null); formPopup?.remove(); closeFinder(); }
  if (e.target.matches('input, textarea, select')) return;
  if (e.key === '/' ) { e.preventDefault(); openFinder(); }
  if (e.key === ' ' && e.target === document.body) { e.preventDefault(); togglePlay(); }
});

// ------------------------------------------------------------------ mulai

if (new URLSearchParams(location.search).has('debug')) window.teduh = { city, looks: () => looks, map, state, runLens, runReach, runAnnual, exploreAt, loadArea, startWalk, setTime };

(async function boot() {
  try {
    const { areas, explored, reportKinds } = await api('/api/areas');
    state.featured = areas;
    state.explored = explored;
    state.kinds = reportKinds;
    await mapReady;
    addAppLayers();
    if (city) world = new WorldCity(map, city, { reach: isMobile() ? 0.7 : 1, animate: !reduceMotion });
    if (window.teduh) window.teduh.world = world;
    refreshPlaces();
    showTabLayers();
    const initial = readUrl();
    if (initial.alpha != null) {
      state.alpha = initial.alpha;
      ui.alpha.value = initial.alpha;
    }
    ui.alphaOut.textContent = ALPHA_LABEL[state.alpha];
    if (initial.at && !initial.area) {
      // datang dari pencarian di beranda: langsung petakan tempat itu
      ui.loading.classList.add('is-done');
      const { nama } = initial;
      await exploreAt(initial.at, nama, nama ? { then: () => placeCard(initial.at, nama) } : {});
      if (!state.area) await loadArea(areas[0].id, { first: true });
    } else {
      await loadArea(initial.area || areas[0].id, { ...initial, first: true });
      if (!state.area) await loadArea(areas[0].id, { first: true }); // tautan rusak: jangan biarkan peta kosong
    }
    // tautan dari beranda bisa langsung membuka satu mode
    const tab = tabs.find((x) => x.id === `tab-${initial.mode}`);
    if (tab) selectTab(tab);
    if (initial.mode === 'park' && initial.park) setTimeout(() => runPark(initial.park), reduceMotion ? 0 : 3600);
  } catch (err) {
    ui.loadingText.textContent = err.message;
    $('#retry').hidden = false;
    $('#retry').onclick = () => location.reload();
  }
})();
