// Kolom alamat: ketik jalan, nomor, gedung, atau tempel koordinat, lalu pilih.
// Nama di kawasan yang terbuka muncul seketika (tanpa jaringan), disusul hasil
// geocoder. Dipakai untuk titik A/B, parkir, lensa langit, jangkauan & laporan.

import { api, isAbort } from '../lib/api.js';
import { escapeHtml } from '../lib/format.js';
import { parseAddress, parseCoords, coverage, tokens } from '/shared/address.js';

let uid = 0;

/** Titik dari GPS, sebagai janji. */
export const currentPosition = () => new Promise((ok, fail) => {
  if (!navigator.geolocation) return fail(new Error('Peramban tidak mendukung lokasi.'));
  navigator.geolocation.getCurrentPosition(
    (p) => ok([p.coords.longitude, p.coords.latitude]),
    () => fail(new Error('Izin lokasi ditolak atau lokasi tidak tersedia.')),
    { enableHighAccuracy: true, timeout: 10_000 },
  );
});

export class AddressBox {
  /**
   * @param input  elemen <input>
   * @param after  elemen tempat daftar saran disisipkan sesudahnya
   * @param near   () => [lng, lat] yang sedang dilihat
   * @param local  () => [{ name, label, lng, lat, type }] nama di kawasan terbuka
   * @param onPick ({ lnglat, label, missing })
   * @param onMap  pengguna memilih menunjuk di peta
   * @param onClose dipanggil setelah kolom ditinggalkan tanpa memilih
   */
  constructor(input, { after, near, local, onPick, onMap, onOpen, onClose, onError }) {
    Object.assign(this, { input, near, local, onPick, onMap, onOpen, onClose, onError });
    const id = `saran-${++uid}`;
    this.list = Object.assign(document.createElement('div'), { className: 'saran', id, hidden: true });
    this.list.setAttribute('role', 'listbox');
    this.list.setAttribute('aria-label', 'Saran alamat');
    after.after(this.list);
    for (const [k, v] of Object.entries({ role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': id, autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'search' })) input.setAttribute(k, v);
    this.items = [];
    this.active = -1;

    input.addEventListener('focus', () => { input.select(); this.typed = false; this.open(); });
    input.addEventListener('input', () => { this.typed = true; this.update(); });
    input.addEventListener('keydown', (e) => this.#keys(e));
    input.addEventListener('blur', () => this.close());
    // pointerdown ditahan supaya input tidak kehilangan fokus sebelum klik sampai
    this.list.addEventListener('pointerdown', (e) => e.preventDefault());
    this.list.addEventListener('mousedown', (e) => e.preventDefault());
    this.list.addEventListener('click', (e) => {
      const b = e.target.closest('[data-i]');
      if (b) this.choose(+b.dataset.i);
    });
  }

  open() {
    this.isOpen = true;
    this.onOpen?.();
    this.update();
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.enter = false;
    clearTimeout(this.timer);
    this.ctrl?.abort();
    this.list.hidden = true;
    this.input.setAttribute('aria-expanded', 'false');
    this.onClose?.();
  }

  update() {
    clearTimeout(this.timer);
    this.ctrl?.abort();
    this.enter = false;
    this.active = -1;
    this.message = null;
    this.loading = false;
    const q = this.typed ? this.input.value.trim() : '';
    const at = parseCoords(q);
    if (at) this.items = [{ kind: 'place', name: 'Koordinat ini', label: `${at[1].toFixed(5)}, ${at[0].toFixed(5)}`, lng: at[0], lat: at[1] }];
    else if (q.length < 2) this.items = [{ kind: 'gps' }, ...(this.onMap ? [{ kind: 'map' }] : [])];
    else {
      this.items = this.#localMatches(q);
      if (q.length >= 3) {
        this.loading = true;
        this.timer = setTimeout(() => this.#remote(q), 400);
      }
    }
    this.render();
  }

  #localMatches(q) {
    const parsed = parseAddress(q);
    const first = tokens(parsed.base.replace(/^(Jalan|Gang)\s+/i, ''))[0];
    if (!first) return [];
    return (this.local?.() || [])
      .filter((r) => coverage(parsed.base, `${r.name} ${r.label}`) === 1 && coverage(first, r.name) === 1)
      .map((r) => ({ ...r, kind: 'place', near: true, missing: parsed.number && r.type === 'street' ? parsed.number : undefined }))
      .sort((a, b) => (parsed.street ? (b.type === 'street') - (a.type === 'street') : 0) || a.name.length - b.name.length)
      .slice(0, 4);
  }

  async #remote(q) {
    const ctrl = (this.ctrl = new AbortController());
    const local = this.items;
    try {
      const at = this.near?.();
      const { results } = await api(`/api/geocode?q=${encodeURIComponent(q)}${at ? `&near=${at.map((v) => v.toFixed(2))}` : ''}`, { signal: ctrl.signal });
      const found = results.map((r) => ({ ...r, kind: 'place' }));
      // nomor rumah yang cocok persis mengalahkan nama jalan di kawasan ini
      const exact = found.filter((r) => r.exact);
      const rest = found.filter((r) => !exact.includes(r));
      const same = (a, b) => a.name.toLowerCase() === b.name.toLowerCase() && Math.hypot(a.lng - b.lng, a.lat - b.lat) < 0.025;
      const keep = exact.length ? local.map((l) => ({ ...l, missing: undefined })) : local;
      this.items = [...exact, ...keep, ...rest.filter((r) => !local.some((l) => same(l, r)))].slice(0, 8);
      if (!this.items.length) this.message = 'Alamat tidak ditemukan. Coba nama jalan dan kotanya, atau nama gedung terdekat.';
    } catch (err) {
      if (isAbort(err) || ctrl.signal.aborted) return;
      if (!this.items.length) this.message = err.message;
    }
    this.loading = false;
    if (this.enter && this.items.length && !this.items[0].far) return this.choose(0);
    this.enter = false;
    this.active = -1;
    this.render();
  }

  render() {
    if (!this.isOpen) return;
    this.list.hidden = false;
    this.input.setAttribute('aria-expanded', 'true');
    this.list.classList.toggle('is-loading', this.loading);
    const row = (i, icon, title, sub) => `<button type="button" tabindex="-1" role="option" id="${this.list.id}-${i}" aria-selected="${i === this.active}" class="saran__item${i === this.active ? ' is-active' : ''}" data-i="${i}"><i class="saran__ico saran__ico--${icon}"></i><span><b>${title}</b>${sub ? `<small>${sub}</small>` : ''}</span></button>`;
    this.list.innerHTML = this.items.map((it, i) => {
      if (it.kind === 'gps') return row(i, 'gps', 'Lokasi saya sekarang');
      if (it.kind === 'map') return row(i, 'map', 'Tunjuk di peta');
      const sub = [it.missing ? `No. ${it.missing} belum tercatat, pakai jalannya` : '', it.label].filter(Boolean).join(' · ');
      return row(i, it.type === 'street' ? 'street' : 'pin', escapeHtml(it.name), escapeHtml(sub));
    }).join('') + (this.message ? `<p class="saran__note" role="status">${escapeHtml(this.message)}</p>` : '')
      + (!this.loading && this.items[0]?.far ? '<p class="saran__note">Tidak ada di sekitar sini. Hasil di atas ada di kota lain.</p>' : '')
      + (this.loading && !this.items.length ? '<p class="saran__note">Mencari alamat…</p>' : '');
    if (this.active >= 0) {
      this.input.setAttribute('aria-activedescendant', `${this.list.id}-${this.active}`);
      this.list.children[this.active]?.scrollIntoView({ block: 'nearest' });
    } else this.input.removeAttribute('aria-activedescendant');
  }

  #keys(e) {
    if (e.key === 'Escape') { e.stopPropagation(); this.input.blur(); return; }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!this.isOpen) return this.open();
      if (this.active >= 0) return this.choose(this.active);
      if (!this.typed) return;
      // hasil masih dalam perjalanan: pilih yang teratas begitu tiba
      if (this.loading) { this.enter = true; return; }
      // hasil di kota lain tidak dipilih diam-diam: pengguna harus menunjuknya sendiri
      if (this.items[0]?.kind === 'place' && !this.items[0].far) this.choose(0);
      return;
    }
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!step || !this.items.length) return;
    e.preventDefault();
    this.active = this.active < 0 ? (step > 0 ? 0 : this.items.length - 1) : (this.active + step + this.items.length) % this.items.length;
    this.render();
  }

  async choose(i) {
    const it = this.items[i];
    if (!it) return;
    this.input.blur();
    if (it.kind === 'map') return this.onMap();
    if (it.kind === 'gps') {
      this.input.value = 'Mencari lokasimu…';
      try { return this.onPick({ lnglat: await currentPosition(), label: 'Lokasimu' }); }
      catch (err) { this.onClose?.(); return this.onError?.(err.message); }
    }
    this.onPick({ lnglat: [it.lng, it.lat], label: it.kind === 'place' && it.name === 'Koordinat ini' ? it.label : it.name, missing: it.missing });
  }
}
