# ADR 0002 — Registry protocol v1

**Status** Proposed in DOCK-3 for Chain and Web review.

The version 1 [Solidity interface][solidity], [JSON ABI][abi], and
[frontend types][frontend] define the boundary between the EVM registry and
the browser. Bind an adapter to a verified chain and registry deployment.
`protocolVersion() → 1` identifies the expected ABI version after deployment
identity is verified. A missing or unsupported deployment yields unavailable.
[Architecture](0001-provenance-architecture.md) ·
[Solidity ABI specification][abi-spec]

## Digest and record identity

Hash the selected file's exact bytes with SHA-256 on-device. Render the 32
hash bytes in order as `0x` followed by 64 lowercase ASCII hexadecimal digits.
Keep leading zeros and pass the same bytes to the ABI as `bytes32`. Every
`bytes32` value is valid, including zero. Strictly validate manually entered
digests before comparing or passing them to an adapter. File selection and
hashing make no network calls. Lookup and submission each require an explicit
user action. [Privacy constraints](../privacy.md)

The record key is `(publisher: address, digest: bytes32)` within a particular
chain and registry. EVM address comparisons use the decoded 20 bytes.
`register(digest)` derives the publisher from `msg.sender`. The same digest
can have independent records for many publishers. A record describes a
wallet's registration of exact bytes.

## State, writes, and errors

| Prior state | Call | Result |
| --- | --- | --- |
| Absent | `register(digest)` | Create Active; append caller to the digest's publisher list; emit `Registered`. |
| Active or Revoked | Same publisher calls `register(digest)` | Revert with `AlreadyRegistered(publisher, digest)`. |
| Any | `revoke(publisher, digest)` by another caller | Revert with `UnauthorizedPublisher(caller, publisher)` before checking the record. |
| Absent | Publisher calls `revoke(publisher, digest)` | Revert with `RegistrationNotFound(publisher, digest)`. |
| Active | Publisher calls `revoke(publisher, digest)` | Set Revoked and record revocation metadata; emit `Revoked`. |
| Revoked | Publisher calls `revoke(publisher, digest)` again | Revert with `AlreadyRevoked(publisher, digest)`. |

Both writes are nonpayable. Reverts leave records, publisher lists, and logs
unchanged. There is no transfer, delegation, administrator override, deletion,
or reactivation in v1. Registration time and block remain available after
revocation. Each successful transition emits once from the registry address,
with indexed `publisher` and `digest` and a non-indexed timestamp. One block
can contain both transitions.

## Reads and completeness

- `getRegistration(publisher, digest)` returns
  `(status, registeredAt, revokedAt, registeredBlock, revokedBlock)`. Status is
  the ABI `uint8` enum `0 = Absent`, `1 = Active`, `2 = Revoked`. Absent
  returns four zeros. Active returns the original metadata and two zero
  revocation fields. Revoked returns both sets of metadata. Infer presence
  from status. Timestamps are block timestamps in Unix seconds, and block
  fields are block numbers. All four metadata fields are `uint64`.
- `getPublishers(digest, offset, limit)` returns `(publishers, total)` in
  first registration order, including revoked publishers. Both `offset` and
  `limit` are `uint256`. Offset is zero-based. Limits outside 1–100 revert
  with `InvalidPageSize(limit)`. An offset at or beyond total returns an
  empty page with total. For other offsets, the page contains exactly
  `min(limit, total - offset)` entries. Advance by the page length. The
  list contains each publisher once, including after revocation.
- The adapter starts at a canonical snapshot satisfying the verified
  confirmation policy. Pin all pages and record reads to that block hash,
  using `eth_call` with `requireCanonical: true` where supported. The
  endpoint must provide an equivalent consistency guarantee if it lacks
  hash-pinned calls. Restart from a fresh snapshot after a reorganization.
  [EIP-1898][block-hash-queries]
