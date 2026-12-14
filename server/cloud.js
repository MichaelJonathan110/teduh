// Penyimpanan untuk hosting tanpa disk tetap (Vercel): Postgres menggantikan
// SQLite dan cache sel di disk. Antarmukanya sama dengan db.js, hanya async.
// `query(teks, params)` mengembalikan larik baris, sehingga bisa diuji dengan
// Postgres mana pun.

import { randomBytes, createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS reports (
    id SERIAL PRIMARY KEY, area TEXT NOT NULL, kind TEXT NOT NULL, size TEXT,
    lng DOUBLE PRECISION NOT NULL, lat DOUBLE PRECISION NOT NULL, note TEXT NOT NULL DEFAULT '',
    author TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), hidden BOOLEAN NOT NULL DEFAULT false)`,
  `CREATE INDEX IF NOT EXISTS reports_area ON reports(area, hidden)`,
  `CREATE TABLE IF NOT EXISTS confirmations (
    report_id INTEGER NOT NULL REFERENCES reports(id) ON DELETE CASCADE, author TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (report_id, author))`,
  // sel jelajah: ringkasan untuk daftar, isi lengkap dikompres
  `CREATE TABLE IF NOT EXISTS cells (id TEXT PRIMARY KEY, summary JSONB NOT NULL, gz TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  // pekerjaan pemetaan dibagi antar-instance, supaya sel yang sama tidak diolah dua kali
  `CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, status TEXT NOT NULL, message TEXT, error TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
];
const JOB_STALE = `interval '5 minutes'`; // melewati batas waktu fungsi: instance-nya sudah mati

export async function openCloud(query) {
  for (const s of SCHEMA) await query(s);
  await query(`INSERT INTO meta (key, value) VALUES ('salt', $1) ON CONFLICT DO NOTHING`, [randomBytes(16).toString('hex')]);
  const salt = (await query(`SELECT value FROM meta WHERE key = 'salt'`))[0].value;

  const iso = (r) => r && { ...r, createdAt: new Date(r.createdAt).toISOString() };
  const COLS = `r.id, r.kind, r.size, r.lng, r.lat, r.note, r.created_at AS "createdAt"`;

  const db = {
    anonymize: (ip) => createHash('sha256').update(salt + ip).digest('hex').slice(0, 24),
    listReports: async (area) => (await query(
      `SELECT ${COLS}, (SELECT COUNT(*)::int FROM confirmations c WHERE c.report_id = r.id) AS confirms
       FROM reports r WHERE r.area = $1 AND NOT r.hidden ORDER BY r.id DESC LIMIT 2000`, [area])).map(iso),
    countByKind: async (area) => Object.fromEntries((await query(
      `SELECT kind, COUNT(*)::int AS n FROM reports WHERE area = $1 AND NOT hidden GROUP BY kind`, [area])).map((r) => [r.kind, r.n])),
    recentCount: async (author) => (await query(
      `SELECT COUNT(*)::int AS n FROM reports WHERE author = $1 AND created_at > now() - interval '1 hour'`, [author]))[0].n,
    async addReport({ area, kind, size, lng, lat, note, author }) {
      const [r] = await query(
        `INSERT INTO reports AS r (area, kind, size, lng, lat, note, author) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING r.area, ${COLS}`,
        [area, kind, size ?? null, lng, lat, note, author]);
      return { ...iso(r), confirms: 0 };
    },
    getReport: async (id) => (Number.isSafeInteger(id) && id < 2 ** 31
      ? iso((await query(`SELECT r.area, ${COLS} FROM reports r WHERE r.id = $1 AND NOT r.hidden`, [id]))[0]) : undefined),
    async confirm(id, author) {
      await query(`INSERT INTO confirmations (report_id, author) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [id, author]);
      return (await query(`SELECT COUNT(*)::int AS n FROM confirmations WHERE report_id = $1`, [id]))[0].n;
    },
    close() {},
  };

  const cells = {
    list: async () => (await query(`SELECT summary FROM cells ORDER BY created_at DESC LIMIT 500`)).map((r) => r.summary),
    async load(id) {
      const [r] = await query(`SELECT gz FROM cells WHERE id = $1`, [id]);
      return r ? JSON.parse(gunzipSync(Buffer.from(r.gz, 'base64')).toString('utf8')) : null;
    },
    async save(id, summary, data) {
      await query(
        `INSERT INTO cells (id, summary, gz) VALUES ($1, $2::jsonb, $3) ON CONFLICT (id) DO UPDATE SET summary = EXCLUDED.summary, gz = EXCLUDED.gz, created_at = now()`,
        [id, JSON.stringify(summary), gzipSync(JSON.stringify(data), { level: 9 }).toString('base64')]);
      await query(`DELETE FROM jobs WHERE id = $1`, [id]);
    },
    /** 'ready' bila selnya ada, status pekerjaan bila sedang berjalan, atau null. */
    async status(id) {
      const [c] = await query(`SELECT 1 AS ok FROM cells WHERE id = $1`, [id]);
      if (c) return { status: 'ready' };
      const [j] = await query(`SELECT status, message, error FROM jobs WHERE id = $1 AND updated_at > now() - ${JOB_STALE}`, [id]);
      if (!j) return null;
      return j.status === 'error' ? { status: 'error', error: j.error } : { status: 'pending', message: j.message };
    },
    /** Ambil pekerjaan secara atomik. false = instance lain sudah mengerjakannya. */
    claim: async (id) => (await query(
      `INSERT INTO jobs (id, status, message) VALUES ($1, 'pending', 'Mengantre…')
       ON CONFLICT (id) DO UPDATE SET status = 'pending', message = 'Mengantre…', error = NULL, updated_at = now()
       WHERE jobs.status = 'error' OR jobs.updated_at < now() - ${JOB_STALE} RETURNING id`, [id])).length > 0,
    progress: (id, message) => query(`UPDATE jobs SET message = $2, updated_at = now() WHERE id = $1 AND status = 'pending'`, [id, message]),
    fail: (id, error) => query(`UPDATE jobs SET status = 'error', error = $2, updated_at = now() WHERE id = $1`, [id, error]),
  };
  return { db, cells };
}
