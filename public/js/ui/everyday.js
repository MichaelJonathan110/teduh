// Tampilan Pemandu Sisi, Parkir, Temu, dan Tanam.

import { fmtClock, fmtDistance, fmtDuration, fmtNum, fmtPct, escapeHtml } from '../lib/format.js';

const street = (n) => escapeHtml(n || 'jalan tanpa nama');
const activate = (root, onPick) => root.querySelectorAll('li[data-i]').forEach((li) => {
  const act = () => onPick(+li.dataset.i);
  li.addEventListener('click', act);
  li.addEventListener('keydown', (e) => e.key === 'Enter' && act());
});

// ------------------------------------------------------------ pemandu sisi trotoar

/** Gabungkan langkah sangat pendek supaya petunjuknya bisa diingat. */
export function condense(steps) {
  const out = [];
  for (const s of steps) {
    const last = out.at(-1);
    const sameWay = last && last.kind === s.kind && (last.street === s.street || !s.street || !last.street);
    if (last && !s.cross && (s.meters < 25 || last.meters < 25 && !last.cross || sameWay)) {
      const m = last.meters + s.meters;
      if (s.meters > last.meters) { last.kind = s.kind; last.face = s.face; last.heading = s.heading; last.street = s.street || last.street; }
      last.street ||= s.street;
      last.shadePct = Math.round((last.shadePct * last.meters + s.shadePct * s.meters) / Math.max(1, m));
      last.meters = m;
      last.coords = last.coords.concat(s.coords.slice(1));
    } else out.push({ ...s });
  }
  return out;
}

/** Potongan jalan dilihat dari atas, arah jalan ke atas layar. */
function road({ kind, cross }) {
  const svg = (inner) => `<svg class="guide__road" viewBox="0 0 54 52" preserveAspectRatio="none" aria-hidden="true">${inner}</svg>`;
  if (kind === 'setapak' || kind === 'beratap') {
    return svg(`<rect class="grass" width="54" height="52"/><rect class="walk on" x="17" width="20" height="52"/>${kind === 'beratap' ? '<path d="M13 0v52M41 0v52" stroke="var(--ink)" stroke-width="3"/>' : ''}<circle class="foot" cx="27" cy="26" r="5"/>`);
  }
  const L = kind === 'kiri';
  return svg(`<rect class="walk${L ? ' on' : ''}" width="14" height="52"/><rect class="asphalt" x="14" width="26" height="52"/>${cross ? '<line class="zebra" x1="15.500" x2="40" y1="42" y2="42"/>' : ''}<line class="dash" x1="27" x2="27" y2="${cross ? 34 : 52}"/><rect class="walk${L ? '' : ' on'}" x="40" width="14" height="52"/><circle class="foot" cx="${L ? 7 : 47}" cy="20" r="4.500"/>`);
}

const SIDE = { kiri: 'sisi kiri', kanan: 'sisi kanan', setapak: 'jalur pejalan', beratap: 'jalur beratap' };

export function renderGuide(el, guide, { onPick }) {
  const steps = condense(guide.steps);
  if (!steps.length) return steps;
  el.innerHTML = `
    <h3>Jalan di sisi mana?</h3>
    <p>${guide.crossings ? `Menyeberang ${guide.crossings} kali demi teduh.` : 'Tidak perlu menyeberang demi teduh.'} Garis kuning di peta menandai sisinya.</p>
    <ol class="guide">${steps.map((s, i) => `
      <li data-i="${i}" tabindex="0">${road(s)}
        <span class="guide__text">${s.cross ? 'Menyeberang ke ' : i ? 'Lanjut di ' : 'Mulai di '}<b>${SIDE[s.kind]}</b>, ${fmtDistance(s.meters)}<small>${s.street ? street(s.street) : 'Jalan tanpa nama'}, ke ${s.heading}</small></span>
        <span class="guide__pct${s.shadePct < 35 ? ' is-hot' : ''}" title="Teduh di sisi ini">${s.shadePct}%</span>
      </li>`).join('')}</ol>`;
  activate(el, (i) => {
    el.querySelectorAll('li').forEach((li, k) => li.classList.toggle('is-on', k === i));
    onPick(steps[i]);
  });
  return steps;
}

/** Geometri sisi yang disarankan; o = geseran dari as jalan (−1 kiri, 1 kanan). */
export const guideGeoJSON = (guide) => ({
  type: 'FeatureCollection',
  features: (guide?.steps || []).map((s) => ({
    type: 'Feature',
    properties: { o: s.kind === 'kiri' ? -1 : s.kind === 'kanan' ? 1 : 0 },
    geometry: { type: 'LineString', coordinates: s.coords },
  })),
});

const xml = (s) => String(s ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);

