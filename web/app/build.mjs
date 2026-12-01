// Build the deployable Dockprint web app.
//
// The app is the provenance design preview extended with the real local
// fingerprinting client from web/src. The build bundles that client and its
// worker into the output directory, copies the app sources and reuses the
// design stylesheet as the base sheet.

import { copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, '..');
const srcDir = resolve(here, 'src');
const outDir = resolve(here, 'dist');
const designStyles = resolve(webRoot, '../design/provenance/styles.css');
const deployment = JSON.parse(process.env.DOCKPRINT_VERIFICATION_DEPLOYMENT ?? 'null');
if (deployment !== null && (
  typeof deployment.rpcPath !== 'string' || !/^\/(?!\/)[a-z0-9_./-]+$/i.test(deployment.rpcPath) ||
  typeof deployment.chainId !== 'string' || !/^0x(?:0|[1-9a-f][0-9a-f]*)$/.test(deployment.chainId) ||
  typeof deployment.address !== 'string' || !/^0x[0-9a-f]{40}$/i.test(deployment.address) ||
  typeof deployment.codeHash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(deployment.codeHash) ||
  !['safe', 'finalized'].includes(deployment.blockTag)
)) {
  throw new Error('Invalid DOCKPRINT_VERIFICATION_DEPLOYMENT. See web/app/README.md.');
}
const deploymentFile = process.env.DOCKPRINT_REGISTRY_DEPLOYMENT_FILE;
const registrationConfig = deploymentFile
  ? JSON.parse(await readFile(deploymentFile, 'utf8'))
  : null;
const { chainId, address, codeHash, confirmations } = registrationConfig ?? {};

const expectedFiles = [
  'app.css',
  'fingerprint.js',
  'fingerprint.worker.js',
  'index.html',
  'preview.js',
  'registry-lookup.js',
  'styles.css',
];

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

await build({
  entryPoints: [
    resolve(webRoot, 'src/fingerprint.ts'),
    resolve(webRoot, 'src/fingerprint.worker.ts'),
    resolve(webRoot, 'src/registry-lookup.ts'),
  ],
  outdir: outDir,
  bundle: true,
  format: 'esm',
  define: { DOCKPRINT_VERIFICATION_DEPLOYMENT: JSON.stringify(deployment) },
  logLevel: 'warning',
});

await build({
  entryPoints: [resolve(srcDir, 'registration.js')],
  outdir: outDir,
  bundle: true,
  format: 'esm',
  external: ['./fingerprint.js', './registry-lookup.js'],
  define: { DOCKPRINT_REGISTRY_DEPLOYMENT: JSON.stringify({ chainId, address, codeHash, confirmations }) },
  logLevel: 'warning',
});

for (const file of ['preview.js', 'app.css']) {
  await copyFile(resolve(srcDir, file), resolve(outDir, file));
}
const html = await readFile(resolve(srcDir, 'index.html'), 'utf8');
await writeFile(resolve(outDir, 'index.html'), deployment
  ? html.replace("connect-src 'none'", "connect-src 'self'")
  : html);
await copyFile(designStyles, resolve(outDir, 'styles.css'));

const produced = await readdir(outDir);
const missing = expectedFiles.filter((file) => !produced.includes(file));
if (missing.length > 0) {
  throw new Error(`The app build is incomplete: ${missing.join(", ")}`);
}

const bundle = await readFile(resolve(outDir, 'fingerprint.js'), 'utf8');
if (!bundle.includes("./fingerprint.worker.js")) {
  throw new Error("The bundle does not load the worker next to it.");
}

console.log(`Dockprint web app built in web/app/dist (${expectedFiles.length} files)`);
