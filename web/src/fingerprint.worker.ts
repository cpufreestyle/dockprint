import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { WorkerRequest, WorkerResponse } from './fingerprint.types';

const chunkSize = 1024 * 1024;
const scope = self as unknown as DedicatedWorkerGlobalScope;
let active: { id: number; cancel: () => void } | undefined;

function send(response: WorkerResponse): void {
  scope.postMessage(response);
}

function hashFile(id: number, file: File): void {
  const hash = sha256.create();
  const reader = new FileReader();
  let bytesHashed = 0;

  function release() {
    active = undefined;
    reader.onload = null;
    reader.onerror = null;
  }

  function fail() {
    release();
    hash.destroy();
    send({ type: 'error', id });
  }

  active = { id, cancel: () => {
    release();
    reader.abort();
    hash.destroy();
  } };

  function readNext() {
    if (bytesHashed === file.size) {
      const fingerprint = bytesToHex(hash.digest());
      release();
      send({ type: 'complete', id, fingerprint: `0x${fingerprint}` });
      return;
    }

    const end = Math.min(bytesHashed + chunkSize, file.size);
    try {
      reader.readAsArrayBuffer(file.slice(bytesHashed, end));
    } catch {
      fail();
    }
  }

  reader.onerror = fail;
  reader.onload = () => {
    const chunk = reader.result as ArrayBuffer;
    if (chunk.byteLength !== Math.min(chunkSize, file.size - bytesHashed)) {
      fail();
      return;
    }
    hash.update(new Uint8Array(chunk));
    bytesHashed += chunk.byteLength;
    send({ type: 'progress', id, progress: { bytesHashed, totalBytes: file.size } });
    readNext();
  };

  readNext();
}

scope.addEventListener('message', ({ data }: MessageEvent<WorkerRequest>) => {
  if (data.type === 'start') {
    active?.cancel();
    hashFile(data.id, data.file);
  } else if (active?.id === data.id) {
    active.cancel();
  }
});

send({ type: 'ready' });
