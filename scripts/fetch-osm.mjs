// CLI: unduh data mentah OSM untuk kawasan unggulan → data/raw/<id>.json
//   node scripts/fetch-osm.mjs [id]

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { fetchOverpass } from '../server/pipeline/overpass.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const areas = JSON.parse(await readFile(path.join(ROOT, 'data/areas.config.json'), 'utf8'));
const only = process.argv[2];
await mkdir(path.join(ROOT, 'data/raw'), { recursive: true });

for (const area of areas.filter((a) => !only || a.id === only)) {
  console.log(`Mengunduh ${area.id}…`);
  const json = await fetchOverpass(area.bbox, { attempts: 8, onAttempt: (n, host) => console.log(`  percobaan ${n} @ ${host}`) });
  console.log(`  ✓ ${json.elements.length} elemen dari ${json.mirror}`);
  await writeFile(path.join(ROOT, `data/raw/${area.id}.json`), JSON.stringify(json));
}
