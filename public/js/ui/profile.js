// Grafik "kapan berangkat?": % teduh rute sepanjang hari.
// Geometri kedua rute dikunci (tidak dirutekan ulang per jam) supaya kurvanya
// bisa dibandingkan apel-dengan-apel. Area tosca = rute terteduh, garis putus =
// rute tercepat, batang oranye tipis di bawah = intensitas terik.

import { fmtClock, fmtPct } from '../lib/format.js';

const W = 340, H = 132, L = 26, R = 8, T = 10, B = 20;

/**
 * Jam terbaik = % teduh tertinggi saat matahari benar-benar terik (intensitas ≥ 0,35).
 * Tanpa syarat ini, pagi buta selalu "menang" karena semuanya masih teduh.
 */
function bestRow(rows) {
  const day = rows.filter((r) => r.intensity >= 0.35);
  const pool = day.length ? day : rows;
  return pool.reduce((b, r) => (r.shadiest > b.shadiest ? r : b), pool[0]);
}

export function renderProfile(el, profile, nowMinutes, { onPick, same } = {}) {
  const rows = profile.rows;
  if (!rows.length) {
    el.innerHTML = '';
    return;
  }
  const t0 = rows[0].minutes, t1 = rows.at(-1).minutes;
  const x = (m) => L + ((m - t0) / Math.max(1, t1 - t0)) * (W - L - R);
  const y = (p) => T + (1 - p / 100) * (H - T - B);
  const line = (key) => rows.map((r, i) => `${i ? 'L' : 'M'}${x(r.minutes).toFixed(1)},${y(r[key]).toFixed(1)}`).join('');
  const best = bestRow(rows);

  const hours = [];
  for (let m = Math.ceil(t0 / 120) * 120; m <= t1; m += 120) hours.push(m);

  el.innerHTML = `
    <svg class="profile" viewBox="0 0 ${W} ${H}" role="img" aria-label="Persentase teduh rute sepanjang hari">
      <g class="grid">
        ${[0, 50, 100].map((p) => `<line x1="${L}" x2="${W - R}" y1="${y(p)}" y2="${y(p)}"/><text x="${L - 5}" y="${y(p) + 3}" text-anchor="end">${p}%</text>`).join('')}
      </g>
      ${rows.map((r) => `<rect class="intensity" x="${x(r.minutes) - 4}" y="${H - B - r.intensity * 14}" width="8" height="${r.intensity * 14}"/>`).join('')}
      <path class="area-shady" d="${line('shadiest')}L${x(t1)},${y(0)}L${x(t0)},${y(0)}Z"/>
      ${same ? '' : `<path class="line-fast" d="${line('fastest')}"/>`}
      <path class="line-shady" d="${line('shadiest')}"/>
      <circle class="best" cx="${x(best.minutes)}" cy="${y(best.shadiest)}" r="3.5"/>
      ${nowMinutes >= t0 && nowMinutes <= t1 ? `<line class="now" x1="${x(nowMinutes)}" x2="${x(nowMinutes)}" y1="${T - 4}" y2="${H - B}"/>` : ''}
      ${hours.map((m) => `<text x="${x(m)}" y="${H - 5}" text-anchor="middle">${fmtClock(m)}</text>`).join('')}
      <line class="hover-line" id="hover-line" y1="${T}" y2="${H - B}" visibility="hidden"/>
      <rect x="${L}" y="0" width="${W - L - R}" height="${H}" fill="transparent" id="hit"/>
    </svg>
    <div class="profile-legend">
      <span><i style="border-top:2px solid var(--shade)"></i>Rute terteduh</span>
      ${same ? '' : '<span><i style="border-top:1.5px dashed var(--ink)"></i>Rute tercepat</span>'}
      <span><i style="height:8px;background:var(--sun-2)"></i>Terik</span>
    </div>
    <div class="profile-tip" id="profile-tip">Klik grafik untuk pindah ke jam itu</div>`;

  const svg = el.querySelector('svg');
  const hit = el.querySelector('#hit');
  const hover = el.querySelector('#hover-line');
  const tip = el.querySelector('#profile-tip');
  const rowAt = (evt) => {
    const pt = svg.createSVGPoint();
    pt.x = evt.clientX;
    pt.y = evt.clientY;
    const p = pt.matrixTransform(svg.getScreenCTM().inverse());
    const m = t0 + ((p.x - L) / (W - L - R)) * (t1 - t0);
    return rows.reduce((b, r) => (Math.abs(r.minutes - m) < Math.abs(b.minutes - m) ? r : b), rows[0]);
  };
  hit.addEventListener('pointermove', (e) => {
    const r = rowAt(e);
    hover.setAttribute('x1', x(r.minutes));
    hover.setAttribute('x2', x(r.minutes));
    hover.setAttribute('visibility', 'visible');
    tip.innerHTML = `<b>${fmtClock(r.minutes)}</b>: terteduh ${fmtPct(r.shadiest)}${same ? '' : `, tercepat ${fmtPct(r.fastest)}`}, matahari ${Math.round(r.altitude)}°`;
  });
  hit.addEventListener('pointerleave', () => {
    hover.setAttribute('visibility', 'hidden');
    tip.textContent = 'Klik grafik untuk pindah ke jam itu';
  });
  hit.addEventListener('click', (e) => onPick?.(rowAt(e).minutes));
  return { best };
}

/** Saran berbasis profil: jam terbaik & manfaat menunda. */
export function profileInsights(profile, nowMinutes) {
  const rows = profile.rows;
  if (!rows.length) return [];
  const out = [];
  const best = bestRow(rows);
  out.push({ text: `Saat matahari terik, jam paling teduh untuk rute ini: <b>${fmtClock(best.minutes)}</b> (${fmtPct(best.shadiest)} teduh).` });

  const cur = rows.reduce((b, r) => (Math.abs(r.minutes - nowMinutes) < Math.abs(b.minutes - nowMinutes) ? r : b), rows[0]);
  const soon = rows.filter((r) => r.minutes > cur.minutes && r.minutes <= cur.minutes + 120);
  const better = soon.reduce((b, r) => (r.shadiest > (b?.shadiest ?? cur.shadiest) ? r : b), null);
  if (better && better.shadiest - cur.shadiest >= 15) {
    out.push({ text: `Menunda ${better.minutes - cur.minutes} menit menaikkan keteduhan dari ${fmtPct(cur.shadiest)} ke <b>${fmtPct(better.shadiest)}</b>.` });
  }
  const harsh = rows.filter((r) => r.shadiest < 25 && r.intensity > 0.85);
  if (harsh.length) {
    out.push({ warn: true, text: `Hindari ${fmtClock(harsh[0].minutes)}–${fmtClock(harsh.at(-1).minutes)}: bayangan nyaris hilang saat matahari hampir tegak.` });
  }
  return out;
}
