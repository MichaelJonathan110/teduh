import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AreaRegistry } from './domain/registry.js';
import { createGeocoder } from './lib/nominatim.js';
import { openDb } from './db.js';
import { createApp } from './app.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const DB_FILE = process.env.DB_FILE || path.join(ROOT, 'data/teduh.db');

export async function createRegistry({ cacheDir = path.join(ROOT, 'data/explore'), ...opts } = {}) {
  const registry = new AreaRegistry({
    featuredDir: path.join(ROOT, 'data/areas'),
    seedDir: path.join(ROOT, 'data/kota'),
    cacheDir,
    geocoder: opts.geocoder ?? createGeocoder(),
    ...opts,
  });
  await registry.init();
  if (!registry.size) throw new Error('Belum ada data area. Jalankan: npm run fetch && npm run build:data');
  return registry;
}

async function main() {
  console.info('Teduh — memuat data…');
  const geocoder = createGeocoder();
  const registry = await createRegistry({ geocoder });
  registry.renameUnnamed().catch(() => {});
  const db = openDb(DB_FILE);
  const server = http.createServer(createApp({ registry, db, geocoder }));
  server.keepAliveTimeout = 5_000;
  server.requestTimeout = 30_000;
  server.listen(PORT, HOST, () => console.info(`\n  ➜ http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}  (${registry.index.size} sel jelajah tersimpan)\n`));

  const shutdown = (sig) => {
    console.info(`\n${sig}: menutup server…`);
    server.close(() => {
      db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 5_000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
