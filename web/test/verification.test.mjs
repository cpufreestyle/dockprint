import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { chromium } from 'playwright';

const deployment = {
  rpcPath: '/fixture-rpc',
  chainId: '0x1a2b',
  address: '0x' + 'ab'.repeat(20),
  codeHash: '0x267aa15037bc9e55a13ac79d317619ac84aed1695e6972ee77d4fcd6bf26ea95',
  blockTag: 'finalized',
};
const snapshot = { number: '0x19', hash: '0x' + 'ab'.repeat(32) };
const pinned = { blockHash: snapshot.hash, requireCanonical: true };
const runtimeCode = '0x' + Buffer.from('fixture runtime').toString('hex');
const file = Buffer.from('private synthetic fixture bytes');
const alteredFile = Buffer.from(file);
alteredFile[0] ^= 1;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const digest = sha256(file);
const alteredDigest = sha256(alteredFile);
const word = (value) => value.toString(16).padStart(64, '0');
const publishers = Array.from({ length: 21 }, (_, index) => word(index + 1).slice(24));

const assets = {
  'index.html': 'text/html',
  'styles.css': 'text/css',
  'app.css': 'text/css',
  'preview.js': 'text/javascript',
  'registration.js': 'text/javascript',
  'fingerprint.js': 'text/javascript',
  'fingerprint.worker.js': 'text/javascript',
  'registry-lookup.js': 'text/javascript',
};

function buildApp(config) {
  execFileSync(process.execPath, ['app/build.mjs'], {
    env: {
      ...process.env,
      DOCKPRINT_VERIFICATION_DEPLOYMENT: JSON.stringify(config),
      DOCKPRINT_REGISTRY_DEPLOYMENT_FILE: '',
    },
  });
}

async function readAssets() {
  return new Map(await Promise.all(Object.keys(assets).map(async (name) =>
    [name, await readFile(new URL(`../app/dist/${name}`, import.meta.url))],
  )));
}

