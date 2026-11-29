'use strict';

const assert = require('node:assert/strict');
const { mkdir, readFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/styles.css', ['styles.css', 'text/css']],
  ['/preview.js', ['preview.js', 'text/javascript']],
]);
const server = createServer(async (request, response) => {
  const asset = assets.get(request.url);
  if (!asset || request.method !== 'GET') {
    response.writeHead(404).end();
    return;
  }
  const [filename, contentType] = asset;
  response.writeHead(200, { 'Content-Type': contentType });
  response.end(await readFile(path.join(__dirname, filename)));
});

async function run() {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const url = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  await page.addInitScript({ path: require.resolve('axe-core/axe.min.js') });
  const errors = [];
  const unexpectedRequests = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', async (route) => {
    const request = route.request();
    const address = new URL(request.url());
    if (address.origin === url && assets.has(address.pathname) && request.method() === 'GET') {
      await route.continue();
      return;
    }
    unexpectedRequests.push(`${request.method()} ${address.pathname}`);
    await route.abort();
  });

  const screenshotDir = process.argv[2];
  if (screenshotDir) await mkdir(screenshotDir, { recursive: true });
  async function screenshot(filename) {
    if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, filename), fullPage: true });
  }

  async function accessibility(label) {
    const results = await page.evaluate(() => window.axe.run());
    assert.deepEqual(results.violations.map(({ id, nodes }) => [id, nodes.map(({ target }) => target)]), [], label);
  }

  async function visit(label, title) {
    const link = page.getByRole('navigation').getByRole('link', { name: label, exact: true });
    await link.click();
    const heading = page.getByRole('heading', { name: title, level: 1 });
    await heading.waitFor();
    assert.equal(await link.getAttribute('aria-current'), 'page');
    assert.equal(await heading.evaluate((node) => document.activeElement === node), true);
  }

  async function verify(sample, result) {
    await page.getByLabel('Video file').selectOption(sample);
    await page.getByRole('button', { name: 'Verify video' }).click();
    await page.getByRole('heading', { name: result, exact: true }).waitFor();
  }

  try {
    await page.goto(url);
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Skip to content');
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'main');
    await page.locator('#main').evaluate((node) => node.blur());
    await accessibility('Register');
    await screenshot('register-desktop.png');
    await page.getByRole('button', { name: 'Use sample' }).click();
    await page.getByText('Fingerprint ready.', { exact: true }).waitFor();
    assert.match(await page.locator('#registration-digest').textContent(), /^[a-f0-9]{64}$/);
    await page.getByText('Preview scenarios', { exact: true }).click();
    const mode = page.getByLabel('Wallet and transaction outcome');
    const registrationStatus = page.locator('#register-status');
    await mode.selectOption('rejected');
    await page.getByRole('button', { name: 'Connect wallet', exact: true }).click();
    await registrationStatus.getByText('Wallet connection declined', { exact: true }).waitFor();
    await mode.selectOption('network');
    await page.getByRole('button', { name: 'Connect wallet', exact: true }).click();
    await registrationStatus.getByText('Wrong wallet network', { exact: true }).waitFor();
    await mode.selectOption('success');
    await page.getByRole('button', { name: 'Connect wallet', exact: true }).click();
    const register = page.getByRole('button', { name: 'Register fingerprint', exact: true });
    await mode.selectOption('rpc');
    await register.click();
    await registrationStatus.getByText('Registry connection unavailable', { exact: true }).waitFor();
    await mode.selectOption('rejected');
    await register.click();
    await registrationStatus.getByText('Check your wallet', { exact: true }).waitFor();
    await registrationStatus.getByText('Wallet request rejected', { exact: true }).waitFor();
    await mode.selectOption('pending');
    await register.click();
    await registrationStatus.getByText('Transaction pending', { exact: true }).waitFor();
    assert.equal(await register.isDisabled(), true);
    await page.getByRole('button', { name: 'Confirm pending transaction' }).click();
    await registrationStatus.getByText('Fingerprint registered', { exact: true }).waitFor();
    console.log('PASS registration: local sample, connection rejection, wrong network, RPC failure, wallet rejection, pending, confirmation');

    await visit('Verify', 'Verify a video');
    await page.getByLabel('Expected fingerprint').fill('invalid');
    await page.getByLabel('Video file').selectOption('tide');
    await page.getByRole('button', { name: 'Verify video' }).click();
    assert.equal(await page.getByLabel('Expected fingerprint').getAttribute('aria-invalid'), 'true');
    await page.getByLabel('Expected fingerprint').fill('f'.repeat(64));
    await verify('tide', 'Fingerprint mismatch');
    await page.getByLabel('Expected fingerprint').fill('');
    await verify('breakwater', 'No registration found');
    const lookup = page.getByLabel('Verification availability');
    await lookup.selectOption('rpc');
    await verify('tide', 'Registry connection unavailable');
    await lookup.selectOption('available');
    await page.getByText('Preview scenarios', { exact: true }).click();
    await verify('pier', 'Registration revoked');
    await accessibility('Verify revoked');
    await verify('harbor', 'Active registration found');
    await page.setViewportSize({ width: 390, height: 844 });
    await screenshot('verify-mobile.png');
    console.log('PASS verification: invalid reference, mismatch, missing, RPC failure, revoked, active');

    await page.getByRole('link', { name: 'View record history' }).click();
    const currentRecord = page.getByRole('heading', { name: 'harbor-cut.mp4' });
    await currentRecord.waitFor();
    await page.setViewportSize({ width: 1440, height: 960 });
    const revoke = page.getByRole('button', { name: 'Revoke registration', exact: true });
    await revoke.click();
    await page.getByRole('dialog').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Cancel');
    await accessibility('Revocation dialog');
    await screenshot('revoke-desktop.png');
    await page.keyboard.press('Escape');
    assert.equal(await revoke.evaluate((node) => document.activeElement === node), true);
    await page.getByText('Preview scenarios', { exact: true }).click();
    await mode.selectOption('success');
    await page.getByText('Preview scenarios', { exact: true }).click();
    await revoke.click();
    await page.getByRole('button', { name: 'Confirm revocation' }).click();
    await page.getByText('Registration revoked', { exact: true }).waitFor();
    assert.deepEqual(await page.locator('#record-events li').allTextContents(), ['Registered by the sample publisher', 'Revoked by the sample publisher']);
    assert.equal(await revoke.isVisible(), false);
    await accessibility('History');
    await screenshot('history-desktop.png');
    await visit('Verify', 'Verify a video');
    await verify('harbor', 'Registration revoked');
    console.log('PASS revocation and history: modal keyboard behavior, confirmation, both activity events, verification reflects revocation');

    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      for (const view of ['register', 'verify', 'history']) {
        await page.goto(`${url}/#${view}`);
        await page.locator(`#${view} h1`).waitFor();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${view} overflows at ${width}px`);
      }
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(unexpectedRequests, []);
    console.log('PASS reflow: all screens at 320, 390, 768 and 1440 CSS px');
    console.log('PASS axe-core: zero violations across register, verify, revocation dialog and history');
    console.log('PASS isolation: only local GET requests for prototype assets, zero browser errors');
  } finally {
    await browser.close();
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => server.close());
