// Pencari tempat: ketik nama jalan/kelurahan/kota di mana pun di Indonesia,
// pilih kawasan unggulan, buka sel yang pernah dijelajah, atau pakai lokasi GPS.

import { api, isAbort } from '../lib/api.js';
import { escapeHtml } from '../lib/format.js';

export class Finder {
  constructor(root, { onPlace, onArea, near }) {
    this.root = root;
    this.onPlace = onPlace;
    this.onArea = onArea;
    this.near = near;
    this.input = root.querySelector('input');
    this.list = root.querySelector('.finder__results');
    this.featured = [];
    this.explored = [];
    this.results = null;
    this.ctrl = null;
    this.active = -1;
    let t;
    this.input.addEventListener('input', () => {
      clearTimeout(t);
      const q = this.input.value.trim();
      if (q.length < 3) { this.results = null; this.render(); return; }
      this.list.dataset.state = 'loading';
      t = setTimeout(() => this.search(q), 420);
    });
    this.input.addEventListener('keydown', (e) => this.#keys(e));
    this.list.addEventListener('click', (e) => {
      const b = e.target.closest('[data-i]');
      if (b) this.#choose(+b.dataset.i);
    });
  }

  setAreas(featured, explored) {
    this.featured = featured;
    this.explored = explored;
    this.render();
  }

  async search(q) {
    this.ctrl?.abort();
    this.ctrl = new AbortController();
    try {
      const at = this.near?.();
      const { results } = await api(`/api/geocode?q=${encodeURIComponent(q)}${at ? `&near=${at.map((v) => v.toFixed(2))}` : ''}`, { signal: this.ctrl.signal });
      this.results = results;
    } catch (err) {
      if (isAbort(err)) return;
      this.results = [];
      this.error = err.message;
    }
    this.render();
  }

  items() {
    if (this.results) return this.results.map((r) => ({ type: 'place', r }));
    const out = [{ type: 'gps' }];
    for (const a of this.featured) out.push({ type: 'area', a, group: 'Kawasan unggulan' });
    for (const a of this.explored.slice(-6).reverse()) out.push({ type: 'area', a, group: 'Pernah dijelajahi' });
    return out;
  }

  render() {
    const items = (this._items = this.items());
    delete this.list.dataset.state;
    if (this.results && !items.length) {
      this.list.innerHTML = `<p class="finder__empty">${escapeHtml(this.error || 'Tempat tidak ditemukan. Coba nama jalan dan kotanya, atau nama gedung terdekat.')}</p>`;
      this.error = null;
      return;
    }
    let group = null;
    this.list.innerHTML = items.map((it, i) => {
      let head = '';
      const g = it.type === 'place' ? 'Hasil pencarian' : it.group || null;
      if (g && g !== group) { group = g; head = `<div class="finder__group">${g}</div>`; }
      const cls = `finder__item${i === this.active ? ' is-active' : ''}`;
      if (it.type === 'gps') return `<button type="button" class="${cls} finder__gps" data-i="${i}"><i class="finder__ico finder__ico--gps"></i><span><b>Lokasi saya sekarang</b><small>Petakan keteduhan di sekitarmu</small></span></button>`;
      if (it.type === 'area') {
        const a = it.a;
        const meta = a.stats ? `${a.stats.buildings?.toLocaleString('id-ID') ?? 0} bangunan` : '';
        return `${head}<button type="button" class="${cls}" data-i="${i}"><i class="finder__ico ${a.featured === false || !it.group?.startsWith('Kawasan') ? 'finder__ico--cell' : 'finder__ico--star'}"></i><span><b>${escapeHtml(a.name)}</b><small>${escapeHtml(a.city)}${meta ? `, ${meta}` : ''}</small></span></button>`;
      }
      const r = it.r;
      return `${head}<button type="button" class="${cls}" data-i="${i}"><i class="finder__ico finder__ico--pin"></i><span><b>${escapeHtml(r.name)}</b><small>${escapeHtml(r.label)}</small></span></button>`;
    }).join('');
  }

  #keys(e) {
    const n = this._items?.length || 0;
    if (e.key === 'ArrowDown') { this.active = (this.active + 1) % n; this.render(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { this.active = (this.active - 1 + n) % n; this.render(); e.preventDefault(); }
    else if (e.key === 'Enter') { this.#choose(this.active >= 0 ? this.active : 0); e.preventDefault(); }
  }

  #choose(i) {
    const it = this._items?.[i];
    if (!it) return;
    this.active = -1;
    if (it.type === 'area') return this.onArea(it.a.id);
    if (it.type === 'place') return this.onPlace({ lnglat: [it.r.lng, it.r.lat], label: it.r.name, precise: it.r.precise });
    if (!navigator.geolocation) return this.onPlace({ error: 'Peramban tidak mendukung lokasi.' });
    this.list.dataset.state = 'loading';
    navigator.geolocation.getCurrentPosition(
      (pos) => { delete this.list.dataset.state; this.onPlace({ lnglat: [pos.coords.longitude, pos.coords.latitude], label: 'Lokasimu', precise: true }); },
      () => { delete this.list.dataset.state; this.onPlace({ error: 'Izin lokasi ditolak atau lokasi tidak tersedia.' }); },
      { enableHighAccuracy: true, timeout: 10_000 },
    );
  }
}