test('built app verifies selected files through a read-only JSON-RPC fixture', { timeout: 120_000 }, async (t) => {
  buildApp(null);
  const defaultBuild = await readAssets();
  let configuredBuild;
  try {
    buildApp(deployment);
    configuredBuild = await readAssets();
  } finally {
    buildApp(null);
  }
  const requests = [];
  const errors = [];
  let mode = 'active';
  let slowLookup;

  async function rpcResult(method, params) {
    if (method === 'eth_chainId') {
      assert.deepEqual(params, []);
      return deployment.chainId;
    }
    if (method === 'eth_getBlockByNumber') {
      assert.ok([deployment.blockTag, snapshot.number].includes(params[0]));
      assert.equal(params[1], false);
      return mode === 'reorg' && params[0] === snapshot.number
        ? { ...snapshot, hash: '0x' + 'f0'.repeat(32) } : snapshot;
    }
    if (method === 'eth_getCode') {
      assert.deepEqual(params, [deployment.address, pinned]);
      return mode === 'wrong-code' ? '0x00' : runtimeCode;
    }
    assert.equal(method, 'eth_call');
    const [{ to, data }, block] = params;
    assert.equal(to, deployment.address);
    assert.deepEqual(block, pinned);
    if (data === '0x2ae9c600') return '0x' + word(1);
    if (data.startsWith('0xecf85d07')) {
      assert.equal(data.length, 202);
      const fileDigest = data.slice(10, 74);
      assert.ok([digest, alteredDigest].includes(fileDigest));
      const offset = Number(BigInt('0x' + data.slice(74, 138)));
      assert.equal(data.slice(138), word(20));
      if (fileDigest === digest && slowLookup) {
        slowLookup.started();
        await slowLookup.released;
      }
      const matches = fileDigest === alteredDigest ? [] : mode === 'mixed' || mode === 'incomplete'
        ? publishers : mode === 'duplicate' ? [publishers[0], publishers[0]] : publishers.slice(0, 1);
      const page = mode === 'incomplete' && offset === 20 ? [] : matches.slice(offset, offset + 20);
      return '0x' + [word(64), word(matches.length), word(page.length), ...page.map((address) => address.padStart(64, '0'))].join('');
    }
    assert.ok(data.startsWith('0x349d60ca'));
    assert.equal(data.length, 138);
    assert.equal(data.slice(74), digest);
    const publisher = data.slice(34, 74);
    assert.ok(publishers.includes(publisher));
    const revoked = mode === 'revoked' || publisher === publishers.at(-1);
    const record = revoked ? [2, 10, 12, 4, 8] : [1, 10, 0, 4, 0];
    if (mode === 'missing-record') record.fill(0);
    return '0x' + record.map(word).join('');
  }

  const server = createServer(async (request, response) => {
    try {
      if (request.method === 'GET') {
        const isDefault = request.url.startsWith('/default/');
        const name = request.url.split('/').at(-1) || 'index.html';
        const asset = (isDefault ? defaultBuild : configuredBuild).get(name);
        if (!asset) return response.writeHead(404).end();
        return response.writeHead(200, { 'Content-Type': assets[name] }).end(asset);
      }
      assert.equal(request.method, 'POST');
      assert.equal(request.url, deployment.rpcPath);
      assert.equal(request.headers.cookie, undefined);
      assert.equal(request.headers.referer, undefined);
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push(body);
      assert.ok(!body.includes('private-video.mp4') && !body.includes(file.toString()));
      const { jsonrpc, id, method, params } = JSON.parse(body);
      assert.equal(jsonrpc, '2.0');
      if (mode === 'offline') return response.writeHead(503).end();
      const result = await rpcResult(method, params);
      return response.writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ jsonrpc, id, result }));
    } catch (error) {
      errors.push(error);
      return response.writeHead(500).end();
    }
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ channel: process.env.DOCKPRINT_CHROMIUM_CHANNEL });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.on('pageerror', (error) => errors.push(error));
  page.on('request', (request) => {
    if (new URL(request.url()).origin !== origin) errors.push(new Error('Unexpected request origin'));
    if (request.method() !== 'GET' && request.url() !== origin + deployment.rpcPath) {
      errors.push(new Error('Unexpected request destination'));
    }
  });
  const select = async (buffer) => {
    await page.locator('#verify-local').setInputFiles({ name: 'private-video.mp4', mimeType: 'video/mp4', buffer });
    const localDigest = page.locator('#verify-local-digest');
    await localDigest.waitFor({ state: 'visible' });
    assert.equal(await localDigest.textContent(), `0x${sha256(buffer)}`);
  };
  const heading = (name) => page.getByRole('heading', { name, exact: true }).waitFor();
  const verify = async (name) => {
    await page.getByRole('button', { name: 'Verify video' }).click();
    await heading(name);
  };

  await t.test('unconfigured builds keep a real file unknown even if its digest matches a sample', async () => {
    const worker = page.waitForEvent('worker');
    await page.goto(origin + '/default/#verify');
    await (await worker).evaluate(() => true);
    await page.context().setOffline(true);
    try {
      await select(Buffer.alloc(0)); // Same digest as the active demonstration record.
      await verify('Registry result unknown');
    } finally {
      await page.context().setOffline(false);
    }
    assert.deepEqual(requests, []);
    await page.locator('#verify-file').selectOption('tide');
    await verify('Active sample registration');
    assert.deepEqual(requests, []);
  });

  await t.test('selection and a mismatched expected digest make no RPC request', async () => {
    await page.goto(origin + '/#verify');
    await page.context().addCookies([{ url: origin, name: 'test-cookie', value: 'private' }]);
    await select(file);
    await page.locator('#expected').fill('0x');
    await page.getByRole('button', { name: 'Verify video' }).click();
    assert.equal(await page.locator('#expected').getAttribute('aria-invalid'), 'true');
    await page.locator('#expected').fill(alteredDigest);
    await verify('Fingerprint mismatch');
    assert.deepEqual(requests, []);
    await page.locator('#expected').fill('0X' + digest.toUpperCase());
    await verify('Active registration found');
    assert.equal(requests.length, 7);
    assert.match(await page.locator('.publisher-records').innerText(), new RegExp(publishers[0]));
    await page.locator('#expected').clear();
  });

  await t.test('altered files are absent after a complete lookup and revoked records remain visible', async () => {
    await select(alteredFile);
    await verify('No registration found');
    mode = 'revoked';
    await select(file);
    await verify('Registration revoked');
    assert.match(await page.locator('.publisher-records').innerText(), /Revoked/);
    assert.equal(await page.locator('#verify-history').isVisible(), false);
  });

  await t.test('publisher ambiguity shows every address and its own status across pages', async () => {
    mode = 'mixed';
    await page.setViewportSize({ width: 390, height: 844 });
    await verify('Multiple publisher registrations found');
    const records = await page.locator('.publisher-records li').allTextContents();
    assert.deepEqual(records, publishers.map((address, index) =>
      `${index < 20 ? 'Active' : 'Revoked'}0x${address}`));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  });

  await t.test('RPC failure, partial enumeration, reorg and wrong bytecode remain unknown', async () => {
    for (const failure of ['offline', 'incomplete', 'duplicate', 'missing-record', 'reorg', 'wrong-code']) {
      mode = failure;
      await verify('Registry result unknown');
      assert.equal(await page.locator('#verify-local-digest').textContent(), '0x' + digest);
      assert.equal(await page.locator('.publisher-records').count(), 0);
    }
    mode = 'active';
    await verify('Active registration found');
  });

  await t.test('a replacement file invalidates an in-flight lookup', async () => {
    const { promise: started, resolve: markStarted } = Promise.withResolvers();
    const { promise: released, resolve: release } = Promise.withResolvers();
    slowLookup = { started: markStarted, released };
    try {
      await page.getByRole('button', { name: 'Verify video' }).click();
      await started;
      await select(alteredFile);
      await verify('No registration found');
    } finally {
      release();
      slowLookup = undefined;
    }
    await heading('No registration found');
  });

  assert.deepEqual(errors, []);
});
