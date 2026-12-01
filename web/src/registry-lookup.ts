import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import abi from '../../packages/protocol/v1/abi.json';
import type {
  Address, Digest, EvmHex, HistoryEvent, LookupResult, Registration, RegistryReader, RegistrySnapshot,
} from '../../packages/protocol/v1/frontend';

type Deployment = {
  rpcPath: string;
  chainId: EvmHex;
  address: Address;
  codeHash: EvmHex;
  blockTag: 'safe' | 'finalized';
};

declare const DOCKPRINT_VERIFICATION_DEPLOYMENT: Deployment | null;

const hashPattern = /^0x[0-9a-f]{64}$/i;
const quantityPattern = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const pageSize = 20n;
const encodeWord = (value: bigint) => value.toString(16).padStart(64, '0');

function signatureHash(type: 'function' | 'event', name: string) {
  const { inputs } = abi.find((entry) => entry.type === type && entry.name === name)!;
  const signature = `${name}(${inputs.map(({ type }) => type).join(',')})`;
  return bytesToHex(keccak_256(new TextEncoder().encode(signature)));
}

const versionSelector = signatureHash('function', 'protocolVersion').slice(0, 8);
const publishersSelector = signatureHash('function', 'getPublishers').slice(0, 8);
const registrationSelector = signatureHash('function', 'getRegistration').slice(0, 8);
const historyTopics = {
  registered: `0x${signatureHash('event', 'Registered')}`,
  revoked: `0x${signatureHash('event', 'Revoked')}`,
};
const unavailable = (reason: Extract<LookupResult, { kind: 'unavailable' }>['reason']): LookupResult =>
  ({ kind: 'unavailable', reason });

class IncompleteRead extends Error {}

function decodeWords(value: unknown): string[] {
  if (typeof value !== 'string' || !/^0x(?:[0-9a-f]{64})+$/i.test(value)) {
    throw new IncompleteRead();
  }
  return value.slice(2).toLowerCase().match(/.{64}/g)!;
}

function decodeRegistration(
  value: unknown, publisher: Address, digest: Digest, blockNumber: bigint,
): Registration {
  const words = decodeWords(value);
  if (words.length !== 5) throw new IncompleteRead();
  const [status, registeredAt, revokedAt, registeredBlock, revokedBlock] =
    words.map((word) => BigInt(`0x${word}`));
  if (words.slice(1).some((word) => !word.startsWith('0'.repeat(48))) ||
      registeredBlock > blockNumber) {
    throw new IncompleteRead();
  }
  const record = { publisher, digest, registeredAt, registeredBlock };
  if (status === 1n && revokedAt === 0n && revokedBlock === 0n) {
    return { ...record, status: 'active' };
  }
  if (status === 2n && revokedAt >= registeredAt &&
      revokedBlock >= registeredBlock && revokedBlock <= blockNumber) {
    return { ...record, status: 'revoked', revokedAt, revokedBlock };
  }
  throw new IncompleteRead();
}

function decodeSnapshot(block: unknown): RegistrySnapshot | undefined {
  if (typeof block !== 'object' || block === null || !('hash' in block) || !('number' in block) ||
      typeof block.hash !== 'string' || !hashPattern.test(block.hash) ||
      typeof block.number !== 'string' || !quantityPattern.test(block.number)) return undefined;
  return { blockHash: block.hash.toLowerCase() as EvmHex, blockNumber: BigInt(block.number) };
}

function createRpc(deployment: Deployment, userSignal?: AbortSignal) {
  const timeout = AbortSignal.timeout(15_000);
  const signal = userSignal ? AbortSignal.any([userSignal, timeout]) : timeout;
  const rpcUrl = new URL(deployment.rpcPath, location.origin);
  let requestId = 0;
  return async (method: string, params: unknown[]) => {
    const id = ++requestId;
    const response = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      signal,
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    });
    if (!response.ok) throw new Error('Registry request failed');
    const message = await response.json();
    if (message?.jsonrpc !== '2.0' || message.id !== id || 'error' in message || !('result' in message)) {
      throw new Error('Registry response unavailable');
    }
    return message.result as unknown;
  };
}

type Rpc = ReturnType<typeof createRpc>;
const quantity = (value: bigint) => `0x${value.toString(16)}`;
const isHash = (value: unknown): value is EvmHex => typeof value === 'string' && hashPattern.test(value);
const isQuantity = (value: unknown): value is EvmHex =>
  typeof value === 'string' && quantityPattern.test(value);

async function snapshotIsCanonical(rpc: Rpc, snapshot: RegistrySnapshot) {
  const canonical = decodeSnapshot(await rpc('eth_getBlockByNumber', [quantity(snapshot.blockNumber), false]));
  return canonical?.blockHash === snapshot.blockHash && canonical.blockNumber === snapshot.blockNumber;
}

export function matchesVerificationDeployment(chainId: string, address: string, codeHash: string) {
  const deployment = DOCKPRINT_VERIFICATION_DEPLOYMENT;
  return deployment?.chainId === chainId && deployment.address.toLowerCase() === address
    && deployment.codeHash.toLowerCase() === codeHash;
}

