import { build as bundle } from 'esbuild';
import { build as frontend } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';
await mkdir('dist-electron', { recursive: true });
const main = await bundle({
  entryPoints: ['src/electron/main.ts'],
  outfile: 'dist-electron/main.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron', 'node:sqlite', 'electron-updater'],
  sourcemap: false,
  write: false,
});
const preload = await bundle({
  entryPoints: ['src/electron/preload.ts'],
  outfile: 'dist-electron/preload.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
  sourcemap: false,
  write: false,
});
await writeFile('dist-electron/main.cjs', main.outputFiles[0].contents);
await writeFile('dist-electron/preload.cjs', preload.outputFiles[0].contents);
await frontend();
