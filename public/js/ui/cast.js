// Panel antarmuka ikut melempar bayangan. Arah dan panjangnya memakai rumus yang
// sama dengan bayangan gedung dan diputar mengikuti kamera, sehingga antarmuka
// dan kota terasa disinari matahari yang sama.

import { convexHull } from '/shared/geo.js';

const ELEVATION = 13; // "tinggi" panel di atas peta, dalam piksel
const MAX = 58;

export class CastShadows {
  constructor(svg, root) {
    this.svg = svg;
    this.els = [...root.querySelectorAll('[data-cast]')];
    // satu path gabungan: bayangan yang bertumpuk tidak menjadi lebih gelap
    this.path = svg.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'path'));
    const ro = new ResizeObserver(() => this.draw());
    const mo = new MutationObserver(() => this.draw());
    this.els.forEach((el) => { ro.observe(el); mo.observe(el, { attributes: true, attributeFilter: ['hidden', 'class'] }); });
    addEventListener('resize', () => this.draw());
    root.addEventListener('transitionend', () => this.draw());
  }

  set(sun, bearing) {
    this.sun = sun;
    this.bearing = bearing;
    this.draw();
  }

  draw() {
    if (!this.sun || this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      const { altitude, azimuth } = this.sun;
      if (altitude <= 1) return this.path.setAttribute('d', '');
      const L = Math.min(MAX, ELEVATION / Math.tan((Math.max(altitude, 3) * Math.PI) / 180));
      const a = ((azimuth + 180 - this.bearing) * Math.PI) / 180;
      const dx = Math.sin(a) * L, dy = -Math.cos(a) * L;
      const d = [];
      for (const el of this.els) {
        const r = el.getBoundingClientRect();
        if (!r.width) continue;
        let pts;
        if (el.dataset.cast === 'round') {
          const R = r.width / 2;
          pts = Array.from({ length: 32 }, (_, k) => [r.left + R + Math.cos((k / 32) * 6.2832) * R, r.top + R + Math.sin((k / 32) * 6.2832) * R]);
        } else {
          const k = 3; // sudut dipotong sedikit, mengikuti radius panel
          pts = [[r.left + k, r.top], [r.right - k, r.top], [r.right, r.top + k], [r.right, r.bottom - k], [r.right - k, r.bottom], [r.left + k, r.bottom], [r.left, r.bottom - k], [r.left, r.top + k]];
        }
        const hull = convexHull(pts.concat(pts.map(([x, y]) => [x + dx, y + dy])));
        d.push(`M${hull.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join('L')}Z`);
      }
      this.path.setAttribute('d', d.join(''));
    });
  }
}