export const lookupRegistration: (
  digest: string, signal?: AbortSignal,
) => ReturnType<RegistryReader['lookup']> = async (digest, userSignal) => {
  const deployment = DOCKPRINT_VERIFICATION_DEPLOYMENT;
  if (!deployment) return unavailable('unsupported-deployment');
  if (!/^0x[0-9a-f]{64}$/.test(digest)) return unavailable('incomplete');
  const rpc = createRpc(deployment, userSignal);

  try {
    if (await rpc('eth_chainId', []) !== deployment.chainId) return unavailable('unsupported-deployment');
    const snapshot = decodeSnapshot(await rpc('eth_getBlockByNumber', [deployment.blockTag, false]));
    if (!snapshot) return unavailable('snapshot-invalidated');
    const block = { blockHash: snapshot.blockHash, requireCanonical: true };
    const code = await rpc('eth_getCode', [deployment.address, block]);
    if (typeof code !== 'string' || !/^0x(?:[0-9a-f]{2})+$/i.test(code) ||
        `0x${bytesToHex(keccak_256(hexToBytes(code.slice(2))))}` !== deployment.codeHash.toLowerCase()) {
      return unavailable('unsupported-deployment');
    }
    const call = (data: string) => rpc('eth_call', [{ to: deployment.address, data: `0x${data}` }, block]);
    if (await call(versionSelector) !== `0x${encodeWord(1n)}`) return unavailable('unsupported-deployment');

    const fingerprint = digest.slice(2);
    const records: Registration[] = [];
    const seen = new Set<Address>();
    let total: bigint | undefined;
    let offset = 0n;
    do {
      const [arrayOffset, count, length, ...words] = decodeWords(await call(
        publishersSelector + fingerprint + encodeWord(offset) + encodeWord(pageSize),
      ));
      if (arrayOffset !== encodeWord(64n) || count === undefined || length !== encodeWord(BigInt(words.length))) {
        return unavailable('incomplete');
      }
      const pageTotal = BigInt(`0x${count}`);
      const remaining = pageTotal - offset;
      const expectedSize = remaining < pageSize ? remaining : pageSize;
      if ((total !== undefined && pageTotal !== total) || BigInt(words.length) !== expectedSize) {
        return unavailable('incomplete');
      }
      total = pageTotal;
      const publishers = words.map((word) => {
        if (!word.startsWith('0'.repeat(24))) throw new IncompleteRead();
        const publisher: Address = `0x${word.slice(24)}`;
        if (seen.has(publisher)) throw new IncompleteRead();
        seen.add(publisher);
        return publisher;
      });
      records.push(...await Promise.all(publishers.map(async (publisher, index) =>
        decodeRegistration(await call(registrationSelector + words[index] + fingerprint),
          publisher, digest as Digest, snapshot.blockNumber),
      )));
      offset += BigInt(words.length);
    } while (offset < total);

    if (!await snapshotIsCanonical(rpc, snapshot)) {
      return unavailable('snapshot-invalidated');
    }
    const [first, ...rest] = records;
    if (!first) return { kind: 'not-registered', snapshot };
    return { kind: 'found', snapshot, records: [first, ...rest] };
  } catch (error) {
    return unavailable(error instanceof IncompleteRead ? 'incomplete' : 'rpc');
  }
};

export async function readRecordHistory(
  record: Registration, snapshot: RegistrySnapshot, signal?: AbortSignal,
): ReturnType<RegistryReader['history']> {
  const unavailable = { kind: 'unavailable' } as const;
  const deployment = DOCKPRINT_VERIFICATION_DEPLOYMENT;
  if (!deployment) return unavailable;
  const rpc = createRpc(deployment, signal);
  const address = deployment.address.toLowerCase();

  async function readEvent(
    kind: HistoryEvent['kind'], blockNumber: bigint, timestamp: bigint,
  ): Promise<HistoryEvent> {
    const block = await rpc('eth_getBlockByNumber', [quantity(blockNumber), false]);
    const canonical = decodeSnapshot(block);
    if (!canonical || canonical.blockNumber !== blockNumber || typeof block !== 'object' || block === null
        || !('timestamp' in block) || !isQuantity(block.timestamp) || BigInt(block.timestamp) !== timestamp) {
      throw new IncompleteRead();
    }
    const { blockHash } = canonical;
    const topics = [historyTopics[kind], `0x${record.publisher.slice(2).padStart(64, '0')}`, record.digest];
    const logs = await rpc('eth_getLogs', [{ address, blockHash, topics }]);
    if (!Array.isArray(logs) || logs.length !== 1) throw new IncompleteRead();
    const [log] = logs;
    if (log?.removed !== false || log.address?.toLowerCase() !== address
        || !isHash(log.blockHash) || log.blockHash.toLowerCase() !== blockHash
        || log.blockNumber !== quantity(blockNumber) || !isHash(log.transactionHash)
        || !isQuantity(log.transactionIndex) || !isQuantity(log.logIndex)
        || !Array.isArray(log.topics) || log.topics.length !== topics.length
        || topics.some((topic, index) => log.topics[index]?.toLowerCase() !== topic)
        || log.data?.toLowerCase() !== `0x${encodeWord(timestamp)}`) {
      throw new IncompleteRead();
    }
    return {
      kind, publisher: record.publisher, digest: record.digest, timestamp, blockNumber, blockHash,
      transactionHash: log.transactionHash.toLowerCase() as EvmHex,
      transactionIndex: BigInt(log.transactionIndex), logIndex: BigInt(log.logIndex),
    };
  }

  try {
    if (await rpc('eth_chainId', []) !== deployment.chainId) return unavailable;
    const events = await Promise.all([
      readEvent('registered', record.registeredBlock, record.registeredAt),
      ...(record.status === 'revoked' ? [readEvent('revoked', record.revokedBlock, record.revokedAt)] : []),
    ]);
    const [registered, revoked] = events;
    if (revoked?.blockNumber === registered.blockNumber &&
        (revoked.blockHash !== registered.blockHash || revoked.transactionIndex < registered.transactionIndex
          || revoked.logIndex <= registered.logIndex)) return unavailable;
    if (!await snapshotIsCanonical(rpc, snapshot)) return unavailable;
    return { kind: 'complete', events };
  } catch {
    return unavailable;
  }
}
