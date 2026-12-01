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
const registrationBlockHash = `0x${'66'.repeat(32)}`;
const registrationHash = `0x${'77'.repeat(32)}`;
const codeHash = '0x07ad118d6cc8642c86c03827f276d8b791a65e5c99a3845faf186be720a1455d';
const digest = '0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const data = `0xe1fa8e84${digest.slice(2)}`;
const word = (value) => `0x${value.padStart(64, '0')}`;
const topic = '0xda6a430124501d8a702d221b2309e7b75549c58f0d6b647b4dbf659d9a2647a1';
const revokedTopic = '0x1ca9c43de7d16e40f0f81485e4c96447bf4737a4bd8fd05787b04880167ee79c';
const rpcPath = '/history-rpc';
const file = { name: 'private-name.mp4', mimeType: 'video/mp4', buffer: Buffer.from('abc') };
const tx = { from: publisher, to: address, data, value: '0x0', chainId: '0x190' };
const receipt = {
  from: publisher, to: address, transactionHash: hash, blockNumber: '0x11', blockHash, status: '0x1',
  logs: [{
    address, transactionHash: hash, blockNumber: '0x11', blockHash, data: word('60'),
    topics: [topic, word(publisher.slice(2)), digest],
  }],
};
const recordWords = word(publisher.slice(2)).slice(2) + digest.slice(2);
const revokeTx = { ...tx, data: '0x88e62721' + recordWords };
const revokedReceipt = { ...receipt, logs: [{ ...receipt.logs[0], topics: [revokedTopic, word(publisher.slice(2)), digest] }] };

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
    codeHash,
  }));
  t.after(async () => {
    await rm(configPath);
    await rmdir(fixture);
  });
  const app = new URL('../app/', import.meta.url);
  const buildApp = (deploymentFile = '', verification = null) => execFileSync(process.execPath, [fileURLToPath(new URL('build.mjs', app))], {
    env: {
      ...process.env,
      DOCKPRINT_REGISTRY_DEPLOYMENT_FILE: deploymentFile,
      DOCKPRINT_VERIFICATION_DEPLOYMENT: JSON.stringify(verification),
    },
  });
  const assets = new Map();
  const historyAssets = new Map();
  let configuredBundle;
  try {
    buildApp(configPath, { rpcPath, chainId: '0x190', address, codeHash, blockTag: 'finalized' });
    configuredBundle = await readFile(new URL('dist/registration.js', app));
    for (const asset of ['index.html', 'registry-lookup.js']) {
      historyAssets.set(asset, await readFile(new URL(`dist/${asset}`, app)));
    }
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
  const registrationBlock = { hash: registrationBlockHash, number: '0x10', timestamp: '0x50' };
  const revokedBlock = { hash: blockHash, number: '0x11', timestamp: '0x60' };
  let historyRevoked = false;
  let historyRevocationHash = hash;
  let duplicateHistory = false;
  function historyRpc(method, params) {
    const block = historyRevoked ? revokedBlock : registrationBlock;
    const pinned = { blockHash: block.hash, requireCanonical: true };
    switch (method) {
      case 'eth_chainId': return '0x190';
      case 'eth_getBlockByNumber':
        assert.equal(params[1], false);
        assert.ok(['finalized', '0x10', '0x11'].includes(params[0]));
        return params[0] === 'finalized' ? block : params[0] === '0x10' ? registrationBlock : revokedBlock;
      case 'eth_getCode':
        assert.deepEqual(params, [address, pinned]);
        return '0x6000';
      case 'eth_call': {
        const [{ to, data }, reference] = params;
        assert.equal(to, address);
        assert.deepEqual(reference, pinned);
        if (data === '0x2ae9c600') return word('1');
        const words = data.startsWith('0xecf85d07')
          ? ['40', '1', '1', publisher.slice(2)]
          : historyRevoked ? ['2', '50', '60', '10', '11'] : ['1', '50', '0', '10', '0'];
        const expected = data.startsWith('0xecf85d07')
          ? '0xecf85d07' + digest.slice(2) + word('0').slice(2) + word('14').slice(2)
          : '0x349d60ca' + recordWords;
        assert.equal(data, expected);
        return '0x' + words.map((field) => word(field).slice(2)).join('');
      }
      case 'eth_getLogs': {
        const [filter] = params;
        const registered = filter.topics[0] === topic;
        const event = registered ? {
          ...receipt.logs[0], transactionHash: registrationHash, blockHash: registrationBlockHash,
          blockNumber: '0x10', data: word('50'),
        } : { ...revokedReceipt.logs[0], transactionHash: historyRevocationHash };
        assert.deepEqual(filter, { address, blockHash: event.blockHash, topics: event.topics });
        const log = { ...event, removed: false, transactionIndex: '0x0', logIndex: '0x0' };
        return duplicateHistory ? [log, log] : [log];
      }
      default: throw new Error('Unexpected history RPC: ' + method);
    }
  }
  const server = createServer(async (request, response) => {
    if (request.method === 'POST' && request.url === rpcPath) {
      try {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = Buffer.concat(chunks).toString('utf8');
        assert.doesNotMatch(body, /private-name\.mp4|"abc"/);
        const { jsonrpc, id, method, params } = JSON.parse(body);
        assert.equal(jsonrpc, '2.0');
        const result = historyRpc(method, params);
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc, id, result }));
      } catch (error) {
        unexpected.push(error.message);
        response.writeHead(500).end();
      }
      return;
    }
    requests.push([request.method, request.url]);
    const [, mode, name = ''] = request.url.split('/');
    const asset = name || 'index.html';
    if (request.method !== 'GET' || !['configured', 'default', 'history', 'read-only'].includes(mode) || !assets.has(asset)) {
      unexpected.push(request.url);
      response.writeHead(404).end();
      return;
    }
    const mime = asset.endsWith('.js') ? 'text/javascript' : asset.endsWith('.css') ? 'text/css' : 'text/html';
    const body = ['configured', 'history'].includes(mode) && asset === 'registration.js' ? configuredBundle
      : (['history', 'read-only'].includes(mode) && historyAssets.get(asset)) || assets.get(asset);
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
      if (['history', 'read-only'].includes(mode) && request.method() === 'POST' && request.url() === origin + rpcPath) return;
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

  async function openHistory(mode = 'history') {
    historyRevoked = false;
    historyRevocationHash = hash;
    duplicateHistory = false;
    const { page, calls } = await open(mode);
    await page.getByRole('link', { name: 'History', exact: true }).click();
    await page.getByLabel('SHA-256 fingerprint').fill(digest);
    await page.getByRole('button', { name: 'Find records' }).click();
    await page.getByText(publisher, { exact: true }).and(page.locator('#live-record-publisher')).waitFor();
    const revoke = page.locator('#revoke-action');
    const connect = page.locator('#history-connect');
    const confirm = page.getByRole('button', { name: 'Confirm revocation' });
    const status = (title) => page.locator('#revoke-status').getByText(title, { exact: true }).waitFor();
    const evidence = page.locator('#live-record-events');
    return { page, calls, revoke, connect, confirm, status, evidence };
  }

  await t.test('read-only history is available without enabling wallet writes', async () => {
    const { page, calls, connect, revoke, evidence } = await openHistory('read-only');
    await evidence.getByText('Transaction hash ' + registrationHash).waitFor();
    await page.getByText(/Revocation requires matching verified registry/).waitFor();
    assert.equal(await connect.isVisible(), false);
    assert.equal(await revoke.isVisible(), false);
    assert.deepEqual(await calls(), []);
  });

  await t.test('history exposes revocation only to the active publisher on the target chain', async () => {
    const { page, calls, connect, revoke, confirm, evidence } = await openHistory();
    await evidence.getByText('Transaction hash ' + registrationHash).waitFor();
    assert.equal(await revoke.isVisible(), false);
    await page.evaluate((alternate) => { window.ethereum.account = alternate; }, alternate);
    await connect.click();
    await page.getByText('Switch to the registering publisher’s account to revoke.').waitFor();
    await revoke.dispatchEvent('click');
    assert.equal(await confirm.isVisible(), false);
    await page.evaluate((publisher) => {
      window.ethereum.account = publisher;
      window.ethereum.chain = '0x1';
      window.ethereum.emit('chainChanged');
    }, publisher);
    await page.getByText('Switch to ME Network Beta Testnet in your wallet.', { exact: true })
      .and(page.locator('#history-wallet-status')).waitFor();
    assert.equal(await revoke.isVisible(), false);
    await page.evaluate(() => {
      window.ethereum.chain = '0x190';
      window.ethereum.emit('chainChanged');
    });
    await revoke.click();
    await confirm.waitFor();
    await page.locator('#revoke-dialog').getByText(publisher, { exact: true }).waitFor();
    await page.locator('#revoke-dialog').getByText(digest, { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await confirm.isVisible(), false);
    assert.equal(await revoke.evaluate((button) => button === document.activeElement), true);
    assert.deepEqual(await calls('eth_sendTransaction'), []);
  });

  await t.test('a wallet account change during revocation preflight prevents signing', async () => {
    const { page, calls, connect, revoke, confirm, status } = await openHistory();
    await connect.click();
    await page.evaluate(() => { window.ethereum.holdCode = true; });
    await revoke.click();
    await confirm.click();
    await page.waitForFunction(() => Boolean(window.ethereum.releaseCode));
    await page.evaluate((alternate) => {
      window.ethereum.account = alternate;
      window.ethereum.emit('accountsChanged');
      window.ethereum.releaseCode();
    }, alternate);
    await status('Revocation review changed');
    assert.deepEqual(await calls('eth_sendTransaction'), []);
    assert.equal(await revoke.isVisible(), false);
  });

  await t.test('wallet rejection preserves the active record and stale repeated revocation is blocked', async () => {
    const { page, calls, connect, revoke, confirm, status, evidence } = await openHistory();
    await connect.click();
    await page.evaluate(() => { window.ethereum.sendError = 4001; });
    await revoke.click();
    await confirm.click();
    await status('Wallet request rejected');
    assert.equal(await evidence.getByText('Revoked', { exact: true }).count(), 0);
    await page.evaluate((revertData) => Object.assign(window.ethereum, { sendError: null, revertData }),
      '0xb19c4fcf' + recordWords);
    await revoke.click();
    await confirm.click();
    await status('Registration already revoked');
    await page.getByText('Looking up registrations…', { exact: true }).waitFor({ state: 'hidden' });
    assert.equal(await revoke.isVisible(), false);
    await revoke.dispatchEvent('click');
    assert.equal(await confirm.isVisible(), false);
    assert.deepEqual((await calls('eth_sendTransaction')).map(({ params }) => params[0]), [revokeTx]);
  });

  await t.test('only a canonical confirmed revocation updates the timeline, and both network events survive reload', async () => {
    const { page, calls, connect, revoke, confirm, status, evidence } = await openHistory();
    await connect.click();
    await revoke.click();
    await confirm.click();
    await status('Revocation pending');
    await page.evaluate((receipt) => { window.ethereum.receipt = receipt; }, revokedReceipt);
    const check = page.locator('#check-revocation');
    await check.click();
    await status('Revocation pending');
    assert.equal(await evidence.getByText('Revoked', { exact: true }).count(), 0);
    await page.evaluate((receipt) => Object.assign(window.ethereum, { head: '0x12', receipt }), receipt);
    await check.click();
    await status('Revocation outcome unknown');
    assert.equal(await evidence.getByText('Revoked', { exact: true }).count(), 0);
    await page.evaluate((receipt) => { window.ethereum.receipt = receipt; }, revokedReceipt);
    await check.click();
    await status('Revocation confirmed');
    await evidence.getByText('Revoked · confirmed in wallet', { exact: true }).waitFor();
    assert.equal(await revoke.isVisible(), false);
    historyRevoked = true;
    await page.reload();
    await evidence.getByText('Transaction hash ' + hash).waitFor();
    assert.deepEqual(await evidence.locator('strong').allTextContents(), ['Registered', 'Revoked']);
    assert.deepEqual(await evidence.getByText(/Transaction hash/).allTextContents(),
      ['Transaction hash ' + registrationHash, 'Transaction hash ' + hash]);
    assert.equal(await revoke.isVisible(), false);
    assert.deepEqual(await calls('eth_sendTransaction'), []);
  });

  await t.test('real verification links to publisher history and incomplete event evidence preserves record metadata', async () => {
    const { page, evidence } = await openHistory();
    duplicateHistory = true;
    await page.getByRole('link', { name: 'Verify', exact: true }).click();
    await page.locator('#verify-local').setInputFiles(file);
    await page.getByText('Fingerprint ready.', { exact: true }).and(page.locator('#verify-hash-status')).waitFor();
    await page.getByRole('button', { name: 'Verify video' }).click();
    await page.getByRole('link', { name: 'View record history for ' + publisher }).click();
    await page.getByText(/Canonical event evidence is unavailable/).waitFor();
    assert.deepEqual(await evidence.locator('strong').allTextContents(), ['Registered']);
    assert.equal(await evidence.getByText(/Transaction hash/).count(), 0);
    assert.match(await evidence.innerText(), /Block 16/);
  });

  await t.test('a refreshed canonical record reconciles a revocation with a different transaction hash', async () => {
    const { page, calls, connect, revoke, confirm, status, evidence } = await openHistory();
    await connect.click();
    await revoke.click();
    await confirm.click();
    await status('Revocation pending');
    historyRevoked = true;
    historyRevocationHash = '0x' + 'aa'.repeat(32);
    await page.getByRole('button', { name: 'Find records' }).click();
    await status('Revocation found in registry');
    await evidence.getByText('Transaction hash ' + historyRevocationHash).waitFor();
    assert.equal(await page.locator('#check-revocation').isVisible(), false);
    assert.equal(await revoke.isVisible(), false);
    assert.equal((await calls('eth_sendTransaction')).length, 1);
  });

  for (const page of pages) {
    assert.equal(await page.evaluate(() => window.cspViolations), 0);
    await page.close();
  }
  assert.ok(requests.every(([method, url]) => method === 'GET' && !url.includes('?')));
  assert.deepEqual(unexpected, []);
});