- Report `not-registered` only when a complete read returns a zero publisher
  count. For a positive count, collect all expected pages and record reads at
  that snapshot. A failed or missing page, inconsistent count, duplicate
  publisher, missing enumerated record, unknown status, or invalid snapshot
  yields `unavailable`. The UI keeps the local digest available for retry.
  Show the status of each matching publisher independently. Discard responses
  for an obsolete file selection, lookup attempt, or deployment.

## History and wallet behavior

Each record has at most one registration event and one revocation event.
The stored block numbers locate them, so record history needs at most two
distinct block queries. Filter logs by the registry address, the event
signature, and both indexed fields. Require the matching canonical logs and
reconcile them with the record metadata. Order them by block number,
transaction index, and log index. Missing, duplicate, or inconsistent event
evidence makes history unavailable while the verified record status remains
usable for its snapshot. For a digest-wide view, paginate publishers at
the same snapshot and expand per-record histories.

The adapter shows the wallet, target chain, and digest before calling
`submit`. It checks the account and chain again at signing. Registration
passes only the digest as calldata, and revocation passes the selected key.
Only enable revoke for an active record and its publisher account. The
contract enforces authorization regardless of frontend checks.

Handle wallet rejection, preflight errors, pending transactions, failed
receipts, and unknown submission or receipt outcomes as distinct states.
Decode custom errors when revert data is present. A submission with unknown
outcome stays unresolved until reconciled. Do not automatically resubmit.
Confirm a write only after the verified confirmation threshold, a successful
canonical receipt and the expected registry event for the operation and key.
Reconcile transaction replacements and refresh the read snapshot on
confirmation or reorganization.

## Interface examples

The synthetic bytes `61 62 63` (ASCII `abc`) hash to the digest below.
Here `publisherA` and `publisherB` stand for two different wallet addresses.

```text
digest = 0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
register(digest) as publisherA
getPublishers(digest, 0, 1) → ([publisherA], 1)
register(digest) as publisherB
getPublishers(digest, 1, 1) → ([publisherB], 2)
revoke(publisherA, digest) as publisherB → UnauthorizedPublisher
revoke(publisherA, digest) as publisherA → Revoked
getRegistration(publisherA, digest) → (2, registeredAt, revokedAt, …)
getRegistration(publisherB, digest) → (1, registeredAt, 0, …)
register(digest) as publisherA → AlreadyRegistered
```

A complete lookup after those steps returns `found` with one revoked
publisher and one active publisher. If the second page fails, lookup returns
`unavailable`. An expected-digest mismatch is local and takes no registry
call. Revoked still exposes both original events in history.

## Reproduce the proposal checks

From the repository root, use Node.js 22 and install pinned review tools in a
sibling folder. The checker compares against compiler output, then exercises
synthetic encoding and decoding cases. The final command checks the browser
types without emitting or bundling application code.

```sh
npm install --prefix ../.protocol-tools --no-package-lock --ignore-scripts \
  --no-audit --no-fund solc@0.8.30 typescript@5.9.3 ethers@6.15.0
node packages/protocol/v1/check.cjs ../.protocol-tools
node ../.protocol-tools/node_modules/typescript/bin/tsc --noEmit --strict \
  --target es2022 packages/protocol/v1/frontend.ts
```

Chain review covers transition/error precedence, event fields, and bounded
page gas cost. Web review covers adapter decoding, completeness and
confirmation behavior. The proposal checks exercise the interface and
built-in fixtures. Contract execution and browser transport checks are
pending their respective implementation reviews. The chain and browser
integration gates from DOCK-2 still apply. [ME testnet evidence][testnet]

[solidity]: ../../packages/protocol/v1/IDockprintRegistryV1.sol
[abi]: ../../packages/protocol/v1/abi.json
[frontend]: ../../packages/protocol/v1/frontend.ts
[abi-spec]: https://docs.soliditylang.org/en/v0.8.30/abi-spec.html
[block-hash-queries]: https://eips.ethereum.org/EIPS/eip-1898
[testnet]: ../../deployment/me-testnet-feasibility.md
