import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// All addresses, bytecode, block data and transaction hashes here are synthetic.
const publisher = `0x${'11'.repeat(20)}`;
const alternate = `0x${'22'.repeat(20)}`;
const address = `0x${'33'.repeat(20)}`;
const hash = `0x${'44'.repeat(32)}`;
const blockHash = `0x${'55'.repeat(32)}`;
const digest = '0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const data = `0xe1fa8e84${digest.slice(2)}`;
const word = (value) => `0x${value.padStart(64, '0')}`;
const topic = '0xda6a430124501d8a702d221b2309e7b75549c58f0d6b647b4dbf659d9a2647a1';
const file = { name: 'private-name.mp4', mimeType: 'video/mp4', buffer: Buffer.from('abc') };
const tx = { from: publisher, to: address, data, value: '0x0', chainId: '0x190' };
const receipt = {
  from: publisher, to: address, transactionHash: hash, blockNumber: '0x11', blockHash, status: '0x1',
  logs: [{
    address, transactionHash: hash, blockNumber: '0x11', blockHash, data: word('60'),
    topics: [topic, word(publisher.slice(2)), digest],
  }],
};

async function installWallet(page) {
  await page.addInitScript(({ publisher, hash, blockHash, wordOne }) => {
    const listeners = new Map();
    const wallet = {
      account: publisher, chain: '0x190', code: '0x6000', head: '0x11',
      calls: [], receipt: null, canonicalHash: blockHash,
      emit(event) { for (const listener of listeners.get(event) ?? []) listener(); },
      on(event, listener) { listeners.set(event, [...(listeners.get(event) ?? []), listener]); },
      async request(call) {
        this.calls.push(call);
        switch (call.method) {
          case 'eth_requestAccounts':
            if (this.connectError) throw { code: this.connectError };
            return [this.account];
          case 'eth_accounts': return this.account ? [this.account] : [];
          case 'eth_chainId': return this.chain;
          case 'eth_getCode':
            if (this.holdCode) await new Promise((resolve) => { this.releaseCode = resolve; });
            return this.code;
          case 'eth_call':
            if (call.params[0].data === '0x2ae9c600') return wordOne;
            if (this.revertData) throw { data: this.revertData };
            return '0x';
          case 'eth_sendTransaction':
            if (this.sendError) throw { code: this.sendError };
            return hash;
          case 'eth_getTransactionReceipt': return this.receipt;
          case 'eth_blockNumber': return this.head;
          case 'eth_getBlockByNumber': return { hash: this.canonicalHash, number: '0x11', timestamp: '0x60' };
          default: throw new Error(`Unexpected call: ${call.method}`);
        }
      },
    };
    window.ethereum = wallet;
  }, { publisher, hash, blockHash, wordOne: word('1') });
}

