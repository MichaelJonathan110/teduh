// Laporan warga: formulir di popup peta + daftar di panel.

import { api } from '../lib/api.js';
import { escapeHtml, timeAgo } from '../lib/format.js';

export const REPORT_COLORS = {
  pohon: '#3f8f46',
  kanopi: '#2fa392',
  air: '#2b86c5',
  duduk: '#9a6a35',
  panas: '#f4511e',
  rusak: '#8a4f9e',
  genangan: '#1f5f9e',
  hujan: '#5b9fd4',
};

const CONFIRMED_KEY = 'teduh:confirmed';
const confirmed = new Set(JSON.parse(localStorage.getItem(CONFIRMED_KEY) || '[]'));

export function reportTitle(r, kinds) {
  return `${kinds[r.kind] || r.kind}${r.kind === 'pohon' && r.size ? `, tajuk ${r.size}` : ''}`;
}

/** Bangun elemen formulir; resolve dengan laporan baru, atau null bila dibatalkan. */
export function buildReportForm({ kinds, areaId, lngLat, kind = 'pohon', onDone, onCancel }) {
  const tpl = document.getElementById('report-form-tpl');
  const form = tpl.content.firstElementChild.cloneNode(true);
  const kindsBox = form.querySelector('.kinds');
  Object.entries(kinds).forEach(([k, label]) => {
    const l = document.createElement('label');
    l.innerHTML = `<input type="radio" name="kind" value="${k}" ${k === kind ? 'checked' : ''}><i style="background:${REPORT_COLORS[k]}"></i>${escapeHtml(label)}`;
    kindsBox.append(l);
  });
  const sizes = form.querySelector('.sizes');
  const syncSize = () => (sizes.hidden = form.kind.value !== 'pohon');
  form.addEventListener('change', syncSize);
  syncSize();

  const err = form.querySelector('.report-form__error');
  form.querySelector('[data-cancel]').addEventListener('click', onCancel);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    err.hidden = true;
    try {
      const { report, affectsShade } = await api(`/api/areas/${areaId}/reports`, {
        method: 'POST',
        body: { kind: form.kind.value, size: form.size?.value, note: form.note.value, lng: lngLat.lng, lat: lngLat.lat },
      });
      onDone(report, affectsShade);
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
      btn.disabled = false;
    }
  });
  return form;
}

export function renderReportList(el, reports, kinds, { onFocus, onConfirmed }) {
  if (!reports.length) {
    el.innerHTML = '<li class="reports__empty">Belum ada laporan di area ini. Jadilah yang pertama.</li>';
    return;
  }
  el.innerHTML = reports.map((r) => `
    <li data-id="${r.id}">
      <span class="reports__dot" style="background:${REPORT_COLORS[r.kind]}"></span>
      <div>
        <div class="reports__title">${escapeHtml(reportTitle(r, kinds))}</div>
        ${r.note ? `<div class="reports__note">${escapeHtml(r.note)}</div>` : ''}
        <div class="reports__meta">${timeAgo(r.createdAt)}${r.confirms ? `, ${r.confirms} konfirmasi` : ''}</div>
      </div>
      <button class="reports__confirm" data-confirm="${r.id}" ${confirmed.has(r.id) ? 'disabled' : ''}>${confirmed.has(r.id) ? 'Dikonfirmasi' : 'Saya juga lihat'}</button>
    </li>`).join('');

  el.querySelectorAll('li[data-id]').forEach((li) => li.addEventListener('click', (e) => {
    if (e.target.closest('[data-confirm]')) return;
    onFocus(reports.find((r) => r.id === +li.dataset.id));
  }));
  el.querySelectorAll('[data-confirm]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try {
      const { id, confirms } = await api(`/api/reports/${b.dataset.confirm}/confirm`, { method: 'POST' });
      confirmed.add(id);
      localStorage.setItem(CONFIRMED_KEY, JSON.stringify([...confirmed]));
      onConfirmed(id, confirms);
    } catch {
      b.disabled = false;
    }
  }));
}

export function reportsGeoJSON(reports, kinds) {
  return {
    type: 'FeatureCollection',
    features: reports.map((r) => ({
      type: 'Feature',
      properties: { id: r.id, kind: r.kind, color: REPORT_COLORS[r.kind], title: reportTitle(r, kinds), note: r.note, confirms: r.confirms },
      geometry: { type: 'Point', coordinates: [r.lng, r.lat] },
    })),
  };
}
