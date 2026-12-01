import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import abi from '../../../packages/protocol/v1/abi.json';

export const testnet = { name: 'ME Network Beta Testnet', chainId: '0x190' };
const addressPattern = /^0x[0-9a-f]{40}$/i;
const hashPattern = /^0x[0-9a-f]{64}$/i;
const quantityPattern = /^0x(?:0|[1-9a-f][0-9a-f]*)$/i;
const normalize = (value, pattern) => typeof value === 'string' && pattern.test(value)
  ? value.toLowerCase()
  : null;
export const walletAccount = (accounts) => Array.isArray(accounts)
  ? normalize(accounts[0], addressPattern)
  : null;
export const walletChain = (chain) => normalize(chain, quantityPattern);
const hash = (value) => bytesToHex(keccak_256(value));
const signature = (type, name) => {
  const { inputs } = abi.find((entry) => entry.type === type && entry.name === name);
  return hash(new TextEncoder().encode(`${name}(${inputs.map((input) => input.type).join(',')})`));
};
const registerSelector = `0x${signature('function', 'register').slice(0, 8)}`;
const revokeSelector = `0x${signature('function', 'revoke').slice(0, 8)}`;
const versionSelector = `0x${signature('function', 'protocolVersion').slice(0, 8)}`;
const registeredTopic = `0x${signature('event', 'Registered')}`;
const revokedTopic = `0x${signature('event', 'Revoked')}`;
const versionOne = `0x${'1'.padStart(64, '0')}`;
const addressWord = (address) => address.slice(2).padStart(64, '0');
const errorSelector = (name) => `0x${signature('error', name).slice(0, 8)}`;
const duplicateSelector = errorSelector('AlreadyRegistered');
const alreadyRevokedSelector = errorSelector('AlreadyRevoked');
const notFoundSelector = errorSelector('RegistrationNotFound');
const unauthorizedSelector = errorSelector('UnauthorizedPublisher');

export function registryDeployment(config) {
  const address = normalize(config?.address, addressPattern);
  const codeHash = normalize(config?.codeHash, hashPattern);
  if (walletChain(config?.chainId) !== testnet.chainId || !address || /^0x0+$/.test(address)
      || !codeHash || !Number.isSafeInteger(config.confirmations) || config.confirmations < 1) {
    return null;
  }
  return { address, codeHash, confirmations: BigInt(config.confirmations) };
}

