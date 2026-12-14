// CLI: olah data/raw/<id>.json → data/areas/<id>.json untuk kawasan unggulan.
//   node scripts/build-area.mjs [id]

import { readFile, writeFile, mkdir, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildAreaData } from '../server/pipeline/build.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const areas = JSON.parse(await readFile(path.join(ROOT, 'data/areas.config.json'), 'utf8'));
const only = process.argv[2];
await mkdir(path.join(ROOT, 'data/areas'), { recursive: true });

for (const area of areas.filter((a) => !only || a.id === only)) {
  const rawFile = path.join(ROOT, `data/raw/${area.id}.json`);
  try {
    await access(rawFile);
  } catch {
    console.warn(`- lewati ${area.id}: data mentah belum ada (jalankan npm run fetch)`);
    continue;
  }
  const out = buildAreaData(JSON.parse(await readFile(rawFile, 'utf8')), { ...area, featured: true });
  await writeFile(path.join(ROOT, `data/areas/${area.id}.json`), JSON.stringify(out));
  console.log(`✓ ${area.id}`, out.meta.stats);
}