test('Chromium registration with an injected mock wallet', { timeout: 120_000 }, async (t) => {
  const fixture = await mkdtemp(fileURLToPath(new URL('./registration-fixture-', import.meta.url)));
  const configPath = join(fixture, 'deployment.json');
  await writeFile(configPath, JSON.stringify({
    chainId: '0x190', address, confirmations: 2,
    codeHash: '0x07ad118d6cc8642c86c03827f276d8b791a65e5c99a3845faf186be720a1455d',
  }));
  t.after(async () => {
    await rm(configPath);
    await rmdir(fixture);
  });
  const app = new URL('../app/', import.meta.url);
  const buildApp = (deploymentFile = '') => execFileSync(process.execPath, [fileURLToPath(new URL('build.mjs', app))], {
    env: {
      ...process.env,
      DOCKPRINT_REGISTRY_DEPLOYMENT_FILE: deploymentFile,
      DOCKPRINT_VERIFICATION_DEPLOYMENT: 'null',
    },
  });
  const assets = new Map();
  let configuredBundle;
  try {
    buildApp(configPath);
    configuredBundle = await readFile(new URL('dist/registration.js', app));
  } finally {
    buildApp();
  }
  for (const asset of [
    'index.html', 'app.css', 'styles.css', 'preview.js', 'registration.js',
    'fingerprint.js', 'fingerprint.worker.js', 'registry-lookup.js',
  ]) {
    assets.set(asset, await readFile(new URL(`dist/${asset}`, app)));
  }
  const pages = [];
  const requests = [];
  const unexpected = [];
  const server = createServer((request, response) => {
    requests.push([request.method, request.url]);
    const [, mode, name = ''] = request.url.split('/');
    const asset = name || 'index.html';
    if (request.method !== 'GET' || !['configured', 'default'].includes(mode) || !assets.has(asset)) {
      unexpected.push(request.url);
      response.writeHead(404).end();
      return;
    }
    const mime = asset.endsWith('.js') ? 'text/javascript' : asset.endsWith('.css') ? 'text/css' : 'text/html';
    const body = mode === 'configured' && asset === 'registration.js' ? configuredBundle : assets.get(asset);
    response.writeHead(200, { 'Content-Type': mime }).end(body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ channel: process.env.DOCKPRINT_CHROMIUM_CHANNEL });
  t.after(() => browser.close());
  t.diagnostic(`Chromium ${browser.version()}, synthetic wallet and receipts only.`);

  async function open(mode = 'configured') {
    const page = await browser.newPage();
    pages.push(page);
    page.on('pageerror', (error) => unexpected.push(error.message));
    page.on('request', (request) => {
      if (!request.url().startsWith(origin + '/') || request.postData() !== null) unexpected.push(request.url());
    });
    await page.addInitScript(() => {
      window.cspViolations = 0;
      window.addEventListener('securitypolicyviolation', () => window.cspViolations++);
    });
    await installWallet(page);
    await page.goto(`${origin}/${mode}/`);
    const input = page.locator('#local-video');
    const register = page.locator('#register-action');
    const connect = page.getByRole('button', { name: 'Connect wallet', exact: true });
    const check = page.getByRole('button', { name: 'Check transaction status' });
    await input.setInputFiles(file);
    await page.waitForFunction((digest) => document.querySelector('#registration-digest').textContent === digest, digest);
    const calls = async (method) => page.evaluate((method) =>
      window.ethereum.calls.filter((call) => !method || call.method === method), method);
    assert.deepEqual(await calls(), []);
    const status = (title) => page.locator('#register-status').getByText(title, { exact: true }).waitFor();
    return { page, input, register, connect, check, calls, status };
  }

  await t.test('default build hashes and connects while registration stays disabled', async () => {
    const { page, register, connect, calls } = await open('default');
    await connect.click();
    await page.getByText(publisher, { exact: true }).waitFor();
    await page.getByText(/verified testnet registry is configured/).waitFor();
    assert.equal(await register.isDisabled(), true);
    assert.ok(!(await calls()).some(({ params }) => JSON.stringify(params).includes(digest)));
  });

  await t.test('connection rejection, wrong network, account change and disconnect', async () => {
    const { page, register, connect, calls } = await open();
    await page.evaluate(() => { window.ethereum.connectError = 4001; });
    await connect.click();
    await page.getByText('Wallet connection rejected.').waitFor();
    await page.evaluate(() => Object.assign(window.ethereum, { connectError: null, chain: '0x1' }));
    await connect.click();
    await page.getByText('Switch to ME Network Beta Testnet in your wallet.').waitFor();
    assert.equal(await register.isDisabled(), true);
    await page.evaluate((alternate) => {
      window.ethereum.chain = '0x190';
      window.ethereum.account = alternate;
      window.ethereum.emit('chainChanged');
      window.ethereum.emit('accountsChanged');
    }, alternate);
    await page.getByText(alternate, { exact: true }).waitFor();
    assert.equal(await register.isEnabled(), true);
    assert.deepEqual(await calls('eth_sendTransaction'), []);
    await page.evaluate(() => window.ethereum.emit('disconnect'));
    await page.getByText('Wallet disconnected. Reconnect to continue.').waitFor();
    assert.equal(await register.isDisabled(), true);
  });

  await t.test('the displayed publisher and digest authorize one write, with finality and matching event', async () => {
    const { page, register, connect, check, calls, status } = await open();
    await connect.click();
    await page.getByText(publisher, { exact: true }).waitFor();
    assert.deepEqual(await calls('eth_call'), []);
    await register.click();
    await status('Transaction pending');
    await page.waitForFunction(() => window.ethereum.calls.some(({ method }) => method === 'eth_getTransactionReceipt'));
    await page.evaluate((receipt) => { window.ethereum.receipt = receipt; }, receipt);
    await check.click();
    await page.waitForFunction(() => !document.querySelector('#check-registration').disabled);
    await status('Transaction pending');
    assert.equal(await register.isDisabled(), true);
    await page.evaluate(() => { window.ethereum.head = '0x12'; });
    await check.click();
    await status('Fingerprint registered');
    assert.deepEqual(await calls('eth_sendTransaction'), [{ method: 'eth_sendTransaction', params: [tx] }]);
    assert.deepEqual((await calls('eth_call')).map(({ params }) => params), [
      [{ to: address, data: '0x2ae9c600' }, 'latest'],
      [{ from: publisher, to: address, data, value: '0x0' }, 'latest'],
    ]);
    assert.equal(await register.isDisabled(), true);
  });

  await t.test('a changed file and a changed account each invalidate signing preflight', async () => {
    for (const change of ['file', 'account']) {
      const { page, input, connect, register, calls, status } = await open();
      await connect.click();
      await page.getByText(publisher, { exact: true }).waitFor();
      await page.evaluate(() => { window.ethereum.holdCode = true; });
      await register.click();
      await status('Registration approval');
      await page.waitForFunction(() => Boolean(window.ethereum.releaseCode));
      if (change === 'file') {
        await input.setInputFiles({ ...file, buffer: Buffer.from('replacement') });
      } else {
        await page.evaluate((alternate) => {
          window.ethereum.account = alternate;
          window.ethereum.emit('accountsChanged');
        }, alternate);
      }
      await page.evaluate(() => window.ethereum.releaseCode());
      await status('Registration review changed');
      assert.deepEqual(await calls('eth_sendTransaction'), []);
      assert.equal((await calls('eth_call')).some(({ params }) => params[0].data === data), false);
    }
  });

  await t.test('incorrect runtime code and duplicate preflight never prompt the wallet', async () => {
    const { page, connect, register, calls, status } = await open();
    await connect.click();
    await page.getByText(publisher, { exact: true }).waitFor();
    await page.evaluate(() => { window.ethereum.code = '0x6001'; });
    await register.click();
    await status('Registry unavailable');
    await page.evaluate((data) => Object.assign(window.ethereum, { code: '0x6000', revertData: data }),
      `0xe894c3b8${word(publisher.slice(2)).slice(2)}${digest.slice(2)}`);
    await register.click();
    await status('Fingerprint already registered');
    assert.deepEqual(await calls('eth_sendTransaction'), []);
  });

  await t.test('signature rejection, a reverted receipt and an ambiguous send remain distinct', async () => {
    const { page, connect, register, calls, status } = await open();
    await connect.click();
    await page.getByText(publisher, { exact: true }).waitFor();
    await page.evaluate(() => { window.ethereum.sendError = 4001; });
    await register.click();
    await status('Wallet request rejected');
    await page.evaluate((receipt) => Object.assign(window.ethereum, {
      sendError: null, receipt: { ...receipt, status: '0x0', logs: [] }, head: '0x12',
    }), receipt);
    await register.click();
    await status('Transaction failed');
    await page.evaluate(() => { window.ethereum.sendError = -32603; });
    await register.click();
    await status('Transaction outcome unknown');
    assert.equal(await register.isDisabled(), true);
    assert.equal((await calls('eth_sendTransaction')).length, 3);
  });

  await t.test('noncanonical blocks and mismatched events cannot confirm', async () => {
    const { page, connect, register, check, calls, status } = await open();
    await connect.click();
    await page.getByText(publisher, { exact: true }).waitFor();
    await page.evaluate(({ receipt, hash }) => Object.assign(window.ethereum, {
      receipt, canonicalHash: hash, head: '0x12',
    }), { receipt, hash });
    await register.click();
    await status('Transaction outcome unknown');
    await page.evaluate(({ blockHash, receipt }) => {
      window.ethereum.canonicalHash = blockHash;
      window.ethereum.receipt = { ...receipt, logs: [] };
    }, { blockHash, receipt });
    await check.click();
    await page.waitForFunction(() => window.ethereum.calls.filter(({ method }) => method === 'eth_getBlockByNumber').length >= 2);
    await page.waitForFunction(() => !document.querySelector('#check-registration').disabled);
    await status('Transaction outcome unknown');
    assert.equal(await register.isDisabled(), true);
    assert.equal((await calls('eth_sendTransaction')).length, 1);
  });

  for (const page of pages) {
    assert.equal(await page.evaluate(() => window.cspViolations), 0);
    await page.close();
  }
  assert.ok(requests.every(([method, url]) => method === 'GET' && !url.includes('?')));
  assert.deepEqual(unexpected, []);
});
