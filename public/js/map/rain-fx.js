// Hujan di atas peta: garis jatuh searah angin sebenarnya (ikut berputar dengan
// kamera), jumlahnya mengikuti laju prakiraan. Kanvas 2D, hanya hidup saat perlu.

import { fallSpeed, rainTilt } from '/shared/rain.js';

const rnd = (a, b) => a + Math.random() * (b - a);

export class RainFx {
  constructor(canvas, map, { still = false } = {}) {
    Object.assign(this, { canvas, map, still, ctx: canvas.getContext('2d'), drops: [], rate: 0 });
    new ResizeObserver(() => this.rate && this.#size()).observe(canvas.parentElement);
    map.on('rotate', () => this.still && this.rate && this.#draw(0));
    document.addEventListener('visibilitychange', () => !document.hidden && this.#start());
  }

  /** weather = { r, wind, dir }, atau null untuk berhenti. */
  set(weather) {
    this.weather = weather;
    this.rate = weather ? Math.max(weather.r, 0.4) : 0;
    this.canvas.hidden = !weather;
    if (!weather) return;
    this.#size();
    const n = Math.round(Math.min(800, (130 + 90 * this.rate ** 0.8) * Math.min(1.4, (this.w * this.h) / 900_000)));
    while (this.drops.length < n) this.drops.push({ x: Math.random(), y: Math.random(), z: rnd(0.45, 1), end: rnd(0.35, 1.05) });
    this.drops.length = n;
    if (this.still) this.#draw(0);
    else this.#start();
  }

  #size() {
    const { clientWidth: w, clientHeight: h } = this.canvas.parentElement, k = Math.min(devicePixelRatio || 1, 1.5);
    if (w === this.w && h === this.h) return;
    Object.assign(this, { w, h, k });
    this.canvas.width = w * k;
    this.canvas.height = h * k;
    if (this.still) this.#draw(0);
  }

  #start() {
    if (this.running || !this.rate || this.still) return;
    this.running = true;
    let last = performance.now();
    const loop = (now) => {
      if (!this.rate || document.hidden) { this.running = false; return; }
      this.#draw(Math.min(0.05, (now - last) / 1000));
      last = now;
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  #draw(dt) {
    const { ctx, w, h, k, rate, weather } = this;
    const to = ((weather.dir + 180 - this.map.getBearing()) * Math.PI) / 180;
    const lean = Math.sin(to) * Math.tan((rainTilt(rate, weather.wind) * Math.PI) / 180);
    const speed = fallSpeed(rate) * 190, len = 12 + fallSpeed(rate) * 3.4;
    ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.lineCap = 'round';
    for (const [lo, hi, alpha, width] of [[0, 0.7, 0.42, 1.1], [0.7, 1.1, 0.62, 1.8]]) {
      ctx.beginPath();
      for (const d of this.drops) {
        if (d.z < lo || d.z >= hi) continue;
        d.y += (speed * d.z * dt) / h;
        d.x += (speed * d.z * lean * dt) / w;
        if (d.y > d.end) {
          // percikan kecil di tempat jatuh
          const X = d.x * w, Y = d.end * h;
          ctx.moveTo(X + 4 * d.z, Y);
          ctx.ellipse(X, Y, 4 * d.z, 1.8 * d.z, 0, 0, 7);
          d.y = rnd(-0.12, 0);
          d.x = rnd(-0.1, 1.1);
          d.end = rnd(0.35, 1.05);
          continue;
        }
        const X = d.x * w, Y = d.y * h, l = len * d.z;
        ctx.moveTo(X, Y);
        ctx.lineTo(X - lean * l, Y - l);
      }
      ctx.strokeStyle = `rgba(28, 78, 120, ${alpha})`;
      ctx.lineWidth = width;
      ctx.stroke();
    }
  }
}
