import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createRelayServer } from '../server.mjs';

let upstream;
let upstreamUrl;
let upstreamCalls;
let relay;
let relayUrl;

before(async () => {
  upstreamCalls = [];
  upstream = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    upstreamCalls.push({ url: request.url, body, method: request.method });
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x190' }));
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  upstreamUrl = `http://127.0.0.1:${upstream.address().port}`;

  relay = createRelayServer({ upstream: upstreamUrl });
  await new Promise((resolve) => relay.listen(0, '127.0.0.1', resolve));
  relayUrl = `http://127.0.0.1:${relay.address().port}`;
});

after(async () => {
  await new Promise((resolve) => relay.close(resolve));
  await new Promise((resolve) => upstream.close(resolve));
});

async function post(payload, { raw } = {}) {
  const response = await fetch(`${relayUrl}/rpc`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: raw ?? JSON.stringify(payload),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

test('forwards an allowed read call to the upstream', async () => {
  upstreamCalls.length = 0;
  const { status, body } = await post({
    jsonrpc: '2.0',
    id: 7,
    method: 'eth_chainId',
    params: [],
  });
  assert.equal(status, 200);
  assert.equal(body.result, '0x190');
  assert.equal(upstreamCalls.length, 1);
  assert.equal(JSON.parse(upstreamCalls[0].body).method, 'eth_chainId');
});

test('forwards an eth_call with its data untouched', async () => {
  upstreamCalls.length = 0;
  const call = {
    jsonrpc: '2.0',
    id: 8,
    method: 'eth_call',
    params: [{ to: '0x' + '00'.repeat(20), data: '0x' + '00'.repeat(64) }, 'latest'],
  };
  await post(call);
  assert.deepEqual(JSON.parse(upstreamCalls[0].body), call);
});

test('forwards the code read the verification reader needs', async () => {
  upstreamCalls.length = 0;
  const { status } = await post({
    jsonrpc: '2.0',
    id: 15,
    method: 'eth_getCode',
    params: ['0x1111111111111111111111111111111111111111', 'latest'],
  });
  assert.equal(status, 200);
  assert.equal(upstreamCalls.length, 1);
});

test('serves the relay on the configured path only', async () => {
  upstreamCalls.length = 0;
  const server = createRelayServer({ upstream: upstreamUrl, rpcPath: '/registry' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  const served = await fetch(`${base}/registry`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 16, method: 'eth_chainId' }),
  });
  assert.equal(served.status, 200);

  const defaultPath = await fetch(`${base}/rpc`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 17, method: 'eth_chainId' }),
  });
  assert.equal(defaultPath.status, 404);
  await new Promise((resolve) => server.close(resolve));
});

test('refuses a write call and does not reach the upstream', async () => {
  upstreamCalls.length = 0;
  const { status, body } = await post({
    jsonrpc: '2.0',
    id: 9,
    method: 'eth_sendRawTransaction',
    params: ['0xdeadbeef'],
  });
  assert.equal(status, 403);
  assert.equal(body.error.code, -32001);
  assert.equal(upstreamCalls.length, 0);
});

test('refuses a batch that mixes a read with a write', async () => {
  upstreamCalls.length = 0;
  const { status } = await post([
    { jsonrpc: '2.0', id: 10, method: 'eth_chainId' },
    { jsonrpc: '2.0', id: 11, method: 'eth_sendTransaction' },
  ]);
  assert.equal(status, 403);
  assert.equal(upstreamCalls.length, 0);
});

test('refuses a body that is not JSON', async () => {
  upstreamCalls.length = 0;
  const { status, body } = await post(null, { raw: 'not json' });
  assert.equal(status, 400);
  assert.equal(body.error.code, -32700);
  assert.equal(upstreamCalls.length, 0);
});

test('refuses a body over the size limit', async () => {
  upstreamCalls.length = 0;
  const { status } = await post({
    jsonrpc: '2.0',
    id: 12,
    method: 'eth_call',
    params: [{ data: '0x' + '11'.repeat(200000) }],
  });
  assert.equal(status, 413);
  assert.equal(upstreamCalls.length, 0);
});

test('answers with an unavailable result when the upstream fails', async () => {
  const broken = createRelayServer({ upstream: 'http://127.0.0.1:1/' });
  await new Promise((resolve) => broken.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${broken.address().port}/rpc`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 13, method: 'eth_chainId' }),
  });
  const body = await response.json();
  assert.equal(response.status, 502);
  assert.equal(body.error.code, -32603);
  assert.equal(body.error.message, 'The registry endpoint is unavailable.');
  await new Promise((resolve) => broken.close(resolve));
});

test('serves the built app and keeps the paths inside the static root', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dockprint-relay-'));
  await writeFile(join(directory, 'index.html'), '<!doctype html><title>Dockprint</title>');
  await writeFile(join(directory, 'app.js'), 'export const app = true;');
  const server = createRelayServer({ upstream: upstreamUrl, staticDir: directory });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  const index = await fetch(`${base}/`);
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-type'), /text\/html/);
  assert.match(await index.text(), /Dockprint/);

  const script = await fetch(`${base}/app.js`);
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type'), /javascript/);

  const traversal = await fetch(`${base}/..%2F..%2Fetc%2Fpasswd`);
  assert.ok(traversal.status === 403 || traversal.status === 404);

  const missing = await fetch(`${base}/missing.html`);
  assert.equal(missing.status, 404);

  await new Promise((resolve) => server.close(resolve));
});
