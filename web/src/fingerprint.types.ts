export type Fingerprint = `0x${string}`;

export interface HashProgress {
  readonly bytesHashed: number;
  readonly totalBytes: number;
}

export type WorkerRequest =
  | { type: 'start'; id: number; file: File }
  | { type: 'cancel'; id: number };

export type WorkerResponse =
  | { type: 'ready' }
  | { type: 'progress'; id: number; progress: HashProgress }
  | { type: 'complete'; id: number; fingerprint: Fingerprint }
  | { type: 'error'; id: number };
