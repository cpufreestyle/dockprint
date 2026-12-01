// Same-origin read-only JSON-RPC relay for the Dockprint web app.
//
// The official ME Beta Testnet EVM endpoint is plaintext HTTP. A page served
// over HTTPS cannot call it directly, so the page and the relay share one
// origin and the relay forwards the read-only calls. The relay never accepts
// a write, never sees file bytes, and never keeps a request body.
//
// See docs/adr/0005-rpc-relay.md for the threat model.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';

/** The calls the app needs to read a registry. */
export const READ_ONLY_METHODS = new Set([
  'eth_blockNumber',
  'eth_call',
  'eth_chainId',
  'eth_getBalance',
  'eth_getBlockByHash',
  'eth_getBlockByNumber',
  'eth_getLogs',
  'eth_getTransactionByHash',
  'eth_getTransactionReceipt',
  'eth_getCode',
  'eth_gasPrice',
]);

const CONTENT_TYPES = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.html', 'text/html; charset=utf-8'],
  ['.ico', 'image/x-icon'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.map', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.txt', 'text/plain; charset=utf-8'],
]);

const DEFAULT_UPSTREAM = 'http://118.175.0.249:8545';
const DEFAULT_RPC_PATH = '/rpc';
const DEFAULT_MAX_BODY_BYTES = 262144;
const DEFAULT_TIMEOUT_MS = 10000;

function jsonResponse(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  response.end(body);
}

async function readBody(request, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) {
      throw new Error('The request body is too large.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function isAllowedBatch(payload, allowedMethods) {
  const calls = Array.isArray(payload) ? payload : [payload];
  if (calls.length === 0) return false;
  return calls.every((call) => (
    call && typeof call === 'object' && !Array.isArray(call)
    && typeof call.method === 'string'
    && allowedMethods.has(call.method)
  ));
}

async function serveStatic(staticDir, pathname, response) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('Bad request');
    return;
  }
  const root = resolve(staticDir);
  const requested = normalize(join(root, decoded));
  if (requested !== root && !requested.startsWith(root + sep)) {
    response.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('Forbidden');
    return;
  }
  const target = decoded.endsWith('/') ? join(requested, 'index.html') : requested;
  let body;
  try {
    body = await readFile(target);
  } catch {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('Not found');
    return;
  }
  const type = CONTENT_TYPES.get(extname(target)) ?? 'application/octet-stream';
  response.writeHead(200, {
    'content-type': type,
    'content-length': body.length,
    'cache-control': type.startsWith('text/html') ? 'no-store' : 'public, max-age=600',
  });
  response.end(body);
}

export function createRelayServer({
  upstream = DEFAULT_UPSTREAM,
  staticDir = null,
  rpcPath = DEFAULT_RPC_PATH,
  allowedMethods = READ_ONLY_METHODS,
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  return createServer(async (request, response) => {
    const url = new URL(request.url, 'http://relay.invalid');

    if (request.method === 'POST' && url.pathname === rpcPath) {
      let body;
      try {
        body = await readBody(request, maxBodyBytes);
      } catch {
        jsonResponse(response, 413, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32000, message: 'The request body is too large.' },
        });
        return;
      }
      let payload;
      try {
        payload = JSON.parse(body);
      } catch {
        jsonResponse(response, 400, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'The request is not valid JSON.' },
        });
        return;
      }
      if (!isAllowedBatch(payload, allowedMethods)) {
        jsonResponse(response, 403, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32001, message: 'The relay only forwards read-only calls.' },
        });
        return;
      }
      let upstreamResponse;
      try {
        upstreamResponse = await fetch(upstream, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        jsonResponse(response, 502, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32603, message: 'The registry endpoint is unavailable.' },
        });
        return;
      }
      const text = await upstreamResponse.text();
      response.writeHead(upstreamResponse.status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(text);
      return;
    }

    if (request.method === 'GET' && staticDir) {
      await serveStatic(staticDir, url.pathname, response);
      return;
    }

    jsonResponse(response, 404, {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32601, message: 'Not found.' },
    });
  });
}

export function startRelay({ port = Number(process.env.PORT ?? 8081), host = process.env.HOST ?? '0.0.0.0', ...options } = {}) {
  const server = createRelayServer(options);
  server.listen(port, host);
  return server;
}

export { DEFAULT_RPC_PATH, DEFAULT_UPSTREAM };

const invokedDirectly = process.argv[1]
  && import.meta.url === new URL(`file://${process.argv[1]}`).href;

if (invokedDirectly) {
  const rpcPath = process.env.RPC_PATH ?? DEFAULT_RPC_PATH;
  const server = startRelay({
    upstream: process.env.RPC_URL ?? DEFAULT_UPSTREAM,
    staticDir: process.env.STATIC_DIR ?? null,
    rpcPath,
  });
  const address = server.address();
  console.log(`Dockprint relay listening on ${address.address}:${address.port}`);
  console.log(`Same-origin JSON-RPC path: ${rpcPath}`);
  console.log(`Upstream JSON-RPC: ${process.env.RPC_URL ?? DEFAULT_UPSTREAM}`);
}
