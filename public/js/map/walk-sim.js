// Simulasi perjalanan: dua pejalan 3D berangkat bersamaan — satu di rute
// tercepat, satu di rute teduh. Jam simulasi maju sesuai kecepatan jalan kaki
// (75 m/menit), bayangan dihitung ulang tiap menit, dan setiap langkah diuji:
// apakah titik ini di dalam bayangan? Detik-detik di bawah terik dijumlahkan.

const WALK = 75; // m/menit
const SIDE_M = 4; // pejalan boleh memilih sisi trotoar yang lebih teduh

class Track {
  constructor(coords, proj) {
    this.ll = coords;
    this.xy = coords.map(proj.fwd);
    this.cum = [0];
    for (let i = 1; i < this.xy.length; i++) {
      const [ax, ay] = this.xy[i - 1], [bx, by] = this.xy[i];
      this.cum.push(this.cum[i - 1] + Math.hypot(bx - ax, by - ay));
    }
    this.length = this.cum.at(-1);
    this.i = 1;
  }
  at(d) {
    d = Math.max(0, Math.min(this.length, d));
    while (this.i < this.cum.length - 1 && this.cum[this.i] < d) this.i++;
    while (this.i > 1 && this.cum[this.i - 1] > d) this.i--;
    const i = this.i;
    const [ax, ay] = this.xy[i - 1], [bx, by] = this.xy[i];
    const seg = this.cum[i] - this.cum[i - 1] || 1;
    const t = (d - this.cum[i - 1]) / seg;
    const x = ax + (bx - ax) * t, y = ay + (by - ay) * t;
    const [la, pa] = this.ll[i - 1], [lb, pb] = this.ll[i];
    const ux = (bx - ax) / seg, uy = (by - ay) / seg;
    return {
      xy: [x, y],
      lnglat: [la + (lb - la) * t, pa + (pb - pa) * t],
      heading: ((Math.atan2(ux, uy) * 180) / Math.PI + 360) % 360,
      normal: [-uy, ux],
    };
  }
}

export class WalkSim {
  /**
   * @param opts.map, opts.scene (ShadowScene), opts.layer (WalkerLayer)
   * @param opts.startDate Date awal
   * @param opts.onSun(sun, date) — dipanggil saat menit simulasi berganti
   * @param opts.onTick(stats)    — tiap frame
   * @param opts.onEnd(stats)
   */
  constructor({ map, scene, layer, routes, startDate, onSun, onTick, onEnd }) {
    Object.assign(this, { map, scene, layer, startDate, onSun, onTick, onEnd });
    this.tracks = {};
    for (const [k, coords] of Object.entries(routes)) {
      this.tracks[k] = { track: new Track(coords, scene.proj), done: false, sunSec: 0, exposed: false, arrive: null };
      layer.add(k, k === 'shady' ? 'shady' : 'fast');
    }
    this.simMin = 0;
    this.speed = 1.6; // menit simulasi per detik nyata
    this.follow = true;
    this.paused = false;
    this.bearing = null;
    this.idxMin = -1;
    this.frame = this.frame.bind(this);
    this.onDrag = (e) => { if (e.originalEvent) this.follow = false; this.onTick?.(this.stats()); };
    map.on('dragstart', this.onDrag);
    this.onZoom = (e) => { if (e.originalEvent) this.zoomed = true; };
    map.on('zoomstart', this.onZoom);
    this.#refreshShade();
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  get maxLen() {
    return Math.max(...Object.values(this.tracks).map((t) => t.track.length));
  }

  #refreshShade() {
    const date = new Date(this.startDate.valueOf() + this.simMin * 60_000);
    this.sun = this.scene.sunAt(date);
    this.index = this.scene.shadeIndex(this.sun);
    this.idxMin = Math.floor(this.simMin);
    this.layer.setSun(this.sun);
    this.onSun?.(this.sun, date, this.simMin);
  }

  #shaded(p) {
    const idx = this.index;
    if (idx.night) return true;
    const [x, y] = p.xy, [nx, ny] = p.normal;
    return idx.isShaded(x, y) || idx.isShaded(x + nx * SIDE_M, y + ny * SIDE_M) || idx.isShaded(x - nx * SIDE_M, y - ny * SIDE_M);
  }

  frame(now) {
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    if (!this.paused) {
      const dMin = dt * this.speed;
      this.simMin += dMin;
      if (Math.floor(this.simMin) !== this.idxMin) this.#refreshShade();
    }
    const walked = this.simMin * WALK;
    let lead = null;
    const zoom = this.map.getZoom();
    this.layer.exaggerate = Math.max(6, Math.min(90, 12 * 2 ** (17.5 - zoom)));
    for (const [k, t] of Object.entries(this.tracks)) {
      const d = Math.min(walked, t.track.length);
      const p = t.track.at(d);
      const moving = !this.paused && walked < t.track.length;
      if (moving) {
        t.exposed = !this.#shaded(p) && this.sun.altitude > 2;
        if (t.exposed) t.sunSec += dt * this.speed * 60;
      } else if (!t.done && walked >= t.track.length) {
        t.done = true;
        t.arrive = t.track.length / WALK;
        t.exposed = false;
      }
      t.d = d;
      t.p = p;
      this.layer.update(k, { lnglat: p.lnglat, heading: p.heading, exposed: t.exposed, moving, dt: this.paused ? 0 : dt * Math.min(2, this.speed) });
      if (k === 'shady') lead = p;
    }
    if (this.follow && lead) {
      const target = lead.heading;
      if (this.bearing === null) this.bearing = target;
      let diff = ((target - this.bearing + 540) % 360) - 180;
      this.bearing = (this.bearing + diff * Math.min(1, dt * 2.2) + 360) % 360;
      this.map.jumpTo({ center: lead.lnglat, bearing: this.bearing, pitch: 62, zoom: this.zoomed ? zoom : 17.9 });
    } else this.map.triggerRepaint();
    const stats = this.stats();
    this.onTick?.(stats);
    if (Object.values(this.tracks).every((t) => t.done)) {
      this.finished = true;
      this.onEnd?.(stats);
      this.raf = null;
      return;
    }
    this.raf = requestAnimationFrame(this.frame);
  }

  stats() {
    const out = { simMin: this.simMin, follow: this.follow, paused: this.paused, speed: this.speed, sun: this.sun, lead: this.tracks.shady?.p?.xy ?? null, walkers: {} };
    for (const [k, t] of Object.entries(this.tracks)) {
      out.walkers[k] = { length: t.track.length, d: t.d ?? 0, sunSec: t.sunSec, exposed: t.exposed, done: t.done, arrive: t.arrive };
    }
    return out;
  }

  setSpeed(s) { this.speed = s; }
  togglePause() { this.paused = !this.paused; this.last = performance.now(); return this.paused; }
  setFollow(on) { this.follow = on; if (on) this.bearing = null; }

  stop() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = null;
    this.map.off('dragstart', this.onDrag);
    this.map.off('zoomstart', this.onZoom);
    this.layer.clear();
  }
}