export const rpc = (provider, method, params = []) => provider.request({ method, params });
export async function readRpc(provider, method, params) {
  let timer;
  try {
    return await Promise.race([
      rpc(provider, method, params),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Wallet RPC timed out')), 10_000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
export const rejected = (error) => error?.code === 4001;

export const submitRegistration = (provider, deployment, request, reviewIsCurrent) =>
  submit(provider, deployment, request, reviewIsCurrent, 'register');
export const submitRevocation = (provider, deployment, request, reviewIsCurrent) =>
  submit(provider, deployment, request, reviewIsCurrent, 'revoke');

function preflightError(error, action, publisher, digest) {
  const raw = typeof error?.data === 'string' ? error.data : error?.data?.originalError?.data;
  const data = typeof raw === 'string' ? raw.toLowerCase() : '';
  const recordWords = addressWord(publisher) + digest.slice(2);
  if (action === 'register' && data === duplicateSelector + recordWords) return 'already-registered';
  if (action === 'revoke') {
    if (data === alreadyRevokedSelector + recordWords) return 'already-revoked';
    if (data === notFoundSelector + recordWords) return 'registration-missing';
    const caller = data.slice(10, 74);
    if (/^0{24}[0-9a-f]{40}$/.test(caller) && data === unauthorizedSelector + caller + addressWord(publisher)) {
      return 'unauthorized';
    }
  }
  return 'preflight-failed';
}

async function submit(provider, deployment, request, reviewIsCurrent, action) {
  const { publisher, digest } = request;
  const calldata = action === 'revoke' ? revokeSelector + addressWord(publisher) : registerSelector;
  const tx = { from: publisher, to: deployment.address, data: calldata + digest.slice(2), value: '0x0' };

  async function checkReview() {
    const accounts = await readRpc(provider, 'eth_accounts');
    const chain = await readRpc(provider, 'eth_chainId');
    if (walletChain(chain) !== testnet.chainId) return 'wrong-chain';
    if (!reviewIsCurrent() || walletAccount(accounts) !== publisher) return 'review-changed';
    return null;
  }

  try {
    const invalid = await checkReview();
    if (invalid) return { kind: invalid };
    const code = await readRpc(provider, 'eth_getCode', [tx.to, 'latest']);
    if (typeof code !== 'string' || !/^0x(?:[0-9a-f]{2})+$/i.test(code)
        || `0x${hash(hexToBytes(code.slice(2)))}` !== deployment.codeHash) {
      return { kind: 'unsupported-deployment' };
    }
    const version = await readRpc(provider, 'eth_call', [{ to: tx.to, data: versionSelector }, 'latest']);
    if (version !== versionOne) return { kind: 'unsupported-deployment' };
    if (!reviewIsCurrent()) return { kind: 'review-changed' };
    const result = await readRpc(provider, 'eth_call', [tx, 'latest']);
    if (result !== '0x') return { kind: 'preflight-failed' };
    const changed = await checkReview();
    if (changed) return { kind: changed };
  } catch (error) {
    return { kind: preflightError(error, action, publisher, digest) };
  }

  if (!reviewIsCurrent()) return { kind: 'review-changed' };
  try {
    const hash = normalize(await rpc(provider, 'eth_sendTransaction', [{ ...tx, chainId: testnet.chainId }]), hashPattern);
    return hash ? { kind: 'pending', hash } : { kind: 'unknown' };
  } catch (error) {
    return { kind: rejected(error) ? 'rejected' : 'unknown' };
  }
}

export const observeRegistration = (provider, deployment, request, hash, chainIsCurrent) =>
  observe(provider, deployment, request, hash, chainIsCurrent, registeredTopic);
export const observeRevocation = (provider, deployment, request, hash, chainIsCurrent) =>
  observe(provider, deployment, request, hash, chainIsCurrent, revokedTopic);

async function observe(provider, deployment, { publisher, digest }, hash, chainIsCurrent, topic) {
  const pending = { kind: 'pending', hash };
  const unknown = { kind: 'unknown', hash };
  try {
    const chain = walletChain(await readRpc(provider, 'eth_chainId'));
    if (chain !== testnet.chainId || !chainIsCurrent()) return unknown;
    const receipt = await readRpc(provider, 'eth_getTransactionReceipt', [hash]);
    if (!chainIsCurrent()) return unknown;
    if (receipt === null) return pending;
    const blockNumber = normalize(receipt?.blockNumber, quantityPattern);
    const blockHash = normalize(receipt?.blockHash, hashPattern);
    if (!blockNumber || !blockHash || normalize(receipt.transactionHash, hashPattern) !== hash
        || normalize(receipt.from, addressPattern) !== publisher
        || normalize(receipt.to, addressPattern) !== deployment.address) return unknown;
    const head = normalize(await readRpc(provider, 'eth_blockNumber'), quantityPattern);
    if (!head) return unknown;
    if (BigInt(head) - BigInt(blockNumber) + 1n < deployment.confirmations) return pending;
    const canonical = await readRpc(provider, 'eth_getBlockByNumber', [blockNumber, false]);
    if (!chainIsCurrent() || walletChain(await readRpc(provider, 'eth_chainId')) !== testnet.chainId
        || !chainIsCurrent() || normalize(canonical?.hash, hashPattern) !== blockHash
        || normalize(canonical?.number, quantityPattern) !== blockNumber) return unknown;
    if (receipt.status === '0x0') return { kind: 'failed', hash };
    if (receipt.status !== '0x1' || !Array.isArray(receipt.logs)) return unknown;
    const events = receipt.logs.filter((log) =>
      normalize(log?.address, addressPattern) === deployment.address
      && Array.isArray(log.topics) && log.topics.length === 3
      && normalize(log.topics[0], hashPattern) === topic
      && normalize(log.topics[1], hashPattern) === `0x${addressWord(publisher)}`
      && normalize(log.topics[2], hashPattern) === digest);
    const event = events[0];
    const eventTime = normalize(event?.data, hashPattern);
    const blockTime = normalize(canonical.timestamp, quantityPattern);
    if (events.length !== 1 || event.removed === true
        || normalize(event.transactionHash, hashPattern) !== hash
        || normalize(event.blockHash, hashPattern) !== blockHash
        || normalize(event.blockNumber, quantityPattern) !== blockNumber
        || !eventTime || !blockTime || BigInt(eventTime) >= 2n ** 64n
        || BigInt(eventTime) !== BigInt(blockTime)) return unknown;
    return { kind: 'confirmed', hash, blockNumber: BigInt(blockNumber), blockHash, timestamp: BigInt(eventTime) };
  } catch {
    return unknown;
  }
}