export function toGpx(title, guide) {
  const steps = condense(guide.steps);
  const pts = steps.flatMap((s, i) => (i ? s.coords.slice(1) : s.coords));
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Teduh" xmlns="http://www.topografix.com/GPX/1/1">
${steps.map((s) => `<wpt lat="${s.coords[0][1]}" lon="${s.coords[0][0]}"><name>${xml(`${s.cross ? 'Menyeberang, ' : ''}${SIDE[s.kind]} ${Math.round(s.meters)} m`)}</name><desc>${xml(s.street)} (${s.shadePct}% teduh)</desc></wpt>`).join('\n')}
<trk><name>${xml(title)}</name><trkseg>
${pts.map(([x, y]) => `<trkpt lat="${y}" lon="${x}"/>`).join('\n')}
</trkseg></trk>
</gpx>
`;
}

export function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

// ------------------------------------------------------------ parkir

const SEAT = { adem: 'Jok adem', hangat: 'Jok hangat', panas: 'Jok panas' };

export function renderParking(el, res, { onPick }) {
  const best = res.spots[0];
  if (!best) {
    el.innerHTML = '<p class="error">Tidak ada tepi jalan yang cocok untuk parkir di sekitar titik ini. Coba geser sedikit.</p>';
    return;
  }
  const until = fmtClock(res.from + res.minutes);
  const saved = res.average - best.sunMinutes;
  el.innerHTML = `
    <p class="verdict">${best.sunMinutes === 0
    ? `Di titik 1 motormu <em>teduh terus</em> sampai ${until}.`
    : `Di titik 1 motormu hanya kena terik <b>${fmtDuration(best.sunMinutes)}</b> sampai ${until}.`}${saved >= 10 ? ` Rata-rata tempat di sekitar sini: <b>${fmtDuration(res.average)}</b>.` : ''}</p>
    <ol class="spots">${res.spots.map((s, i) => `
      <li data-i="${i}" tabindex="0"${i ? '' : ' class="is-on"'}>
        <span class="spots__n">${i + 1}</span>
        <span><b>${s.street ? street(s.street) : 'Jalan tanpa nama'}</b><small>sisi ${s.side}, jalan kaki ${fmtDistance(s.walkMeters)}</small></span>
        <span class="seat seat--${s.seat}">${SEAT[s.seat]}</span>
        <span class="tl" role="img" aria-label="Terik ${s.sunMinutes} dari ${res.minutes} menit">${s.line.map((v) => `<i${v ? ' class="s"' : ''}></i>`).join('')}</span>
      </li>`).join('')}</ol>
    <p class="note">Pita menunjukkan teduh (tosca) dan terik (kuning) dari ${fmtClock(res.from)} sampai ${until}, dipilih dari ${fmtNum(res.candidates)} titik tepi jalan. Rambu dilarang parkir belum masuk data, jadi tetap lihat keadaan di lapangan.</p>`;
  activate(el, onPick);
}

// ------------------------------------------------------------ titik temu

const POI = { air: 'air minum', halte: 'halte', naungan: 'halte beratap', duduk: 'bangku' };

export function renderMeeting(el, res) {
  const { best: b, middle: m } = res;
  const diff = m.worstSun - b.worstSun;
  const who = (k, l) => `
    <div class="meet__who"><span class="stop__pin${k === 'B' ? ' stop__pin--b' : ''}">${k}</span>
      <span>${fmtDistance(l.distance)}, ${fmtDuration(l.minutes)}<small>${l.via.length ? `lewat ${l.via.slice(0, 2).map(escapeHtml).join(', ')}` : 'lewat jalan tanpa nama'}</small></span>
      <strong class="${l.sunMinutes > 5 ? 'sun-text' : ''}">${fmtDuration(l.sunMinutes)}<small>kena terik</small></strong></div>`;
  el.innerHTML = `
    <p class="verdict">Ketemu di <em>${street(b.street)}</em>${b.poi ? `, ${fmtNum(b.poi.meters)} m dari ${POI[b.poi.kind] || 'fasilitas umum'}${b.poi.name ? ` ${escapeHtml(b.poi.name)}` : ''}` : ''}.</p>
    <div class="meet">${who('A', b.a)}${who('B', b.b)}</div>
    <p class="note">${res.sun.altitude <= 2 ? 'Matahari sudah terbenam, jadi ini sekadar titik tengah jarak.'
    : res.same ? 'Saat ini titik tengah jarak juga pilihan paling adil.'
    : diff >= 0.5 ? `Kalau bertemu persis di tengah jarak, salah satu dari kalian kena terik ${fmtNum(m.worstSun, 1)} menit. Di sini paling banyak ${fmtNum(b.worstSun, 1)} menit.`
    : 'Beban teriknya hampir sama dengan titik tengah jarak.'}</p>`;
}

// ------------------------------------------------------------ tanam pohon

export function renderPlanting(el, res) {
  const W = 320, H = 118, B = 16, bw = W / res.hours.length;
  const y = (p) => (p / 100) * (H - B - 4);
  const gain = res.meanAfter - res.meanBefore, even = res.meanEven - res.meanBefore;
  const hh = (h) => String(h).padStart(2, '0');
  el.innerHTML = `
    <div class="grow__nums"><b>${fmtNum(res.meanBefore)}</b><b>${fmtPct(res.meanAfter)}</b><span>teduh rata-rata sepanjang hari, sebelum dan sesudah ${res.trees.length} pohon</span></div>
    <svg class="grow__svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Keteduhan rute per jam sebelum dan sesudah penanaman">
      ${res.hours.map((h, i) => {
    const a = y(h.before), b = Math.max(a, y(h.after)), x = i * bw + 2, w = bw - 4;
    return `<g><title>${hh(h.h)}.00: ${Math.round(h.before)}% menjadi ${Math.round(h.after)}%</title><rect class="was" x="${x}" y="${H - B - a}" width="${w}" height="${a}"/><rect class="add" x="${x}" y="${H - B - b}" width="${w}" height="${b - a}"/><text x="${x + w / 2}" y="${H - 3}">${hh(h.h)}</text></g>`;
  }).join('')}
    </svg>
    <p class="note">Hijau muda adalah tambahan teduh per jam, sama dengan warna pohon usulan di peta. Pilihan ini menambah <b>${fmtNum(gain, 1)} poin</b>${even >= 0 ? `; jumlah pohon yang sama kalau ditanam berjarak rata hanya menambah ${fmtNum(even, 1)} poin` : ''}. Dipilih dari ${fmtNum(res.candidates)} calon lubang yang tidak menabrak bangunan atau pohon lama. Pipa dan kabel bawah tanah belum diperhitungkan.</p>`;
}
