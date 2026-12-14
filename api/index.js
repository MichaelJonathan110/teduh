// Titik masuk Vercel: seluruh /api/* dilayani satu fungsi Node yang memakai
// aplikasi yang sama dengan server lokal. Halaman & aset disajikan oleh CDN.

import path from 'node:path';
import os from 'node:os';
import { neon } from '@neondatabase/serverless';
import { waitUntil } from '@vercel/functions';
import { createRegistry } from '../server/index.js';
import { createGeocoder } from '../server/lib/nominatim.js';
import { fetchOverpass } from '../server/pipeline/overpass.js';
import { openCloud } from '../server/cloud.js';
import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';

process.env.TRUST_PROXY ??= '1'; // Vercel sendiri yang mengisi x-forwarded-for

async function boot() {
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  const tmp = path.join(os.tmpdir(), 'teduh');
  let db, cells = null;
  if (url) {
    const sql = neon(url);
    ({ db, cells } = await openCloud((text, params = []) => sql.query(text, params)));
  } else {
    // tanpa database situs tetap jalan, tetapi laporan & sel baru hilang saat instance berganti
    console.warn('DATABASE_URL belum diisi: data warga hanya sementara.');
    db = openDb(path.join(tmp, 'teduh.db'));
  }
  const geocoder = createGeocoder();
  const registry = await createRegistry({
    geocoder, cells, cacheDir: path.join(tmp, 'explore'), background: waitUntil,
    // harus selesai di dalam batas 300 detik fungsi
    fetchOsm: (bbox, opts) => fetchOverpass(bbox, { ...opts, attempts: 4, timeoutMs: 55_000 }),
  });
  return createApp({ registry, db, geocoder });
}

let app = null;
export default async function handler(req, res) {
  try {
    app ??= boot();
    return await (await app)(req, res);
  } catch (err) {
    app = null; // gagal menyala: coba lagi pada permintaan berikutnya
    console.error(err);
    if (!res.headersSent) {
      res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Retry-After': '5' });
      res.end(JSON.stringify({ error: 'Server sedang menyala. Coba lagi sebentar.' }));
    }
  }
}
