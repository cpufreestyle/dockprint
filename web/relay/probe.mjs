// Read-only probe for the ME Beta Testnet endpoint through the relay.
//
// The probe mirrors the checks in deployment/check-me-testnet.py, but it goes
// through the same relay the page uses. It sends no transaction, signs
// nothing and uses no user data.
//
//   node web/relay/probe.mjs
//
// Set RPC_URL to probe a different endpoint. Exit code 0 means every probe
// answered.

import { createRelayServer } from './server.mjs';

const upstream = process.env.RPC_URL ?? 'http://118.175.0.249:8545';

async function call(rpcUrl, method, params) {
  const response = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const body = await response.json();
  if (body.error) throw new Error(body.error.message ?? 'The call failed.');
  return body.result;
}

const server = createRelayServer({ upstream });
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const rpcUrl = `http://127.0.0.1:${server.address().port}/rpc`;

let failed = false;

async function probe(label, run) {
  try {
    const value = await run();
    console.log(`OK ${label}: ${JSON.stringify(value)}`);
  } catch (error) {
    failed = true;
    console.log(`FAIL ${label}: ${error.message}`);
  }
}

console.log(`Probe started against ${upstream}`);

await probe('eth_chainId', () => call(rpcUrl, 'eth_chainId', []));

await probe('eth_getBlockByNumber(latest)', async () => {
  const block = await call(rpcUrl, 'eth_getBlockByNumber', ['latest', false]);
  return { number: block.number, timestamp: block.timestamp };
});

await probe('eth_call(SHA-256 of "abc")', () => call(rpcUrl, 'eth_call', [
  { to: '0x0000000000000000000000000000000000000002', data: '0x616263' },
  'latest',
]));

await probe('eth_getBalance(zero address)', () => call(rpcUrl, 'eth_getBalance', [
  '0x0000000000000000000000000000000000000000',
  'latest',
]));

await new Promise((resolve) => server.close(resolve));

process.exit(failed ? 1 : 0);
