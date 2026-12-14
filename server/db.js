// Penyimpanan laporan warga — SQLite bawaan Node (node:sqlite), tanpa dependensi.

import { DatabaseSync } from 'node:sqlite';
import { randomBytes, createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

export const REPORT_KINDS = {
  pohon: 'Pohon rindang',
  kanopi: 'Kanopi / emperan',
  air: 'Air minum',
  duduk: 'Tempat duduk teduh',
  panas: 'Titik terik',
  rusak: 'Trotoar rusak / terhalang',
  genangan: 'Sering tergenang',
  hujan: 'Sedang hujan di sini',
};
/** Kabar hujan hanya berguna selagi segar. */
export const RAIN_NEWS_MS = 60 * 60_000;
export const fresh = (r) => r.kind !== 'hujan' || Date.now() - Date.parse(r.createdAt) < RAIN_NEWS_MS;

export const SHADE_KINDS = new Set(['pohon', 'kanopi']);

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS reports (
      id         INTEGER PRIMARY KEY,
      area       TEXT    NOT NULL,
      kind       TEXT    NOT NULL,
      size       TEXT,
      lng        REAL    NOT NULL,
      lat        REAL    NOT NULL,
      note       TEXT    NOT NULL DEFAULT '',
      author     TEXT    NOT NULL,
      created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      hidden     INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS reports_area ON reports(area, hidden);
    CREATE TABLE IF NOT EXISTS confirmations (
      report_id  INTEGER NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
      author     TEXT    NOT NULL,
      created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      PRIMARY KEY (report_id, author)
    );
  `);

  // Garam acak per instalasi: alamat IP tidak pernah disimpan mentah.
  let salt = db.prepare(`SELECT value FROM meta WHERE key = 'salt'`).get()?.value;
  if (!salt) {
    salt = randomBytes(16).toString('hex');
    db.prepare(`INSERT INTO meta (key, value) VALUES ('salt', ?)`).run(salt);
  }
  const anonymize = (ip) => createHash('sha256').update(salt + ip).digest('hex').slice(0, 24);

  const q = {
    list: db.prepare(`
      SELECT r.id, r.kind, r.size, r.lng, r.lat, r.note, r.created_at AS createdAt,
             (SELECT COUNT(*) FROM confirmations c WHERE c.report_id = r.id) AS confirms
      FROM reports r WHERE r.area = ? AND r.hidden = 0 ORDER BY r.id DESC LIMIT 2000`),
    insert: db.prepare(`INSERT INTO reports (area, kind, size, lng, lat, note, author) VALUES (?, ?, ?, ?, ?, ?, ?)`),
    get: db.prepare(`SELECT id, area, kind, size, lng, lat, note, created_at AS createdAt FROM reports WHERE id = ? AND hidden = 0`),
    recentBy: db.prepare(`SELECT COUNT(*) AS n FROM reports WHERE author = ? AND created_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 hour')`),
    confirm: db.prepare(`INSERT OR IGNORE INTO confirmations (report_id, author) VALUES (?, ?)`),
    confirms: db.prepare(`SELECT COUNT(*) AS n FROM confirmations WHERE report_id = ?`),
    counts: db.prepare(`SELECT kind, COUNT(*) AS n FROM reports WHERE area = ? AND hidden = 0 GROUP BY kind`),
  };

  return {
    anonymize,
    listReports: (area) => q.list.all(area),
    countByKind: (area) => Object.fromEntries(q.counts.all(area).map((r) => [r.kind, r.n])),
    recentCount: (author) => q.recentBy.get(author).n,
    addReport({ area, kind, size, lng, lat, note, author }) {
      const { lastInsertRowid } = q.insert.run(area, kind, size ?? null, lng, lat, note, author);
      return { ...q.get.get(lastInsertRowid), confirms: 0 };
    },
    getReport: (id) => q.get.get(id),
    confirm(id, author) {
      q.confirm.run(id, author);
      return q.confirms.get(id).n;
    },
    close: () => db.close(),
  };
}
