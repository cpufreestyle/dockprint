import type { Fingerprint, HashProgress, WorkerRequest, WorkerResponse } from './fingerprint.types';

export type { Fingerprint, HashProgress } from './fingerprint.types';

export interface HashFileOptions {
  signal?: AbortSignal;
  onProgress?: (progress: HashProgress) => void;
}

export interface FileFingerprinter {
  hashFile(file: File, options?: HashFileOptions): Promise<Fingerprint>;
  dispose(): void;
}

interface PendingHash extends HashFileOptions {
  id: number;
  resolve: (fingerprint: Fingerprint) => void;
  reject: (reason: unknown) => void;
  onAbort: () => void;
}

const abortError = () => new DOMException('Fingerprinting was cancelled.', 'AbortError');
const workerError = () => new Error('The local fingerprint worker is unavailable.');

/** Load the worker once, before going offline or selecting a file. */
export async function createFileFingerprinter(): Promise<FileFingerprinter> {
  const worker = new Worker(new URL('./fingerprint.worker.js', import.meta.url), { type: 'module' });
  return new Promise((resolve, reject) => {
    function fail() {
      worker.terminate();
      reject(workerError());
    }

    worker.addEventListener('error', fail, { once: true });
    worker.addEventListener('messageerror', fail, { once: true });
    worker.addEventListener('message', ({ data }: MessageEvent<WorkerResponse>) => {
      if (data.type !== 'ready') {
        fail();
        return;
      }
      worker.removeEventListener('error', fail);
      worker.removeEventListener('messageerror', fail);
      resolve(new WorkerFileFingerprinter(worker));
    }, { once: true });
  });
}

class WorkerFileFingerprinter implements FileFingerprinter {
  #pending: PendingHash | undefined;
  #nextId = 0;
  #closed = false;

  constructor(private readonly worker: Worker) {
    worker.addEventListener('message', this.#onMessage);
    worker.addEventListener('error', this.#onWorkerError);
    worker.addEventListener('messageerror', this.#onWorkerError);
  }

  hashFile(file: File, { signal, onProgress }: HashFileOptions = {}): Promise<Fingerprint> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (this.#closed) return Promise.reject(workerError());
    if (this.#pending) this.#cancel(this.#pending, abortError());

    return new Promise((resolve, reject) => {
      const id = ++this.#nextId;
      const pending: PendingHash = {
        id, signal, onProgress, resolve, reject,
        onAbort: () => this.#cancel(pending, signal?.reason),
      };
      this.#pending = pending;
      signal?.addEventListener('abort', pending.onAbort, { once: true });

      try {
        this.#send({ type: 'start', id, file });
      } catch (error) {
        this.#clear(pending);
        reject(error);
      }
    });
  }

  dispose(): void {
    this.#close(abortError());
  }

  #send(request: WorkerRequest): void {
    this.worker.postMessage(request);
  }

  #clear(pending: PendingHash): void {
    pending.signal?.removeEventListener('abort', pending.onAbort);
    this.#pending = undefined;
  }

  #cancel(pending: PendingHash, reason: unknown): void {
    if (this.#pending !== pending) return;
    this.#clear(pending);
    this.#send({ type: 'cancel', id: pending.id });
    pending.reject(reason);
  }

  #onMessage = ({ data }: MessageEvent<WorkerResponse>): void => {
    const pending = this.#pending;
    if (!pending || data.type === 'ready' || data.id !== pending.id) return;

    if (data.type === 'progress') {
      try {
        pending.onProgress?.(data.progress);
      } catch (error) {
        this.#cancel(pending, error);
      }
      return;
    }

    this.#clear(pending);
    if (data.type === 'complete') pending.resolve(data.fingerprint);
    else pending.reject(new Error('Could not read the file. Select it again and retry.'));
  };

  #onWorkerError = (): void => this.#close(workerError());

  #close(reason: Error): void {
    if (this.#closed) return;
    this.#closed = true;
    this.worker.removeEventListener('message', this.#onMessage);
    this.worker.removeEventListener('error', this.#onWorkerError);
    this.worker.removeEventListener('messageerror', this.#onWorkerError);
    this.worker.terminate();
    const pending = this.#pending;
    if (pending) {
      this.#clear(pending);
      pending.reject(reason);
    }
  }
}
