// Build the deployable Dockprint web app.
//
// The app is the provenance design preview extended with the real local
// fingerprinting client from web/src. The build bundles that client and its
// worker into the output directory, copies the app sources and reuses the
// design stylesheet as the base sheet.

import { copyFile, mkdir, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, '..');
const srcDir = resolve(here, 'src');
const outDir = resolve(here, 'dist');
const designStyles = resolve(webRoot, '../design/provenance/styles.css');

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

await build({
  entryPoints: [
    resolve(webRoot, 'src/fingerprint.ts'),
    resolve(webRoot, 'src/fingerprint.worker.ts'),
  ],
  outdir: outDir,
  bundle: true,
  format: 'esm',
  logLevel: 'warning',
});

for (const file of ['index.html', 'preview.js', 'app.css']) {
  await copyFile(resolve(srcDir, file), resolve(outDir, file));
}
await copyFile(designStyles, resolve(outDir, 'styles.css'));

console.log('Dockprint web app built in web/app/dist');
