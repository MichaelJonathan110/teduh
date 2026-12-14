// Tabel di halaman Metode diisi dari API, jadi selalu sesuai data yang dipakai.

import { api } from './lib/api.js';
import { fmtNum, fmtPct, escapeHtml } from './lib/format.js';

const pct = (n, total) => fmtPct((100 * n) / total);

try {
  const { areas } = await api('/api/areas');

  document.getElementById('data-table').innerHTML = `
    <table>
      <thead><tr><th>Kawasan</th><th class="n">Bangunan</th><th class="n">Tinggi dari tag/lantai</th><th class="n">Imputasi</th><th class="n">Jalan</th><th class="n">Pohon</th></tr></thead>
      <tbody>${areas.map((a) => {
        const s = a.stats;
        return `<tr><td>${escapeHtml(a.city)} · ${escapeHtml(a.name)}</td><td class="n">${fmtNum(s.buildings)}</td><td class="n">${pct(s.heightFromTag + s.heightFromLevels, s.buildings)}</td><td class="n">${pct(s.heightImputed ?? 0, s.buildings)}</td><td class="n">${fmtNum(s.streetKm, 1)} km</td><td class="n">${fmtNum(s.trees)}</td></tr>`;
      }).join('')}</tbody>
    </table>`;

  const rows = areas.filter((a) => a.calibration?.typology);
  document.getElementById('calib-table').innerHTML = rows.length ? `
    <table>
      <thead><tr><th>Kawasan</th><th class="n">n uji</th><th>Metode</th><th class="n">MAE</th><th class="n">Bias</th><th class="n">Dalam ±30%</th></tr></thead>
      <tbody>${rows.map((a) => {
        const c = a.calibration;
        const line = (label, m, better) => `<tr class="${better ? 'better' : ''}"><td>${label === 'Tipologi' ? `${escapeHtml(a.city)}` : ''}</td><td class="n">${label === 'Tipologi' ? fmtNum(c.n) : ''}</td><td>${label}</td><td class="n">${fmtNum(m.mae, 1)} m</td><td class="n">${m.bias > 0 ? '+' : ''}${fmtNum(m.bias, 1)} m</td><td class="n">${m.within30Pct}%</td></tr>`;
        return line('Tipologi', c.typology) + line('+ Imputasi spasial', c.spatial, c.spatial.within30Pct > c.typology.within30Pct);
      }).join('')}</tbody>
    </table>
    <p class="muted" style="font-size:13px">MAE = rata-rata galat absolut. Bias negatif = model cenderung terlalu rendah.</p>` : '<p class="muted">Jalankan <code>npm run calibrate</code> untuk menghasilkan tabel ini.</p>';
} catch (err) {
  for (const id of ['data-table', 'calib-table']) document.getElementById(id).innerHTML = `<p class="muted">${escapeHtml(err.message)}</p>`;
}
