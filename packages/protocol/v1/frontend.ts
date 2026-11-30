declare const sha256: unique symbol;

/** Raw SHA-256 bytes encoded as 0x followed by 64 lowercase hex digits. */
export type Digest = `0x${string}` & { readonly [sha256]: true };
export type EvmHex = `0x${string}`;
/** An EVM address validated at the wallet or RPC boundary. */
export type Address = EvmHex;

export type RegistrationKey = {
  readonly publisher: Address;
  readonly digest: Digest;
};

/** ABI integers use bigint in the adapter. */
export type RegistrationTuple = readonly [
  status: 0n | 1n | 2n,
  registeredAt: bigint,
  revokedAt: bigint,
  registeredBlock: bigint,
  revokedBlock: bigint,
];

export type PublisherPage = readonly [
  publishers: readonly Address[],
  total: bigint,
];

export type RegistrySnapshot = {
  readonly blockNumber: bigint;
  readonly blockHash: EvmHex;
};

export type Registration = RegistrationKey & {
  readonly registeredAt: bigint;
  readonly registeredBlock: bigint;
} & (
  | { readonly status: "active" }
  | {
      readonly status: "revoked";
      readonly revokedAt: bigint;
      readonly revokedBlock: bigint;
    }
);

export type LookupResult =
  | {
      readonly kind: "found";
      readonly snapshot: RegistrySnapshot;
      readonly records: readonly [Registration, ...Registration[]];
    }
  | { readonly kind: "not-registered"; readonly snapshot: RegistrySnapshot }
  | {
      readonly kind: "unavailable";
      readonly reason:
        | "unsupported-deployment"
        | "rpc"
        | "snapshot-invalidated"
        | "incomplete";
    };

export type HistoryEvent = RegistrationKey & {
  readonly kind: "registered" | "revoked";
  readonly timestamp: bigint;
  readonly transactionHash: EvmHex;
  readonly blockNumber: bigint;
  readonly blockHash: EvmHex;
  readonly transactionIndex: bigint;
  readonly logIndex: bigint;
};

export type HistoryResult =
  | { readonly kind: "complete"; readonly events: readonly HistoryEvent[] }
  | { readonly kind: "unavailable" };

export type RegistryError =
  | { readonly name: "AlreadyRegistered"; readonly key: RegistrationKey }
  | {
      readonly name: "UnauthorizedPublisher";
      readonly caller: Address;
      readonly publisher: Address;
    }
  | { readonly name: "RegistrationNotFound"; readonly key: RegistrationKey }
  | { readonly name: "AlreadyRevoked"; readonly key: RegistrationKey }
  | { readonly name: "InvalidPageSize"; readonly limit: bigint };

export type WriteRequest = RegistrationKey & {
  readonly action: "register" | "revoke";
};

/** States after the user explicitly requests a write. */
export type WriteOutcome =
  | { readonly kind: "rejected" }
  | {
      readonly kind: "preflight-failed";
      readonly reason:
        | "account-changed"
        | "wrong-chain"
        | "unsupported-deployment"
        | "rpc"
        | RegistryError;
    }
  | { readonly kind: "pending"; readonly transactionHash: EvmHex }
  | {
      readonly kind: "outcome-unknown";
      readonly transactionHash: EvmHex | null;
    }
  | {
      readonly kind: "failed";
      readonly transactionHash: EvmHex;
      readonly reason: "reverted" | "replaced";
    }
  | { readonly kind: "confirmed"; readonly event: HistoryEvent };

export interface RegistryReader {
  lookup(digest: Digest): Promise<LookupResult>;
  history(record: Registration, snapshot: RegistrySnapshot): Promise<HistoryResult>;
}

export interface RegistryWriter {
  submit(request: WriteRequest): Promise<Extract<
    WriteOutcome,
    { kind: "rejected" | "preflight-failed" | "pending" | "outcome-unknown" }
  >>;
  observe(request: WriteRequest, transactionHash: EvmHex): Promise<Exclude<
    WriteOutcome,
    { kind: "rejected" | "preflight-failed" }
  >>;
}
