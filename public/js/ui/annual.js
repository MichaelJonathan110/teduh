// Kalender teduh: heatmap bulan × jam dari % teduh rute pilihan.
// Matahari tropis berpindah dari utara ke selatan sepanjang tahun, sehingga
// trotoar yang teduh di bulan Juni bisa terik di bulan Desember.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const STOPS = [[0, [244, 81, 30]], [30, [255, 171, 46]], [55, [216, 220, 180]], [80, [47, 163, 146]], [100, [7, 84, 79]]];

export function shadeColor(p) {
  let i = 0;
  while (i < STOPS.length - 2 && p > STOPS[i + 1][0]) i++;
  const [a, ca] = STOPS[i], [b, cb] = STOPS[i + 1];
  const t = Math.max(0, Math.min(1, (p - a) / (b - a)));
  return `rgb(${ca.map((v, k) => Math.round(v + (cb[k] - v) * t)).join(',')})`;
}

export function renderAnnual(el, data, { month, hour, onPick }) {
  const W = 340, cw = 22, ch = 17, left = 30, top = 18;
  let best = null, worst = null;
  for (const row of data.months) for (const c of row.cells) {
    if (c.alt <= 5) continue;
    if (!best || c.shadiest > best.c.shadiest) best = { row, c };
    if (!worst || c.shadiest < worst.c.shadiest) worst = { row, c };
  }
  const svg = `
    <svg class="annual__svg" viewBox="0 0 ${W} ${top + ch * 12 + 6}" role="img" aria-label="Kalender keteduhan rute sepanjang tahun">
      ${data.hours.map((h, j) => `<text class="annual__h" x="${left + j * cw + cw / 2}" y="11">${String(h).padStart(2, '0')}</text>`).join('')}
      ${data.months.map((row, i) => `
        <text class="annual__m" x="${left - 6}" y="${top + i * ch + ch / 2 + 3.5}">${MONTHS[i]}</text>
        ${row.cells.map((c, j) => {
          const night = c.alt <= 2;
          const cur = row.month === month && c.h === hour;
          return `<rect class="annual__cell${cur ? ' is-now' : ''}" data-m="${row.month}" data-h="${c.h}" x="${left + j * cw + 1}" y="${top + i * ch + 1}" width="${cw - 2}" height="${ch - 2}" rx="2"
            fill="${night ? '#e4ede8' : shadeColor(c.shadiest)}" style="--d:${(i * 13 + j) * 4}ms"><title>${MONTHS[i]} ${String(c.h).padStart(2, '0')}.00: rute teduh ${c.shadiest}%${c.fastest != null ? `, tercepat ${c.fastest}%` : ''}</title></rect>`;
        }).join('')}`).join('')}
    </svg>`;
  el.innerHTML = `
    <div class="annual">
      ${svg}
      <div class="annual__scale"><span>Terik</span><i></i><span>Teduh</span></div>
      <p class="annual__note">${best ? `Paling nyaman: <b>${MONTHS[best.row.month - 1]} pukul ${String(best.c.h).padStart(2, '0')}.00</b> (${best.c.shadiest}% teduh). ` : ''}${worst ? `Paling terik: <b>${MONTHS[worst.row.month - 1]} pukul ${String(worst.c.h).padStart(2, '0')}.00</b> (${worst.c.shadiest}%).` : ''} Klik sel untuk melompat ke waktu itu.</p>
    </div>`;
  el.querySelector('svg').addEventListener('click', (e) => {
    const r = e.target.closest('rect[data-m]');
    if (r) onPick(+r.dataset.m, +r.dataset.h);
  });
}
