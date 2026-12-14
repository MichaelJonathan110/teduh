// Jalur hari: satu pita yang sekaligus menjadi penggeser jam.
//   latar  = warna langit tiap jam, dari model atmosfer yang sama dengan peta
//   titik  = lintasan tinggi matahari
//   batang = % teduh rute terpilih pada jam itu
//   biru   = peluang hujan, turun dari tepi atas

import { sunPosition, localDate, sunTimes } from '/shared/solar.js';
import { atmosphereAt } from '../map/atmosphere.js';
import { fmtClock } from '../lib/format.js';

const T0 = 300, T1 = 1380; // 05.00–23.00, sama dengan rentang penggeser

export class SunArc {
  constructor(svg) {
    this.svg = svg;
    this.key = null;
    this.bars = null;
    new ResizeObserver(() => this.#draw()).observe(svg.parentElement);
  }

  /** Hitung ulang lintasan bila tanggal/lokasi berubah. */
  setDay(ymd, lat, lng, tz) {
    const key = `${ymd}|${lat}|${lng}`;
    if (key === this.key) return;
    this.key = key;
    this.times = sunTimes(ymd, lat, lng, tz);
    this.samples = [];
    for (let m = T0; m <= T1; m += 10) this.samples.push([m, sunPosition(localDate(ymd, m, tz), lat, lng).altitude]);
    this.#draw();
  }

  /** Tampilkan keteduhan rute per waktu ([{ minutes, shadiest }]), atau null. */
  setProfile(rows) {
    this.bars = rows;
    this.#draw();
  }

  /** Peluang hujan per jam ([{ minutes, p }]), atau null. */
  setRain(rows) {
    this.rain = rows;
    this.#draw();
  }

  #draw() {
    const box = this.svg.parentElement.getBoundingClientRect();
    if (!this.samples || !box.width) return;
    const W = box.width, H = box.height - 20;
    this.x = (m) => ((m - T0) / (T1 - T0)) * W;
    this.y = (alt) => H - 12 - (Math.max(alt, 0) / 90) * (H - 24);
    const stops = this.samples.filter((_, i) => i % 3 === 0).map(([m, a]) => {
      const c = atmosphereAt(a);
      return `<stop offset="${((m - T0) / (T1 - T0)).toFixed(3)}" stop-color="${a > 9 || a < -4 ? c.sky : c.horizon}"/>`;
    });
    const { sunrise, sunset, noon } = this.times;
    const every = W > 520 ? 1 : W > 260 ? 2 : 3;
    const labels = [];
    for (let h = 6; h <= 22; h += every) labels.push(`<text x="${this.x(h * 60).toFixed(1)}" y="${H + 15}" text-anchor="middle">${String(h).padStart(2, '0')}</text>`);
    const rows = this.bars || [];
    const gap = rows.length > 1 ? rows[1].minutes - rows[0].minutes : 30;
    const bw = Math.max(2, (gap / (T1 - T0)) * W - 3);
    const bars = rows.map((r) => {
      const h = (r.shadiest / 100) * (H - 6);
      return `<rect class="day__bar" data-m="${r.minutes}" x="${(this.x(r.minutes) - bw / 2).toFixed(1)}" y="${(H - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}"/>`;
    }).join('');
    const hw = (60 / (T1 - T0)) * W;
    const rain = (this.rain || []).filter((r) => r.p >= 30)
      .map((r) => `<rect class="day__rain" x="${(this.x(r.minutes) + 1).toFixed(1)}" y="0" width="${(hw - 2).toFixed(1)}" height="${((r.p / 100) * H * 0.42).toFixed(1)}"/>`).join('');
    const path = this.samples.filter(([, a]) => a > 0).map(([m, a]) => `${this.x(m).toFixed(1)},${this.y(a).toFixed(1)}`).join(' ');
    this.gap = gap;
    this.svg.setAttribute('viewBox', `0 0 ${W} ${box.height}`);
    this.svg.innerHTML = `
      <title>Terbit ${fmtClock(sunrise)}, tertinggi ${Math.round(noon.altitude)}° pukul ${fmtClock(noon.minutes)}, terbenam ${fmtClock(sunset)}</title>
      <defs><linearGradient id="sky-strip">${stops.join('')}</linearGradient><clipPath id="strip-clip"><rect width="${W}" height="${H}" rx="5"/></clipPath></defs>
      <g clip-path="url(#strip-clip)"><rect width="${W}" height="${H}" fill="url(#sky-strip)"/>${bars}${rain}<polyline class="day__curve" points="${path}"/></g>
      <rect class="day__frame" width="${W}" height="${H}" rx="5"/>
      ${labels.join('')}
      <line class="day__line" y1="0" y2="${H}"/><circle class="day__sun" r="9"/>`;
    this.line = this.svg.querySelector('.day__line');
    this.dot = this.svg.querySelector('.day__sun');
    if (this.now) this.setTime(...this.now);
  }

  setTime(minutes, altitude) {
    this.now = [minutes, altitude];
    if (!this.line) return;
    const x = this.x(Math.min(Math.max(minutes, T0), T1));
    this.line.setAttribute('x1', x);
    this.line.setAttribute('x2', x);
    this.dot.setAttribute('cx', x);
    this.dot.setAttribute('cy', this.y(altitude));
    this.dot.classList.toggle('is-down', altitude <= 0);
    this.svg.querySelectorAll('.day__bar').forEach((b) => b.classList.toggle('is-now', Math.abs(+b.dataset.m - minutes) <= this.gap / 2));
  }
}
