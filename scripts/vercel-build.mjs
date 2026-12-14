// Susun berkas statis untuk CDN Vercel: public/ ditambah shared/ (modul yang
// dipakai bersama oleh server dan browser).

import { cp, rm } from 'node:fs/promises';

await rm('dist', { recursive: true, force: true });
await cp('public', 'dist', { recursive: true });
await cp('shared', 'dist/shared', { recursive: true });
console.info('dist/ siap');
