import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, open, readFile, rm, rmdir, utimes, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';

const minute = 60_000;
const mib = 1024 * 1024;
const digest = (bytes) => `0x${createHash('sha256').update(bytes).digest('hex')}`;
const assets = new Map([
  ['/', ['test/fixture.html', 'text/html']],
  ['/fixture.js', ['test/fixture.js', 'text/javascript']],
  ['/fingerprint.js', ['dist/fingerprint.js', 'text/javascript']],
  ['/fingerprint.worker.js', ['dist/fingerprint.worker.js', 'text/javascript']],
]);

test('Chromium local fingerprinting', { timeout: 2 * minute }, async (t) => {
  const requestsAtServer = [];
  const requestsInBrowser = [];
  const pageErrors = [];
  const contents = new Map();
  for (const [path, [file]] of assets) {
    contents.set(path, await readFile(new URL(`../${file}`, import.meta.url)));
  }

  const fixtureDir = await mkdtemp(new URL('./fingerprint-fixtures-', import.meta.url), { encoding: 'utf8' });
  t.after(async () => {
    await rm(join(fixtureDir, 'mutable.mp4'), { force: true });
    await rm(join(fixtureDir, 'large-synthetic.mp4'), { force: true });
    await rmdir(fixtureDir);
  });
  const server = createServer((request, response) => {
    requestsAtServer.push(`${request.method} ${request.url}`);
    const asset = assets.get(request.url);
    if (!asset || request.method !== 'GET') {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      'Content-Type': asset[1],
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; worker-src 'self'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'",
    }).end(contents.get(request.url));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;

  const browser = await chromium.launch({ channel: process.env.DOCKPRINT_CHROMIUM_CHANNEL });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: 'block' });
  context.on('request', (request) => requestsInBrowser.push({
    method: request.method(), url: request.url(), body: request.postDataBuffer(),
  }));
  const page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.addInitScript(() => {
    window.cspViolations = 0;
    window.addEventListener('securitypolicyviolation', () => window.cspViolations++);
  });
  await page.goto(origin);
  await page.waitForFunction(() => Boolean(window.fingerprinter));
  assert.equal(page.workers().length, 1);
  const worker = page.workers()[0];
  await worker.evaluate(() => {
    self.cspViolations = 0;
    self.addEventListener('securitypolicyviolation', () => self.cspViolations++);
  });
  assert.deepEqual(requestsAtServer.slice().sort(), [...assets.keys()].map((path) => `GET ${path}`).sort());
  const initialBrowserRequests = requestsInBrowser.splice(0);
  for (const { method, url, body } of initialBrowserRequests) {
    const address = new URL(url);
    assert.equal(address.origin, origin);
    assert.ok(assets.has(address.pathname));
    assert.equal(address.search, '');
    assert.equal(method, 'GET');
    assert.equal(body, null);
  }
  requestsAtServer.length = 0;
  t.diagnostic(`Chromium ${browser.version()} loaded ${assets.size} loopback assets before file selection.`);

  const input = page.getByLabel('Local file');
  const hashSelection = () => input.evaluate((node) => window.fingerprinter.hashFile(node.files[0]));

  await t.test('SHA-256 known answers, empty file, leading zero, binary and changed bytes', async () => {
    const vectors = [
      ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
      ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
      ['abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq', '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'],
      ['a'.repeat(1_000_000), 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0'],
    ];
    for (const [contents, expected] of vectors) {
      await input.setInputFiles({ name: 'vector.mp4', mimeType: 'video/mp4', buffer: Buffer.from(contents) });
      assert.equal(await hashSelection(), `0x${expected}`);
    }

    const binary = Buffer.from([...Array.from({ length: 256 }, (_, index) => index), 0x03, 0xe9]);
    const original = digest(binary);
    assert.match(original, /^0x00[0-9a-f]{62}$/);
    await input.setInputFiles({ name: 'synthetic.mp4', mimeType: 'video/mp4', buffer: binary });
    assert.equal(await hashSelection(), original);
    await input.setInputFiles({ name: 'renamed.bin', mimeType: 'application/octet-stream', buffer: binary });
    assert.equal(await hashSelection(), original);
    binary[128] ^= 1;
    await input.setInputFiles({ name: 'synthetic.mp4', mimeType: 'video/mp4', buffer: binary });
    assert.notEqual(digest(binary), original);
    assert.equal(await hashSelection(), digest(binary));
  });

  await t.test('an edited disk file invalidates the old selection and can be selected again', async () => {
    const path = join(fixtureDir, 'mutable.mp4');
    await writeFile(path, 'old file');
    await input.setInputFiles(path);
    const lastModified = await input.evaluate((node) => node.files[0].lastModified);
    const modified = Buffer.from('new file');
    await writeFile(path, modified);
    const modifiedTime = new Date(lastModified + 20_000);
    await utimes(path, modifiedTime, modifiedTime);
    await assert.rejects(hashSelection(), /Could not read the file/);
    await input.setInputFiles(path);
    assert.equal(await hashSelection(), digest(modified));
  });

  await t.test('pre-abort, mid-hash abort and latest selection win', async () => {
    const results = await page.evaluate(async () => {
      const client = window.fingerprinter;
      const large = new File([new Uint8Array(16 * 1024 * 1024)], 'large.mp4');
      const replacement = new File(['abc'], 'replacement.mp4');

      let preAbortProgress = 0;
      const preAbort = await client.hashFile(replacement, {
        signal: AbortSignal.abort(),
        onProgress: () => preAbortProgress++,
      }).catch((error) => error.name);

      const controller = new AbortController();
      let updates = 0;
      const cancellation = await client.hashFile(large, {
        signal: controller.signal,
        onProgress: () => {
          updates++;
          controller.abort();
        },
      }).catch((error) => error.name);

      const superseded = client.hashFile(large).catch((error) => error.name);
      const latest = await client.hashFile(replacement);
      return { preAbort, preAbortProgress, cancellation, updates, superseded: await superseded, latest };
    });
    assert.deepEqual(results, {
      preAbort: 'AbortError', preAbortProgress: 0, cancellation: 'AbortError', updates: 1,
      superseded: 'AbortError', latest: digest('abc'),
    });
  });

  await t.test('offline 256 MiB + 17 bytes from disk, bounded worker reads', async (largeTest) => {
    await context.setOffline(true);
    await worker.evaluate(() => {
      const read = FileReader.prototype.readAsArrayBuffer;
      const readers = new Set();
      self.readStats = { calls: 0, maxBytes: 0, maxConcurrent: 0 };
      FileReader.prototype.readAsArrayBuffer = function (blob) {
        const concurrent = [...readers].filter((reader) => reader.readyState === FileReader.LOADING).length + 1;
        readers.add(this);
        self.readStats.calls++;
        self.readStats.maxBytes = Math.max(self.readStats.maxBytes, blob.size);
        self.readStats.maxConcurrent = Math.max(self.readStats.maxConcurrent, concurrent);
        return read.call(this, blob);
      };
    });

    const path = join(fixtureDir, 'large-synthetic.mp4');
    const file = await open(path, 'w');
    const reference = createHash('sha256');
    const chunk = Buffer.alloc(mib);
    const tail = Buffer.from('Dockprint fixture');
    try {
      for (let index = 0; index < 256; index++) {
        chunk.fill(index);
        await file.writeFile(chunk);
        reference.update(chunk);
      }
      await file.writeFile(tail);
      reference.update(tail);
    } finally {
      await file.close();
    }

    await input.setInputFiles(path);
    const result = await input.evaluate(async (node) => {
      const progress = [];
      const hash = await window.fingerprinter.hashFile(node.files[0], {
        onProgress: (update) => progress.push(update),
      });
      return { hash, progress };
    });
    assert.equal(result.hash, `0x${reference.digest('hex')}`);
    assert.deepEqual(result.progress, Array.from({ length: 257 }, (_, index) => ({
      bytesHashed: Math.min((index + 1) * mib, 256 * mib + tail.length),
      totalBytes: 256 * mib + tail.length,
    })));
    const reads = await worker.evaluate(() => self.readStats);
    assert.deepEqual(reads, { calls: 257, maxBytes: mib, maxConcurrent: 1 });
    largeTest.diagnostic(`${256 * mib + tail.length} bytes matched Node SHA-256 in ${reads.calls} reads, at most ${reads.maxBytes} bytes per read and ${reads.maxConcurrent} concurrent read.`);
  });

  await t.test('no requests during online or offline file operations', async (networkTest) => {
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(requestsInBrowser, []);
    assert.deepEqual(requestsAtServer, []);
    assert.equal(await page.evaluate(() => window.cspViolations), 0);
    assert.equal(await worker.evaluate(() => self.cspViolations), 0);
    networkTest.diagnostic('After startup, 0 browser requests, 0 loopback server requests and 0 page or worker CSP violations.');
  });

  await t.test('disposing the worker cancels pending work and rejects further calls', async () => {
    const results = await page.evaluate(async () => {
      const client = window.fingerprinter;
      const file = new File(['abc'], 'synthetic.mp4');
      const pending = client.hashFile(file).catch((error) => error.name);
      client.dispose();
      return [await pending, await client.hashFile(file).catch((error) => error.message)];
    });
    assert.deepEqual(results, ['AbortError', 'The local fingerprint worker is unavailable.']);
  });
});
